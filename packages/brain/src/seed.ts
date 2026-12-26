import { asciiCharactersPerToken, type BrainAttachment, type BrainInput, type Prepared, type Provider, readingBudget, seedBoardArchiveDays, type TopicBoardEntry } from "@super-agent2/protocol";
import type { PromptImage } from "@super-agent2/programs";
import { attachmentPath, previewNotice, describeHistory, inputText, memoryPrompt, promptImages } from "./prompt.js";

export const defaultSoftShare = 0.4;

export function estimateTokens(text: string, provider: Provider): number {
  return Math.ceil(text.length / asciiCharactersPerToken[provider] + (Buffer.byteLength(text) - text.length) / 2);
}

interface PromptOptions {
  readonly conversation: string;
  readonly inputs: readonly BrainInput[];
  readonly prepared: Prepared;
  readonly provider: Provider;
  readonly capacity: number;
  readonly softShare: number;
  readonly attachments: string;
  readonly continuing?: boolean;
}

type Section = "quote" | "summary" | "history" | "memory" | "ticket" | "otherTicket" | "board" | "status";

interface Part {
  readonly section: Section;
  readonly text: string;
  readonly tokens: number;
  visible: boolean;
}

function boardTitle(entry: TopicBoardEntry): string {
  const title = entry.title || "(Untitled)";
  const project = entry.repository === null ? "" : ` [${entry.repository}]`;
  const state = entry.mergedInto !== null ? ` (merged into ${entry.mergedInto})` : (entry.state === "archived" ? " (archived)" : "");
  return `- ${entry.id} ${title}${project}${state}`;
}

