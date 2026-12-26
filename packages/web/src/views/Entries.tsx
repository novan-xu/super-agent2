import { ToolStatus } from "./ToolStatus.js";
import { modelName } from "./BrainPicker.js";
import { CopyButton } from "../parts/CopyButton.js";
import { QuestionCard } from "./QuestionCard.js";
import { UiScreenshots } from "./UiScreenshots.js";
import { useFilePreview } from "../parts/FilePreview.js";
import { kindOf, text } from "@super-agent2/catalog";
import { type ConversationEntry, type DeliveryEntry, machineTurnReasons, type NoticeEntry, type OwnerEntry, type TextEntry, type ToolEntry, type TopicLink, type Turn } from "@super-agent2/protocol";
import { cardAddress, pagePath, ticketAddress } from "../parts/app-path.js";
import { memo, useState, type ReactNode } from "react";
import { ticketFilePath } from "../hub/api.js";
import { sizeOf } from "../live/size.js";
import type { Day, StreamItem } from "../live/stream.js";
import { toolName, toolSummary } from "../live/tool.js";
import { Icon } from "../parts/icons.js";
import { Markdown } from "../parts/Markdown.js";
import { SentAttachments } from "../parts/Attachments.js";

const pad = (value: number) => String(value).padStart(2, "0");