export function topicPrompt(options: PromptOptions): { text: string; images: PromptImage[]; estimates: Record<string, number> } {
  const { conversation, prepared, provider, capacity, softShare, attachments } = options;
  const preview = (file: BrainAttachment) => ({ ...file, preview: prepared.previews?.[file.id] });
  const inputs = options.inputs.map((input) => {
    const quote = input.quote;
    const item = quote?.item;
    return {
      ...input,
      attachments: input.attachments.map(preview),
      quote: quote === undefined ? undefined : {
        ...quote, attachments: quote.attachments?.map(preview),
        item: item?.kind === "owner" ? { ...item, attachments: item.attachments.map(preview) } : item,
      },
    };
  });
  const budget = readingBudget(provider, capacity);
  const cost = (text: string) => estimateTokens(text, provider);
  const make = (section: Section, text: string): Part => ({ section, text, tokens: cost(text) + 1, visible: true });
  const quotes = new Map(inputs.flatMap(({ quote }) => quote === undefined ? [] : [[quote.id, quote] as const]));
  const quoteParts = [...quotes.values()].map((quote) => ({
    ...make("quote", quote.item === undefined ? "" :
      `[hub] Quoted message ${quote.id}\n${describeHistory([quote.item], attachments)}\n[hub] End of quoted message.`),
    quote,
  }));
  const context = prepared.seed ?? prepared.changes;
  const summary = context?.summary ? make("summary", context.summary) : undefined;
  const history = (context?.turns ?? [prepared.history])
    .filter((items) => items.length > 0)
    .map((items) => make("history", describeHistory(items, attachments, budget.history)));
  const memory = prepared.memory === null ? undefined : make("memory", memoryPrompt(prepared.memory));
  const tickets = (context?.tickets ?? []).map(({ own, line }) => make(own ? "ticket" : "otherTicket", line));
  const board = (prepared.board ?? []).map((entry) => ({
    title: make("board", boardTitle(entry)),
    status: entry.status === "" ? undefined : make("status", ` — ${entry.status}`),
  }));

  const headings = prepared.seed === undefined ? {
    history: `[hub] New in this topic since you last took part (${conversation})`,
    summary: "[hub] Summary of the earliest new turns in this topic",
    tickets: "[hub] Ticket changes since you last took part",
    board: "[hub] Topic board changes",
  } : {
    history: `[hub] Topic history (${conversation})`,
    summary: "[hub] Topic summary",
    tickets: "[hub] Open tickets",
    board: "[hub] Topic board",
  };
  const input = inputText(inputs, attachments, options.continuing);
  const continuation = options.continuing
    ? "[hub] Another assistant was answering the owner and stopped because it became unavailable. Continue answering the latest input using the work already done. Do not repeat a command that already ran unless it needs to run again."
    : "";
  const repositoryPrompt = inputs.some(({ needsRepository }) => needsRepository === true)
    ? "[hub] This code topic is waiting for a repository. Ask the owner which GitHub repository it belongs to if they haven't identified it. Once they identify it, call set_topic_repository with its owner/name before carrying on."
    : "";
  const titlePrompt = prepared.automaticTitle === true
    ? "[hub] This topic has an automatic title. When answering here, call set_topic_title in this turn with a short, descriptive title in the owner's language. Keep it to one line, up to 20 Chinese or 40 Latin characters."
    : "";
  const parts = [...quoteParts, ...history, ...tickets, ...board.flatMap(({ title, status }) => status === undefined ? [title] : [title, status])];
  if (summary !== undefined) {
    parts.push(summary);
  }
  if (memory !== undefined) {
    parts.push(memory);
  }
  let remaining = parts.reduce((total, part) => total + part.tokens, 0);
  const omitted = new Map<Section, number>();
  omitted.set("history", context?.olderTurns ?? 0);
  const omit = (part: Part) => {
    if (part.visible) {
      part.visible = false;
      remaining -= part.tokens;
      omitted.set(part.section, (omitted.get(part.section) ?? 0) + 1);
    }
  };

  const notes = () => {
    const lines: string[] = [];
    const add = (section: Section, label: string, tool: string) => {
      const count = omitted.get(section) ?? 0;
      if (count > 0) {
        lines.push(`[hub] ${count} ${label} omitted. Use ${tool}.`);
      }
    };
    for (const { visible, quote } of quoteParts) {
      if (!visible) {
        lines.push(`[hub] 1 quoted message omitted. Use read_quote with id="${quote.id}" and offset=0 to read it in parts. Follow the next offsets until null.`);
        const files = quote.item?.kind === "owner" ? quote.item.attachments : quote.attachments ?? [];
        for (const file of files) {
          lines.push(`[hub] Quoted file ${file.name} (attachment id ${file.id}), at ${attachmentPath(attachments, file)}${previewNotice(file)}`);
        }
      }
    }
    add("summary", "topic summary", `read_topic_history with topic="${conversation}" and summary=true`);
    add("history", "older history turn(s)", `read_topic_history with topic="${conversation}" and before to page back`);
    if (memory?.visible === false && prepared.memory !== null) {
      lines.push(`[hub] ${prepared.memory.memories.length} confirmed memory item(s) and ${prepared.memory.pending.length + prepared.memory.setAside.length} other memory record(s) omitted. Use read_seed_material with section="memory".`);
    }
    add("otherTicket", "other-topic ticket line(s)", 'read_seed_material with section="tickets"');
    add("ticket", "this topic's ticket line(s)", 'read_seed_material with section="tickets"');
    add("status", "topic board status line(s)", "read_topic_board");
    add("board", "topic board entry/entries", "read_topic_board");
    const archived = prepared.seed?.boardOmitted ?? 0;
    if (archived > 0) {
      lines.push(`[hub] ${archived} topic(s) archived or merged more than ${seedBoardArchiveDays} days ago left off the topic board. Use read_topic_board.`);
    }
    return lines;
  };

  const fixed = cost([continuation, repositoryPrompt, titlePrompt, input].filter(Boolean).join("\n\n"));
  const withHeading = (heading: string, content: readonly string[]) => content.length === 0 ? "" : [heading, ...content].join("\n");
  const render = () => [
    ...quoteParts.filter((part) => part.visible).map((part) => part.text),
    summary?.visible === true ? withHeading(headings.summary, [summary.text]) : "",
    withHeading(headings.history, history.filter((part) => part.visible).map((part) => part.text)),
    memory?.visible === true ? memory.text : "",
    withHeading(headings.tickets, tickets.filter((part) => part.visible).map((part) => part.text)),
    withHeading(headings.board, board.filter(({ title }) => title.visible)
      .map(({ title, status }) => title.text + (status?.visible === true ? status.text : ""))),
    ...notes(),
    continuation,
    repositoryPrompt,
    titlePrompt,
    input,
  ].filter(Boolean).join("\n\n");

  const providerWouldReject = (tokens: number) => tokens > capacity;
  if (providerWouldReject(fixed)) {
    throw new Error(`The current input exceeds the estimated ${capacity}-token input capacity.`);
  }
  let inline = budget.page;
  for (const part of quoteParts) {
    const item = part.quote.item;
    const length = item === undefined || item.kind === "tool" ? part.text.length : item.text.length;
    if (item === undefined || length > inline || fixed + part.tokens > capacity) {
      omit(part);
    } else {
      inline -= length;
    }
  }
  const soft = capacity * softShare;
  const quoteTokens = quoteParts.reduce((sum, part) => sum + (part.visible ? part.tokens : 0), 0);
  const trimHistory = fixed + quoteTokens + (history.at(-1)?.tokens ?? 0) <= soft;
  const overSoft = () => fixed + remaining + cost(Object.values(headings).join("\n") + notes().join("\n")) > soft;
  const softOrder = [
    ...board.flatMap(({ status }) => status === undefined ? [] : [status]),
    ...(trimHistory ? history.slice(0, -1) : []),
    ...tickets.filter(({ section }) => section === "otherTicket"),
    ...(memory === undefined ? [] : [memory]),
  ];
  for (const part of softOrder) {
    if (!overSoft()) {
      break;
    }
    omit(part);
  }
  let text = render();
  if (providerWouldReject(cost(text))) {
    const hardOrder = [
      ...board.flatMap(({ status }) => status === undefined ? [] : [status]),
      ...tickets.filter(({ section }) => section === "otherTicket"),
      ...(memory === undefined ? [] : [memory]),
      ...tickets.filter(({ section }) => section === "ticket"),
      ...board.map(({ title }) => title),
      ...history,
      ...(summary === undefined ? [] : [summary]),
      ...quoteParts,
    ];
    const overhead = cost(Object.values(headings).join("\n"));
    for (const part of hardOrder) {
      omit(part);
      if (fixed + remaining + overhead + cost(notes().join("\n")) <= capacity) {
        break;
      }
    }
    text = render();
    if (providerWouldReject(cost(text))) {
      throw new Error(`The input and the references to omitted material exceed the estimated ${capacity}-token input capacity.`);
    }
  }
  const quotedImages = quoteParts.map(({ quote }) => ({ attachments: quote.item?.kind === "owner" ? quote.item.attachments : quote.attachments ?? [] }));
  const estimates: Record<string, number> = { input: cost(input), quote: 0, summary: 0, history: 0, memory: 0, tickets: 0, board: 0, status: 0 };
  for (const part of parts.filter((part) => part.visible)) {
    const section = part.section === "ticket" || part.section === "otherTicket" ? "tickets" : part.section;
    estimates[section] = (estimates[section] ?? 0) + part.tokens;
  }
  return { text, images: promptImages([...inputs, ...quotedImages], attachments), estimates };
}