export function clockOf(at: number): string {
  const date = new Date(at);
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function dayLabel(day: Day, thisYear: number): string {
  if (day.relative === "today") {
    return text("day.today");
  }
  if (day.relative === "yesterday") {
    return text("day.yesterday");
  }
  return day.year === thisYear ? text("day.date", { month: day.month, day: day.day }) : text("day.dateWithYear", day);
}

const OwnerMessage = memo(function OwnerMessage({ entry, topic, action, match, quoted, split }: {
  readonly entry: OwnerEntry; readonly topic?: ReactNode; readonly action?: ReactNode; readonly match?: ReactNode; readonly quoted?: ReactNode;
  readonly split?: (() => Promise<boolean>) | undefined;
}) {
  const [splitting, setSplitting] = useState(false);
  return (
    <div className="msg msg--me chat-message">
      <div className="chat-meta">
        {entry.taken ? null : (
          <span className="dot dot--mute" role="img" aria-label={text("message.waiting")} title={text("message.waiting")} />
        )}
        {entry.text && <CopyButton source={entry.text} />}
        {action}
        <span className="topic-split-slot">
          {split === undefined ? null : <button className="topic-split" type="button" disabled={splitting} onClick={async () => {
            setSplitting(true);
            if (!await split()) setSplitting(false);
          }}>{text("conversation.newTopic")}</button>}
        </span>
        {topic}
      </div>
      {quoted}
      {entry.text === "" ? null : <div className="msg-text"><Markdown text={entry.text} preserveBreaks /></div>}
      <SentAttachments attachments={entry.attachments} />
      {match}
    </div>
  );
});

export function TextBody({ text: body, live }: { readonly text: string; readonly live: boolean }) {
  return (
    <div className={live ? "msg-text cursor" : "msg-text"}>
      <Markdown text={body} />
    </div>
  );
}

const BrainText = memo(function BrainText({
  entry,
  live,
  topic,
  action,
}: {
  readonly entry: TextEntry;
  readonly live: boolean;
  readonly topic?: ReactNode;
  readonly action?: ReactNode;
}) {
  return (
    <div className="msg msg--brain chat-message">
      {topic}
      <div className="chat-message-row">
        <div className="chat-actions">{action}<CopyButton source={entry.text} /></div>
        <TextBody text={entry.text} live={live} />
      </div>
      {entry.model && <span className="reply-model">{modelName(entry.model)}</span>}
    </div>
  );
});

interface RunningTool {
  readonly name: string;
  readonly input: string;
}

export function statusText(tool: RunningTool | null, idle: string): string {
  if (tool === null) return idle;
  const summary = toolSummary(tool.input);
  return summary === "" ? text("brain.calling", { tool: toolName(tool.name) })
    : text("brain.callingWithSummary", { tool: toolName(tool.name), summary });
}

export function LiveStatus({ tool, idle, topic }: { readonly tool: RunningTool | null; readonly idle: string; readonly topic?: ReactNode }) {
  return <div className="brain-status" aria-live="polite">{topic}<span className="ui-text-truncate">{statusText(tool, idle)}</span></div>;
}

export interface DeliveryBodyProps {
  readonly ticket: number;
  readonly light?: true | undefined;
  readonly title: string;
  readonly at: number;
  readonly text: string | null;
  readonly report?: string | null;
  readonly files: readonly { readonly name: string; readonly size: number }[];
  readonly topic?: ReactNode;
  readonly action?: ReactNode;
}

export const DeliveryBody = memo(function DeliveryBody({ ticket, light, title, at, text: body, report = null, files, topic, action }: DeliveryBodyProps) {
  const preview = useFilePreview();
  const viewFiles = files.map(file => ({ ...file, mime: "", url: ticketFilePath(ticket, file.name) }));
  const images = viewFiles.filter(file => ["image", "vector"].includes(kindOf(file)));
  const others = viewFiles.filter(file => !images.includes(file));
  const link = (file: typeof viewFiles[number]) => ({
    href: file.url, download: file.name, title: file.name,
    onClick: (event: React.MouseEvent) => {
      if (preview === undefined) return;
      event.preventDefault();
      preview(viewFiles, viewFiles.indexOf(file));
    },
  });
  const message = body ?? report;
  const actions = <>{action}{message && <CopyButton source={message} />}</>;
  const content = message === null ? null : (
    <div className={light === true || body === null ? "msg-text" : "msg-text delivery-text"}><Markdown text={message} preserveBreaks /></div>
  );
  return (
    <div className={light === true ? "msg msg--brain chat-message" : "msg delivery"}>
      <div className="msg-who">
        {light === true ? null : <Icon name="doc" />}
        <strong>{title}</strong>
        <span className="num">{clockOf(at)}</span>
        {topic}
        {light === true ? <a className="ui-button ui-button-variant-ghost ui-button-size-icon-sm ui-icon-button message-quote" href={ticketAddress(ticket)} aria-label={text("notice.lightTaskLog")} title={text("notice.lightTaskLog")}><Icon name="doc" size={16} /></a> : null}
        {light === true && content !== null ? null : actions}
      </div>
      {light === true && content !== null ? <div className="chat-message-row"><div className="chat-actions">{actions}</div>{content}</div> : content}
      {images.length > 0 && <div className="msg-files delivery-images">
        {images.slice(0, 4).map(file => (
          <a key={file.name} className="att-image" {...link(file)}>
            <img loading="lazy" src={file.url} alt={file.name} />
          </a>
        ))}
        {images[4] && <a className="att-image delivery-more" {...link(images[4])}>{`+${images.length - 4}`}</a>}
      </div>}
      {others.length === 0 ? null : (
        <div className="msg-files">
          {others.map(file => (
            <a key={file.name} className="z-badge z-badge-variant-secondary" {...link(file)}>
              <Icon name="clip" />
              {file.name}
              <span className="num">{sizeOf(file.size)}</span>
            </a>
          ))}
        </div>
      )}
    </div>
  );
});

function Delivery({ entry, topic, action }: { readonly entry: DeliveryEntry; readonly topic?: ReactNode; readonly action?: ReactNode }) {
  return <DeliveryBody ticket={entry.ticket} light={entry.light} title={entry.title.zh} at={entry.at} text={entry.textZh ?? entry.text} report={entry.report?.zh ?? null} files={entry.files} topic={topic} action={action} />;
}

function Notice({ entry, topic, action }: { readonly entry: NoticeEntry; readonly topic?: ReactNode; readonly action?: ReactNode }) {
  if (entry.source !== undefined) {
    return <div className="source-message">
      <div className="source-line">{text("message.fromSource")} <Icon name="inbox" size={14} /> {entry.source} {clockOf(entry.at)} <Icon name="down" size={14} /></div>
      <div className="msg msg--brain chat-message">
        {topic}
        <div className="chat-message-row">
          <div className="chat-actions">{action}</div>
          <div className="msg-text msg-plain">{entry.text}</div>
        </div>
      </div>
    </div>;
  }
  if (entry.worker === true) {
    return <div className="msg msg--brain">
      <div className="msg-who"><span className="num">{clockOf(entry.at)}</span>{topic}{action}</div>
      <div className="msg-text msg-plain">{entry.text}</div>
    </div>;
  }
  const topicHref = (topicId: string, repository: string | undefined) => pagePath(repository === undefined
    ? { view: "daily", conversation: topicId }
    : { view: "code", repository, conversation: topicId });
  const mergedLink = (link: TopicLink) => <a href={topicHref(link.topic, link.repository)}>{link.title}</a>;
  return (<>
    <div className={`sysline sysline--note${entry.ticket !== undefined && entry.start !== true ? " sysline--progress" : ""}`}>
      <Icon name="swap" />
      {entry.merged !== undefined ? <span>
        {text("notice.topicsMergedLead")}{" "}{mergedLink(entry.merged.source)}{" "}{text("notice.topicsMergedInto")}{" "}{mergedLink(entry.merged.destination)}
      </span> : entry.destination === undefined ? <span>{entry.text}</span> : <a href={topicHref(entry.destination, entry.destinationRepository)}>{entry.text}</a>}
      {entry.ticket === undefined || entry.start !== true ? null : <a href={ticketAddress(entry.ticket)}>{text("notice.taskOpen")}</a>}
      {entry.ticket === undefined || entry.start !== true ? null : <a href={cardAddress(`start:${entry.ticket}`)}>{text("notice.taskStart")}</a>}
      {entry.text.startsWith(text("notice.newModelsPrefix")) ? <a href={pagePath({ view: "settings", section: "models" })}>{text("notice.newModelsLink")}</a> : null}
      {topic}
      {action}
    </div>
    {entry.screenshots === undefined ? null : <UiScreenshots reports={entry.screenshots} />}
  </>);
}

const machineReasonKeys = new Map<string, "turn.reason.machineDisconnected" | "turn.reason.machineRevoked" | "turn.reason.hubRestarted" | "turn.reason.interrupted">([
  [machineTurnReasons.disconnected, "turn.reason.machineDisconnected"],
  [machineTurnReasons.revoked, "turn.reason.machineRevoked"],
  [machineTurnReasons.hubRestarted, "turn.reason.hubRestarted"],
  [machineTurnReasons.interrupted, "turn.reason.interrupted"],
]);

function reasonText(reason: string): string {
  const key = machineReasonKeys.get(reason);
  return key === undefined ? reason : text(key);
}

function Ended({ turn, topic }: { readonly turn: Turn; readonly topic?: ReactNode }) {
  return (
    <div className={turn.state === "failed" ? "sysline sysline--bad" : "sysline sysline--warn"}>
      <Icon name="alert" />
      <span>{text(`turn.state.${turn.state}`)}</span>
      {turn.reason === null ? null : <span className="sysline-reason">{reasonText(turn.reason)}</span>}
      {topic}
    </div>
  );
}

export function StreamEntry({ item, thisYear, topic, quote, match, quoted, move, split, onQuestionSubmitted, openedTool = null, openTool }: {
  readonly item: StreamItem;
  readonly thisYear: number;
  readonly topic?: ReactNode;
  readonly quote?: (() => void) | undefined;
  readonly move?: (() => void) | undefined;
  readonly split?: (() => Promise<boolean>) | undefined;
  readonly match?: ReactNode;
  readonly quoted?: ReactNode;
  readonly onQuestionSubmitted?: (id: string) => void;
  readonly openedTool?: ToolEntry | null;
  readonly openTool?: ((tool: ToolEntry | null) => void) | undefined;
}) {
  switch (item.kind) {
    case "day":
      return <div className="day">{dayLabel(item.day, thisYear)} {clockOf(item.at)}</div>;
    case "status":
      if (openTool !== undefined && (item.tool !== null || openedTool !== null)) {
        return <ToolStatus tool={item.tool} opened={openedTool} open={openTool} topic={topic} />;
      }
      return <LiveStatus tool={item.tool} idle={text("brain.thinking")} topic={topic} />;
    case "held":
      return null;
    case "ended":
      return <Ended turn={item.turn} topic={topic} />;
    case "entry": {
      const { entry } = item;
      const action = quote === undefined ? undefined : (
        <button className="ui-button ui-button-variant-ghost ui-button-size-icon-sm ui-icon-button message-quote" type="button" aria-label={text("conversation.quote")} title={text("conversation.quote")} onClick={quote}>
          <Icon name="reply" size={16} />
        </button>
      );
      switch (entry.kind) {
        case "question":
          return <QuestionCard entry={entry} topic={topic} onSubmitted={onQuestionSubmitted} />;
        case "owner":
          return <OwnerMessage entry={entry} topic={topic} action={<>
            {action}
            {move === undefined ? null : <button className="ui-button ui-button-variant-ghost ui-button-size-icon-sm ui-icon-button message-quote" type="button" aria-haspopup="dialog"
              aria-label={text("conversation.move")} title={text("conversation.move")} onClick={move}><Icon name="swap" size={16} /></button>}
          </>} match={match} quoted={quoted} split={split} />;
        case "text":
          return <BrainText entry={entry} live={item.live} topic={topic} action={action} />;
        case "notice":
          return <Notice entry={entry} topic={topic} action={action} />;
        case "delivery":
          return <Delivery entry={entry} topic={topic} action={action} />;
      }
    }
  }
}
