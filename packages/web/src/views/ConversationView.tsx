import { switchMachineEngine } from "../hub/api.js";
import { BrainPicker } from "./BrainPicker.js";
import { HeldTurn, type HeldActions } from "./HeldTurn.js";
import type { BrainChoice, BrainSettings, MachineChat, MachineEngine } from "@super-agent2/protocol";
import { AnnotationTray } from "../parts/annotations/AnnotationTray.js";
import { annotationMessage, useTray, readTray, writeTray } from "../live/annotations.js";
import { annotatedAttachments } from "../live/annotation-image.js";
import { ConversationChains } from "./ConversationChains.js";
import { ConversationHold } from "./ConversationHold.js";
import { initialWaiting, type Verdict, type WaitingState } from "../live/waiting.js";
import { awaitingTopics, isWaiting, openTickets, summarize } from "../live/repository-summary.js";
import type { Project } from "../live/workspace-links.js";
import type { Ticket, ToolEntry } from "@super-agent2/protocol";
import { text } from "@super-agent2/catalog";
import { type Conversation, type ConversationEntry, type ReviewedStreamDestination, type StreamEntry as StreamRecord, type StreamPreview, type StreamPreviewRequest, type TopicScope, quotePreview, topicInScope, type Turn } from "@super-agent2/protocol";
import { type ReactNode, type KeyboardEvent, type RefObject, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { SocketStatus } from "../hub/socket.js";
import { type ConversationState, isWorking, shownEntries } from "../live/conversation.js";
import { combinedStreamItems, streamItems } from "../live/stream.js";
import { topicScopeKey } from "../live/topic-scope.js";
import { type DraftDestination, loadComposerDraft, saveComposerDraft, sendAttempt } from "../live/drafts.js";
import { useTopicReading } from "../live/topic-reading.js";
import type { TopicStreamState } from "../live/topic-stream.js";
import { AttachButton, PendingList, useAttachments } from "../parts/Attachments.js";
import { buttonClass, Spinner } from "../ui/Button.js";
import { Icon } from "../parts/icons.js";
import { PhoneMenuButton } from "../parts/PhoneNavigation.js";
import { PaneTabShape } from "../parts/PaneTabs.js";
import { sendsOnEnter } from "../parts/keys.js";
import { followLink } from "../parts/Shell.js";
import { Menu, MenuMark, MenuRadio } from "../ui/Menu.js";
import { centerIn } from "../parts/scroll.js";
import { clockOf, dayLabel, StreamEntry } from "./Entries.js";
import { continueList } from "./composer-list.js";
import { useComposerRows } from "./composer-rows.js";
import { appearanceEvent } from "../live/appearance-model.js";

import { HeaderSlot } from "./header-slot.js";
import type { SidebarEntry } from "./sidebar-order.js";
import { RepositoryBrowser, TopicPicker } from "./TopicBrowser.js";
import { TopicPaneDivider } from "./TopicPaneDivider.js";
import { type ProjectCreation, type ProjectItem, RepositoryTabs, transferRow } from "./ProjectTabs.js";
import { projectLabel } from "./ProjectSelect.js";
import { shortRepositoryName } from "./RepositoryFilter.js";
import { TopicActionDialog } from "./TopicActionDialog.js";
import { newTopicOption, NewTopicDialog, TopicActionButton, type TopicActions, type TopicEdit, titleOf } from "./TopicActions.js";

const nearBottom = 48;
const previewDelay = 250;

type TopicHeading = StreamRecord["topic"];

function repositoryName(topic: TopicHeading | undefined, label: (repository: string) => string): string | null {
  if (topic === undefined || topic.system === true) return null;
  if (topic.repository !== null) return label(topic.repository);
  return topic.needsRepository === true ? text("conversation.repository.pending") : null;
}

interface ComposerProps {
  readonly brain?: BrainSettings | undefined;
  readonly topicChoice?: BrainChoice | undefined;
  readonly phone?: boolean;
  readonly destinationSlot?: HTMLElement | null;
  readonly working: boolean;
  readonly canStop: boolean;
  readonly send: ComposerSend;
  readonly stop: () => void;
  readonly draftKey: string;
  readonly quote: QuotePreview | undefined;
  readonly clearQuote: (id: string) => void;
  readonly routing?: {
    readonly scope: TopicScope;
    readonly topics: readonly Conversation[];
    readonly status: SocketStatus;
    readonly preview: PreviewStream;
  } | undefined;
}

type ComposerSend = (message: string, attachments: readonly string[], quotedMessage?: string, destination?: ReviewedStreamDestination, id?: string, brainChoice?: BrainChoice | null) => Promise<boolean | "stale">;
type PreviewStream = (request: StreamPreviewRequest, signal?: AbortSignal) => Promise<StreamPreview | undefined>;

interface QuotePreview {
  readonly conversation?: string;
  readonly id: string;
  readonly text: string;
}

export function TopicComposer({ brain, topicChoice, working, canStop, send, stop, draftKey, quote, clearQuote, routing, phone = false, destinationSlot }: ComposerProps) {
  const [saved] = useState(() => loadComposerDraft(draftKey));
  const [brainChoice, setBrainChoice] = useState(saved.brainChoice);
  const [draft, setDraft] = useState(saved.text);
  const [choice, setChoice] = useState(saved.destination);
  const [attempt, setAttempt] = useState(saved.attempt);
  const [preview, setPreview] = useState<StreamPreview>();
  const [sending, setSending] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const editedCaret = useRef<number | undefined>(undefined);
  const rows = useComposerRows(draftKey);
  const attaching = useAttachments(draftKey);
  const groups = useTray(draftKey);
  const message = annotationMessage(draft, groups);
  const [annotationError, setAnnotationError] = useState(false);
  const empty = message === "" && attaching.items.length === 0;
  const routeDraft = routing !== undefined && quote === undefined;
  const destination: DraftDestination | undefined = !routeDraft ? undefined : choice ??
    (preview === undefined ? undefined : { ...preview, topic: preview.proposal.decided.topic });
  const targets = routing?.topics.filter((topic) => topic.topicState === "active" && !topic.system && !topic.mergePending) ?? [];
  const inherited = topicChoice ?? routing?.topics.find(({ id }) => id === (quote?.conversation ?? destination?.topic))?.brainChoice;
  const getPreview = routing?.preview;
  const scope = routing?.scope;
  const status = routing?.status;
  const attachmentNames = JSON.stringify(attaching.items.map(({ name }) => name));

  useEffect(() => {
    if (!routeDraft || scope === undefined || getPreview === undefined || choice != null || sending) return;
    const leaving = new AbortController();
    const request = () => {
      void getPreview({ scope, text: message, attachmentNames: JSON.parse(attachmentNames) as string[] }, leaving.signal).then((result) => {
        if (!leaving.signal.aborted && result !== undefined) {
          setPreview(result);
          if (choice === null) setChoice(undefined);
        }
      });
    };
    const timer = setTimeout(request, empty || choice === null ? 0 : previewDelay);
    return () => {
      leaving.abort();
      clearTimeout(timer);
    };
  }, [attachmentNames, choice, empty, getPreview, message, routeDraft, scope, sending, status]);

  const compact = phone || attaching.items.length === 0 && quote === undefined && !routeDraft;

  useLayoutEffect(() => {
    const element = field.current;
    if (element !== null && editedCaret.current !== undefined) {
      element.setSelectionRange(editedCaret.current, editedCaret.current);
      editedCaret.current = undefined;
    }
    rows.fit();
  }, [compact, draft, phone]);

  useLayoutEffect(() => {
    let frame = 0;
    const refit = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const element = field.current;
        if (element === null) return;
        void Promise.all(element.getAnimations().map((animation) => animation.finished.catch(() => undefined))).then(rows.fit);
      });
    };
    window.addEventListener(appearanceEvent, refit);
    window.addEventListener("storage", refit);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener(appearanceEvent, refit);
      window.removeEventListener("storage", refit);
    };
  }, []);

  useEffect(() => {
    if (quote !== undefined) {
      field.current?.focus();
    }
  }, [quote]);

  useEffect(() => {
    saveComposerDraft(draftKey, { text: draft, destination: choice, brainChoice, attempt, ...(quote === undefined ? {} : { quote }) });
  }, [attempt, brainChoice, choice, draft, draftKey, quote]);

  const updateDraft = useCallback((value: string) => {
    setDraft(value);
    saveComposerDraft(draftKey, { text: value, destination: choice, brainChoice, attempt, ...(quote === undefined ? {} : { quote }) });
  }, [attempt, brainChoice, choice, draftKey, quote]);

  useEffect(() => {
    const element = field.current;
    if (element === null) return;
    const insert = (event: InputEvent) => {
      if (!event.cancelable || event.defaultPrevented || event.isComposing
        || (event.inputType !== "insertLineBreak" && event.inputType !== "insertParagraph")) return;
      const edit = continueList(element.value, element.selectionStart, element.selectionEnd);
      if (edit === undefined) return;
      event.preventDefault();
      element.setSelectionRange(edit.start, edit.end);
      const edited = edit.text === "" ? document.execCommand?.("delete") : document.execCommand?.("insertText", false, edit.text);
      if (!edited) {
        element.setRangeText(edit.text, edit.start, edit.end, "end");
        editedCaret.current = edit.start + edit.text.length;
      }
      updateDraft(element.value);
    };
    element.addEventListener("beforeinput", insert);
    return () => element.removeEventListener("beforeinput", insert);
  }, [updateDraft]);

  const submit = useCallback(async () => {
    if (empty || sending) {
      return;
    }
    const selected = destination === undefined ? undefined : {
      ...(destination.topic === null ? { newTopic: true as const } : { topic: destination.topic }), proposal: destination.proposal,
    };
    setSending(true);
    setAnnotationError(false);
    const pending = await attaching.settle();
    let attachments = pending;
    if (pending && groups.length) {
      try { attachments = await annotatedAttachments(draftKey, groups.filter(group => group.kind === "image"), pending); }
      catch { setAnnotationError(true); setSending(false); return; }
    }
    let sent: boolean | "stale" = false;
    if (attachments !== undefined) {
      const current = sendAttempt(attempt, JSON.stringify([message, attachments, quote?.id ?? null, choice == null ? null : choice.topic ?? newTopicOption, brainChoice]));
      setAttempt(current);
      saveComposerDraft(draftKey, { text: draft, destination: choice, brainChoice, attempt: current, ...(quote === undefined ? {} : { quote }) });
      sent = await send(message, attachments, quote?.id, selected, current.id, ...(brainChoice === undefined ? [] : [brainChoice]));
    }
    setSending(false);
    if (sent === "stale") {
      setPreview(undefined);
      setChoice(null);
    } else if (sent) {
      setDraft("");
      setBrainChoice(undefined);
      setChoice(undefined);
      setPreview(undefined);
      setAttempt(undefined);
      attaching.clear();
      if (groups.length) writeTray(draftKey, readTray(draftKey).filter(current =>
        !groups.some(sentGroup => sentGroup.source === current.source && sentGroup.marks === current.marks)));
      if (quote !== undefined) {
        clearQuote(quote.id);
      }
    }
    field.current?.focus();
  }, [attaching, attempt, brainChoice, choice, clearQuote, destination, draft, draftKey, empty, groups, message, quote, send, sending]);

  const keyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!sendsOnEnter(event)) {
      return;
    }
    event.preventDefault();
    void submit();
  };

  const chooseDestination = (topic: Conversation | null) => {
    if (destination === undefined) return;
    setChoice({ topic: topic?.id ?? null, title: topic?.title ?? null, proposal: destination.proposal });
  };
  const unavailable = destination?.topic != null && !targets.some(({ id }) => id === destination.topic);
  const extras = <>
    {quote === undefined ? null : (
      <div className="composer-quote">
        <Icon name="reply" size={16} />
        <span className="ui-text-truncate">{quote.text}</span>
        <button className="ui-button ui-button-variant-ghost ui-button-size-icon-sm ui-icon-button" type="button" aria-label={text("conversation.removeQuote")} onClick={() => clearQuote(quote.id)}>
          <Icon name="x" size={16} />
        </button>
      </div>
    )}
    <PendingList attaching={attaching} draftKey={draftKey} />
  </>;
  return (
    <div className="composer-wrap">
      {groups.length > 0 && <AnnotationTray draftKey={draftKey} groups={groups} disabled={sending} />}
      {annotationError && <span role="alert" className="ann-send-error">{text("annotation.failed")}</span>}
      {phone && (quote !== undefined || attaching.items.length > 0) ? <div className="composer-extras">{extras}</div> : null}
      {phone && routeDraft && destinationSlot != null ? createPortal(
        <Menu label={text("conversation.destination")} className="phone-destination-menu"
          trigger={(props) => {
            const target = targets.find(({ id }) => id === destination?.topic);
            const label = destination === undefined ? text("conversation.destination")
              : destination.topic === null ? text("conversation.newTopic")
              : titleOf(target ?? (destination.title === null ? undefined : { title: destination.title }));
            return <button {...props} className={buttonClass("outline", "sm", "phone-destination")} type="button"
              disabled={destination === undefined || sending} title={label}
              aria-label={destination === undefined ? label : `${text("conversation.destination")} · ${label}`}>
              <span className="ui-text-truncate">{label}</span><Icon name="down" size={16} />
            </button>;
          }}>
          <MenuRadio checked={destination?.topic === null} closeOnSelect onSelect={() => chooseDestination(null)}>{text("conversation.newTopic")}</MenuRadio>
          {targets.map((topic) => <MenuRadio key={topic.id} checked={destination?.topic === topic.id}
            closeOnSelect onSelect={() => chooseDestination(topic)}>{titleOf(topic)}</MenuRadio>)}
          {unavailable ? <div role="menuitemradio" aria-checked="true" aria-disabled="true" data-disabled="">
            <MenuMark on />
            <span>{titleOf(destination.title === null ? undefined : { title: destination.title })}</span>
          </div> : null}
        </Menu>, destinationSlot) : null}
      <form
        ref={rows.form}
        className="composer"
        data-compact={compact ? "true" : undefined}
        data-has-attachments={attaching.items.length > 0 ? "" : undefined}
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
        onDragOver={attaching.over}
        onDrop={attaching.drop}
      >
        {phone ? null : extras}
        <label className="composer-input-label" ref={rows.label}>
        <textarea
          ref={field}
          className="composer-editor-surface"
          rows={1}
          value={draft}
          aria-label={text("composer.label")}
          onChange={(event) => updateDraft(event.target.value)}
          onKeyDown={keyDown}
          onPaste={attaching.paste}
        />
        </label>
        <div className="composer-foot composer-toolbar">
          <AttachButton add={attaching.add} className="composer-button" />
          {routeDraft && !phone ? (
            <select className="ui-native-select composer-destination" data-size="md" aria-label={text("conversation.destination")}
              value={destination === undefined ? "" : destination.topic ?? newTopicOption}
              disabled={destination === undefined || sending} hidden={destination === undefined}
              onChange={(event) => {
                const value = event.target.value;
                const target = targets.find(({ id }) => id === value);
                if (value === newTopicOption) chooseDestination(null);
                else if (target !== undefined) chooseDestination(target);
              }}>
              {destination === undefined ? <option value="" /> : null}
              <option value={newTopicOption}>{text("conversation.newTopic")}</option>
              {targets.map((topic) => <option key={topic.id} value={topic.id}>{titleOf(topic)}</option>)}
              {unavailable ? (
                <option value={destination.topic} disabled>{titleOf(destination.title === null ? undefined : { title: destination.title })}</option>
              ) : null}
            </select>
          ) : null}
          <span className="spacer" />
          <div className="composer-primary-actions">
            {brain && <BrainPicker brain={brain} choice={brainChoice === undefined ? inherited ?? null : brainChoice} change={setBrainChoice} disabled={sending} />}
            {working && canStop && empty && !sending ? (
              <button className="composer-action composer-stop" type="button" aria-label={text("composer.stop")} title={text("composer.stop")} onClick={() => stop()}>
                <Icon name="stop" />
              </button>
            ) : <button className="composer-action composer-send" type="submit" aria-label={text("composer.send")} title={text("composer.send")} aria-busy={sending || undefined} disabled={empty || sending}>
              {sending ? <Spinner size="sm" /> : <Icon name="send" />}
            </button>}
          </div>
        </div>
      </form>
    </div>
  );
}

interface ConversationBrowser {
  readonly markRead: (conversation: string, through: number) => void;
  readonly prefetch?: (conversation: string) => void;
  readonly visible: boolean;
  readonly openTransfer: () => void;
  readonly phone: boolean;
  readonly listOnly: boolean;
  readonly listHref: string;
  readonly backToList: () => void;
  readonly create: (title: string) => Promise<boolean>;
  readonly repositoryLabel: (repository: string) => string;
  readonly projects: readonly ProjectItem[];
  readonly selected: Project;
  readonly projectHref: (project: Project) => string;
  readonly choose: (project: Project) => void;
  readonly pin: (project: string, pinned: boolean) => Promise<boolean>;
  readonly sidebar: readonly SidebarEntry[];
  readonly order: (ids: readonly string[]) => Promise<boolean>;
  readonly creations: readonly ProjectCreation[];
}

export interface ConversationViewProps {
  readonly phone?: boolean;
  readonly phoneHeaderAction?: ReactNode;
  readonly mediaOpen?: boolean;
  readonly transferContent?: ReactNode;
  readonly waiting?: WaitingState;
  readonly tickets?: readonly Ticket[];
  readonly stopTicket?: (ticket: number) => Promise<boolean>;
  readonly startChains?: (keys: readonly string[], fingerprints: Readonly<Record<string, string>>) => void;
  readonly answerHold?: (key: string, verdict: Verdict) => void;
  readonly conversation: string | null;
  readonly focusEntry?: string | undefined;
  readonly scope: TopicScope;
  readonly state: ConversationState | null;
  readonly stream: TopicStreamState | null;
  readonly list: readonly Conversation[];
  readonly status: SocketStatus;
  readonly showBrainStatus?: boolean;
  readonly linked: boolean;
  readonly brain?: BrainSettings | undefined;
  readonly model: string | null;
  readonly hrefOf: (conversation: string) => string;
  readonly open: (conversation: string) => void;
  readonly streamHref: string;
  readonly openStream: () => void;
  readonly browser?: ConversationBrowser;
  readonly topicActions: TopicActions;
  readonly send: ComposerSend;
  readonly previewStream?: PreviewStream;
  readonly stop: (conversation?: string) => void;
  readonly held?: HeldActions;
  readonly loadOlder: () => void;
  readonly tool?: ToolEntry | null;
  readonly openTool?: (tool: ToolEntry | null) => void;
  readonly now: number;
}

function streamTopics(stream: TopicStreamState | null, list: readonly Conversation[], current: Conversation | undefined): ReadonlyMap<string, TopicHeading> {
  const found = new Map<string, TopicHeading>(stream?.entries.map(({ topic }) => [topic.id, topic]));
  for (const topic of list) found.set(topic.id, topic);
  if (current !== undefined) found.set(current.id, current);
  return found;
}

function turnsInScope(turns: readonly Turn[], topics: ReadonlyMap<string, TopicHeading>, scope: TopicScope): readonly Turn[] {
  return turns.filter((turn) => {
    const topic = topics.get(turn.conversation);
    return topic !== undefined && topicInScope(topic, scope);
  });
}

function soleWorkingTopic(stream: TopicStreamState, topics: ReadonlyMap<string, TopicHeading>, scope: TopicScope): string | undefined {
  const working = new Set(turnsInScope(stream.turns, topics, scope).filter((turn) => turn.state === "running" && turn.waitingUntil === undefined).map((turn) => turn.conversation));
  return working.size === 1 ? [...working][0] : undefined;
}

export function ConversationView(props: ConversationViewProps) {
  const { state, stream, now, conversation, scope, list, hrefOf, open } = props;
  const following = useRef(true);
  const { browser } = props;
  const browserId = useId();
  const picker = useRef<HTMLDialogElement>(null);
  const panelButton = useRef<HTMLButtonElement>(null);
  const movePanelFocus = useRef(false);
  const [panel, setPanel] = useState<"default" | "open" | "closed">("default");
  const [edit, setEdit] = useState<TopicEdit | null>(null);
  const [creating, setCreating] = useState(false);
  const [headerSlot, setHeaderSlot] = useState<HTMLElement | null>(null);
  const [destinationSlot, setDestinationSlot] = useState<HTMLElement | null>(null);
  const draftKey = conversation === null ? `scope:${topicScopeKey(scope)}` : `topic:${conversation}`;
  const selected = list.find((topic) => topic.id === conversation && topic.mergedInto === undefined) ?? state?.conversation;
  const machine = selected?.machine;
  const waiting = props.waiting ?? initialWaiting;
  const awaiting = useMemo(() => awaitingTopics(waiting), [waiting]);
  const filtered = useMemo(() => list.filter((topic) => topic.mergedInto === undefined && topicInScope(topic, scope))
    .sort((a, b) => b.updatedAt - a.updatedAt), [list, scope]);
  const visibleTopics = !browser?.visible || browser.listOnly ? []
    : conversation !== null ? (state !== null && selected ? [selected] : [])
      : stream === null ? [] : filtered;
  useTopicReading(visibleTopics, props.status === "open" ? browser?.markRead : undefined);
  const tickets = useMemo(() => openTickets(props.tickets ?? [], waiting), [props.tickets, waiting]);
  const summary = useCallback((project: Project) => summarize(project, list, tickets, waiting, awaiting), [awaiting, list, tickets, waiting]);
  const openEdit = (selection: TopicEdit) => {
    picker.current?.close();
    setEdit(selection);
  };
  useLayoutEffect(() => {
    if (!movePanelFocus.current) return;
    movePanelFocus.current = false;
    if (panel === "open") document.getElementById(browserId)?.querySelector("input")?.focus();
    else panelButton.current?.focus();
  }, [browserId, panel]);
  const openTopic = (id: string) => {
    picker.current?.close();
    open(id);
  };
  const [quotes, setQuotes] = useState<Readonly<Record<string, QuotePreview | undefined>>>(() => ({
    [draftKey]: loadComposerDraft(draftKey).quote,
  }));
  useEffect(() => {
    setQuotes((all) => ({ ...all, [draftKey]: loadComposerDraft(draftKey).quote }));
  }, [draftKey]);
  const soleWorking = useMemo(() => conversation !== null || stream === null ? undefined
    : soleWorkingTopic(stream, streamTopics(stream, list, state?.conversation), scope), [conversation, stream, list, state?.conversation, scope]);
  const working = state !== null && isWorking(state);
  const clearQuote = useCallback((id: string) => {
    setQuotes((all) => {
      if (all[draftKey]?.id !== id) return all;
      saveComposerDraft(draftKey, { ...loadComposerDraft(draftKey), quote: undefined });
      return { ...all, [draftKey]: undefined };
    });
  }, [draftKey]);
  const selectQuote = useCallback((entry: VisibleEntry) => {
    const quote = { conversation: entry.conversation, id: entry.id, text: previewOf(entry) };
    setQuotes((all) => ({ ...all, [draftKey]: quote }));
    saveComposerDraft(draftKey, { ...loadComposerDraft(draftKey), quote });
  }, [draftKey]);

  const send = useCallback(
    async (message: string, attachments: readonly string[], quotedMessage?: string, destination?: ReviewedStreamDestination, id?: string, brainChoice?: BrainChoice | null) => {
      following.current = true;
      return props.send(message, attachments, quotedMessage, destination, id, brainChoice);
    },
    [props.send],
  );

  const online = props.status === "open";
  const blocked = machine && (!online || !machine.online ? text("machine.chatOffline")
    : !machine.engine || !machine.engines.includes(machine.engine) ? text("machine.chatUnavailable") : null);
  const engine = machine && conversation && <EnginePicker key={conversation} id={conversation} machine={machine} disabled={working || !online} />;
  const listRows = { current: conversation, hrefOf, open: openTopic, prefetch: browser?.prefetch, now, scope, edit: openEdit, awaiting, repositoryLabel: browser?.repositoryLabel };
  const togglePanel = (next: typeof panel) => {
    movePanelFocus.current = true;
    setPanel(next);
  };
  const choose = (project: Project) => {
    if (panel === "open") setPanel("default");
    if (project === transferRow) browser?.openTransfer();
    else browser?.choose(project);
  };
  const selectedRow = props.transferContent === undefined ? browser?.selected : transferRow;
  const scopeName = browser === undefined ? text("conversation.picker") : projectLabel(browser.selected, browser.projects);
  const waitingTopics = filtered.filter((topic) => topic.topicState !== "archived" && isWaiting(topic, awaiting)).length;
  const openPicker = () => { if (picker.current?.open === false) picker.current.showModal(); };
  const topicButton = conversation === null
    ? <button type="button" className={buttonClass("ghost", "sm", "topic-picker-button")} aria-haspopup="dialog" title={text("conversation.picker")} onClick={openPicker}>
      <Icon name="chat" />
      <span className={browser?.phone === true ? "sr-only" : undefined}>{text("conversation.picker")}</span>
      {waitingTopics === 0 ? null : <span className="topic-picker-waiting num" role="img" aria-label={text("conversation.waitingTopics", { count: waitingTopics })}>{waitingTopics}</span>}
    </button>
    : <span className="topic-current">
      <button type="button" className={buttonClass("ghost", "sm", "topic-picker-button topic-current-button")} aria-haspopup="dialog" title={titleOf(selected)}
        aria-label={text("conversation.currentTopic", { topic: titleOf(selected) })} onClick={openPicker}>
        <Icon name="chat" />
        <span className="ui-text-truncate">{titleOf(selected)}</span>
      </button>
      <a className="ui-button ui-button-variant-ghost ui-button-size-icon-sm ui-icon-button topic-current-close" href={props.streamHref}
        aria-label={text("conversation.backToStream")} title={text("conversation.backToStream")} onClick={(event) => followLink(event, props.openStream)}><Icon name="x" size={14} /></a>
    </span>;
  const merging = selected?.mergePending ? <span className="topic-merging" role="status" title={text("conversation.merging")}>
    <span className="dot dot--warn" aria-label={text("conversation.merging")} />
  </span> : null;

  return (
    <div className={browser === undefined ? "conv" : "conv conv--topics"} data-panel={panel} data-list-only={browser?.listOnly || undefined}
      data-phone={browser?.phone || undefined} onKeyDown={(event) => { if (event.key === "Escape" && panel === "open") togglePanel("default"); }}>
      {browser === undefined ? null : <RepositoryBrowser id={browserId} shown={browser.phone ? browser.listOnly : panel !== "closed"}
        sidebar={browser.sidebar} machines={{ current: conversation, hrefOf, open: (id) => { setPanel("default"); open(id); } }}
        machineSelected={!!machine}
        projects={browser.projects} summary={summary} selected={selectedRow} hrefOf={browser.projectHref} unpin={(id) => void browser.pin(id, false)} saveOrder={browser.order} select={choose}
        pin={(project) => void browser.pin(project, true).then((pinned) => { if (pinned) browser.choose(project); })}
        creations={browser.creations} collapse={browser.phone ? undefined : () => togglePanel("closed")}
        headerAction={browser.phone && browser.listOnly ? props.phoneHeaderAction : null} now={now} />}
      {browser?.phone === false && panel !== "closed" ? <TopicPaneDivider controls={browserId} /> : null}
      <div className="conv-main" data-transfer={props.transferContent !== undefined || undefined} hidden={browser?.listOnly}>
        {browser?.phone === false ? <header className="conv-bar conversation-header pane-tab-row tab-shape-row">
          <div className="conversation-heading-group">
            <button className="sidebar-icon-button topic-panel-toggle" type="button" ref={panelButton}
              aria-label={text("projects.show")} title={text("projects.show")}
              aria-expanded={panel === "open"} aria-controls={browserId} onClick={() => togglePanel(panel === "open" ? "default" : "open")}>
              <Icon name="panel" />
            </button>
            {machine ? <h2 className="conv-title ui-text-truncate">{machine.name}</h2> : <RepositoryTabs projects={browser.projects} creations={browser.creations} summary={summary} selected={selectedRow}
              select={choose} pin={browser.pin} />}
          </div>
          <div className="conversation-header-actions">
            {merging}
            {machine ? engine : props.transferContent === undefined ? topicButton : <span className="conversation-header-slot" ref={setHeaderSlot} />}
            {machine || conversation === null || selected === undefined ? null : <TopicActionButton topic={selected} edit={openEdit} />}
            {!machine && props.showBrainStatus !== false && <BrainChip online={online} linked={props.linked} model={props.model} />}
          </div>
          <PaneTabShape />
        </header> : props.transferContent !== undefined ? null : <header className="conv-bar">
          <div className="conv-toolbar">
            {browser?.phone === true ? <PhoneMenuButton /> : null}
            {browser?.phone === true && conversation === null ? <span className="phone-destination-slot" ref={setDestinationSlot} /> : null}
            {machine && browser ? <a className="ui-button ui-button-variant-ghost ui-button-size-icon-sm ui-icon-button topic-list-back" aria-label={text("projects.list")}
              href={browser.listHref} onClick={(event) => followLink(event, browser.backToList)}><Icon name="back" size={16} /></a>
              : conversation !== null ? <a className="ui-button ui-button-variant-ghost ui-button-size-icon-sm ui-icon-button topic-list-back" aria-label={text("conversation.backToStream")} title={text("conversation.backToStream")}
              href={props.streamHref} onClick={(event) => followLink(event, props.openStream)}><Icon name="back" size={16} /></a>
              : browser?.phone === true ? <a className="ui-button ui-button-variant-ghost ui-button-size-icon-sm ui-icon-button topic-icon topic-list-back" aria-label={text("projects.list")} title={text("projects.list")} href={browser.listHref}
                onClick={(event) => followLink(event, browser.backToList)}><Icon name="back" size={16} /></a> : null}
            <h2 className="conv-title ui-text-truncate">{conversation === null ? scopeName : titleOf(selected)}</h2>
            {machine || conversation === null || selected === undefined ? null : <TopicActionButton topic={selected} edit={openEdit} />}
            {merging}
            <span className="spacer" />
            {machine ? engine : conversation === null ? topicButton : null}
            {!machine && props.showBrainStatus !== false && <BrainChip online={online} linked={props.linked} model={props.model} />}
            {browser?.phone === true ? props.phoneHeaderAction : null}
          </div>
        </header>}
        {props.transferContent === undefined ? <>
        <TopicStream streamKey={draftKey} state={state} stream={stream} scope={scope} list={list} online={online} now={now} focusEntry={props.focusEntry} quoteTopic={conversation}
          following={following} hrefOf={hrefOf} open={open} loadOlder={props.loadOlder} tool={props.tool} openTool={props.openTool} selectQuote={selectQuote} repositoryLabel={browser?.repositoryLabel} mediaOpen={props.mediaOpen ?? false}
          move={props.topicActions.move} openEdit={openEdit} stop={props.stop} waiting={props.waiting} tickets={props.tickets} startChains={props.startChains} answerHold={props.answerHold} stopTicket={props.stopTicket} brain={props.brain} held={props.held} />
        {blocked ? <div className="machine-blocked" role="status">{blocked}</div> : <TopicComposer key={draftKey} brain={machine ? undefined : props.brain} topicChoice={selected?.brainChoice} working={working || soleWorking !== undefined} canStop={conversation !== null || soleWorking !== undefined} send={send} stop={() => props.stop(soleWorking)} draftKey={draftKey}
          quote={quotes[draftKey]} clearQuote={clearQuote} phone={browser?.phone ?? props.phone ?? false} destinationSlot={destinationSlot}
          routing={conversation === null && props.previewStream !== undefined ? {
            scope, topics: filtered, status: props.status, preview: props.previewStream,
          } : undefined} />}
        </> : <HeaderSlot.Provider value={browser?.phone === false ? headerSlot : null}>{props.transferContent}</HeaderSlot.Provider>}
      </div>
      <TopicPicker {...listRows} dialog={picker} topics={filtered} heading={browser === undefined ? text("conversation.picker") : text("conversation.pickerIn", { project: scopeName })}
        create={browser === undefined || !online ? undefined : () => { picker.current?.close(); setCreating(true); }} />
      {creating && browser !== undefined ? <NewTopicDialog create={browser.create} done={() => setCreating(false)} /> : null}
      {edit === null ? null : <TopicActionDialog edit={edit} list={list} actions={props.topicActions} done={() => setEdit(null)}
        now={now} awaiting={awaiting} repositoryLabel={browser?.repositoryLabel} />}
    </div>
  );
}

function EnginePicker({ id, machine, disabled }: { id: string; machine: MachineChat; disabled: boolean }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const choose = async (engine: MachineEngine | null) => {
    if (engine === (machine.pinned ? machine.engine : null)) return;
    setBusy(true);
    const result = await switchMachineEngine(id, engine);
    setFailed(!result.ok);
    setBusy(false);
  };
  return <>
    {failed && <span role="alert">{text("machine.switchFailed")}</span>}
    <Menu label={text("ticket.engine")} placement="bottom-end" trigger={(props) =>
      <button {...props} type="button" className={buttonClass("ghost", "sm", "machine-engine")} disabled={disabled || busy || !machine.online}
        aria-label={text("ticket.engine")}>
        <span className={machine.online ? "dot dot--ok" : "dot dot--mute"} />
        {machine.engine ? text(`engine.${machine.engine}`) : text("machine.automatic")}<Icon name="down" size={16} />
      </button>}>
      <MenuRadio checked={!machine.pinned} closeOnSelect onSelect={() => void choose(null)}>{text("machine.automatic")}</MenuRadio>
      {machine.engines.map((item) => <MenuRadio key={item} checked={machine.pinned && machine.engine === item}
        closeOnSelect onSelect={() => void choose(item)}>{text(`engine.${item}`)}</MenuRadio>)}
    </Menu>
  </>;
}

function BrainChip({ online, linked, model }: { readonly online: boolean; readonly linked: boolean; readonly model: string | null }) {
  return <span className="brain-chip">
    <span className={`dot ${!online ? "dot--warn" : linked ? "dot--ok" : "dot--bad"}`} />
    {online ? <span>{text("brain.name")}</span> : null}
    {!online ? <span>{text("hub.reconnecting")}</span> : linked ? (
      model === null ? null : <span className="mono ui-text-truncate">{model}</span>
    ) : <span>{text("brain.offline")}</span>}
  </span>;
}

type VisibleEntry = Exclude<ConversationEntry, { kind: "tool" }>;

function previewOf(entry: VisibleEntry): string {
  return quotePreview(entry) || text("conversation.quote");
}

function toneOf(id: string): number {
  let hash = 0;
  for (const character of id) {
    hash = Math.imul(31, hash) + character.charCodeAt(0);
  }
  return (hash >>> 0) % 4;
}

interface TopicStreamProps {
  readonly quoteTopic?: string | null;
  readonly mediaOpen?: boolean;
  readonly waiting?: WaitingState | undefined;
  readonly tickets?: readonly Ticket[] | undefined;
  readonly stopTicket?: (ticket: number) => Promise<boolean>;
  readonly startChains?: ((keys: readonly string[], fingerprints: Readonly<Record<string, string>>) => void) | undefined;
  readonly answerHold?: ((key: string, verdict: Verdict) => void) | undefined;
  readonly brain?: BrainSettings | undefined;
  readonly held?: HeldActions | undefined;
  readonly streamKey: string;
  readonly focusEntry?: string | undefined;
  readonly state: ConversationState | null;
  readonly stream: TopicStreamState | null;
  readonly scope: TopicScope;
  readonly list: readonly Conversation[];
  readonly online: boolean;
  readonly now: number;
  readonly following: RefObject<boolean>;
  readonly hrefOf: (topic: string) => string;
  readonly open: (topic: string) => void;
  readonly loadOlder: () => void;
  readonly tool?: ToolEntry | null | undefined;
  readonly openTool?: ((tool: ToolEntry | null) => void) | undefined;
  readonly selectQuote: (entry: VisibleEntry) => void;
  readonly move: TopicActions["move"];
  readonly openEdit: (topic: TopicEdit) => void;
  readonly stop?: ((conversation: string) => void) | undefined;
  readonly repositoryLabel?: ((repository: string) => string) | undefined;
}

function streamScrollLimit(element: HTMLElement): number {
  return Math.max(0, element.scrollHeight - element.clientHeight);
}

function atStreamEnd(element: HTMLElement): boolean {
  return streamScrollLimit(element) - element.scrollTop <= 1;
}

function restoreStreamTop(element: HTMLElement, top: number, following: RefObject<boolean>): number {
  element.scrollTop = top;
  following.current &&= element.scrollTop >= top && atStreamEnd(element);
  return element.scrollTop;
}

function settleItems(scroller: HTMLElement): () => void {
  let frame = requestAnimationFrame(() => {
    frame = requestAnimationFrame(() => {
      if (scroller.checkVisibility?.() === false) return;
      for (const item of scroller.querySelectorAll<HTMLElement>(".stream-item:not([data-settled])")) item.dataset["settled"] = "";
    });
  });
  return () => cancelAnimationFrame(frame);
}

function rendered(scroller: HTMLElement, entry: string): HTMLElement | null {
  return scroller.querySelector<HTMLElement>(`[data-entry="${CSS.escape(entry)}"]`);
}

export function TopicStream({ streamKey, focusEntry, state, stream, scope, list, online, now, following, hrefOf, open, loadOlder, tool = null, openTool, quoteTopic, selectQuote, move, openEdit, waiting, tickets, startChains, answerHold, stopTicket, stop, brain, held, repositoryLabel = shortRepositoryName, mediaOpen = false }: TopicStreamProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const mediaScrollTop = useRef<number | null>(null);
  const restoredScroll = useRef<{ readonly top: number; applied: number } | null>(null);
  const anchor = useRef<{ readonly entry: string; readonly top: number } | null>(null);
  const focused = useRef<string | undefined>(undefined);
  const [submittedQuestions, setSubmittedQuestions] = useState<ReadonlySet<string>>(() => new Set());
  const current = state?.conversation;
  const topics = useMemo(() => streamTopics(stream, list, current), [stream, list, current]);
  const entries = useMemo(() => stream === null ? state === null ? [] : shownEntries(state) : stream.entries.flatMap(({ entry, topic }) =>
    topicInScope(topics.get(topic.id) ?? topic, scope) ? [entry] : []), [state, stream, topics, scope]);
  const previews = useMemo(() => new Map(entries.flatMap((entry) => entry.kind === "tool" ? [] : [[entry.id, entry] as const])), [entries]);
  const latestOwner = useMemo(() => {
    const latest = new Map<string, number>();
    for (const entry of entries) {
      if (entry.kind === "owner" && entry.seq > (latest.get(entry.conversation) ?? 0)) latest.set(entry.conversation, entry.seq);
    }
    return latest;
  }, [entries]);
  const olderOwners = useMemo(() => new Set(stream?.entries.flatMap(({ entry, latestOwner }) => latestOwner === false ? [entry.id] : [])), [stream]);
  const items = useMemo(() => {
    if (stream === null) {
      return state === null ? [] : streamItems(state, now, submittedQuestions);
    }
    return combinedStreamItems(entries, turnsInScope(stream.turns, topics, scope), now, submittedQuestions);
  }, [state, stream, entries, topics, scope, now, submittedQuestions]);
  const thisYear = new Date(now).getFullYear();
  const loaded = stream === null ? state : stream;
  const before = loaded?.before ?? null;
  const loading = loaded !== null && (loaded.loading || loaded.stale !== undefined);
  const firstLoaded = useMemo(() => {
    const pending = new Set(stream === null ? state?.pending.map(({ id }) => id) : []);
    const first = items.find((item) => item.kind === "entry" && !pending.has(item.entry.id));
    return first?.kind === "entry" ? first.entry.id : undefined;
  }, [items, state?.pending, stream]);
  const holdAnchor = (element: HTMLElement, entry: string | undefined) => {
    const held = entry === undefined ? null : rendered(element, entry);
    anchor.current = held === null || entry === undefined ? null : { entry, top: held.offsetTop };
  };
  const loadNearTop = (element: HTMLElement, distance: number) => {
    if (stream === null && online && before !== null && !loading && element.clientHeight > 0 && element.scrollTop < distance) loadOlder();
  };

  useLayoutEffect(() => {
    following.current = true;
    mediaScrollTop.current = null;
    restoredScroll.current = null;
    anchor.current = null;
    focused.current = undefined;
  }, [following, streamKey, scope]);
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element === null) return;
    if (mediaOpen) {
      mediaScrollTop.current ??= element.scrollTop;
      following.current &&= atStreamEnd(element);
      return;
    }
    const top = mediaScrollTop.current;
    if (top === null) return;
    const restore = () => {
      restoredScroll.current = { top, applied: restoreStreamTop(element, top, following) };
    };
    restore();
    const frame = requestAnimationFrame(() => {
      restore();
      mediaScrollTop.current = null;
    });
    return () => cancelAnimationFrame(frame);
  }, [mediaOpen, following, streamKey]);
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element === null) return;
    const held = anchor.current === null ? null : rendered(element, anchor.current.entry);
    element.style.overflowAnchor = "none";
    const added = held === null || anchor.current === null ? 0 : held.offsetTop - anchor.current.top;
    if (mediaScrollTop.current !== null) {
      mediaScrollTop.current += added;
    } else if (following.current) {
      element.scrollTop = element.scrollHeight;
    } else if (added !== 0) {
      element.scrollTop += added;
    }
    holdAnchor(element, firstLoaded);
    element.style.overflowAnchor = "";
    if (mediaScrollTop.current === null && element.scrollHeight <= element.clientHeight) loadNearTop(element, 1);
  }, [items, before, loading, online, tool, following, firstLoaded, streamKey]);

  useEffect(() => scroller.current === null ? undefined : settleItems(scroller.current), [items]);

  useLayoutEffect(() => {
    if (mediaOpen || focusEntry === undefined || focused.current === focusEntry) return;
    const entry = scroller.current === null ? null : rendered(scroller.current, focusEntry);
    if (entry === null) return;
    following.current = false;
    focused.current = focusEntry;
    centerIn(entry, scroller.current);
  }, [focusEntry, items, following, streamKey, mediaOpen]);

  useEffect(() => {
    const element = scroller.current;
    if (element === null || typeof ResizeObserver === "undefined") {
      return;
    }
    let width = element.clientWidth;
    let stopSettling = () => {};
    const observer = new ResizeObserver((entries) => {
      if (element.clientWidth !== width && element.clientWidth > 0) {
        width = element.clientWidth;
        for (const item of element.querySelectorAll<HTMLElement>(".stream-item[data-settled]")) delete item.dataset["settled"];
        stopSettling();
        stopSettling = settleItems(element);
      }
      holdAnchor(element, anchor.current?.entry);
      if (mediaScrollTop.current !== null) {
        restoreStreamTop(element, mediaScrollTop.current, following);
        return;
      }
      const position = restoredScroll.current;
      const follow = following.current && entries.some(({ target }) => target === element);
      if (position !== null && element.scrollTop === Math.min(position.applied, streamScrollLimit(element))
        && (!follow || element.scrollTop < position.top)) {
        position.applied = restoreStreamTop(element, position.top, following);
      } else if (follow) {
        element.scrollTop = element.scrollHeight;
      }
    });
    observer.observe(element);
    if (element.firstElementChild !== null) observer.observe(element.firstElementChild);
    return () => {
      stopSettling();
      observer.disconnect();
    };
  }, [following]);

  const topicLabel = (id: string) => {
    const topic = topics.get(id);
    const repository = scope.kind === "code" ? repositoryName(topic, repositoryLabel) : null;
    return (
      <a className={`topic-label topic-tone-${toneOf(id)}`} href={hrefOf(id)} onClick={(event) => followLink(event, () => open(id))}>
        <span className="ui-text-truncate">{titleOf(topic)}</span>
        {repository === null ? null : <span className="topic-repo ui-text-truncate">{repository}</span>}
      </a>
    );
  };

  return (
    <div className={stream === null ? "stream" : "stream stream--combined"} ref={scroller} onScroll={(event) => {
      const element = event.currentTarget;
      if (mediaScrollTop.current !== null) {
        restoreStreamTop(element, mediaScrollTop.current, following);
        return;
      }
      const position = restoredScroll.current;
      if (position !== null && element.scrollTop === Math.min(position.applied, streamScrollLimit(element))) {
        position.applied = element.scrollTop;
        following.current &&= position.applied >= position.top;
        return;
      }
      restoredScroll.current = null;
      following.current = element.scrollHeight - element.scrollTop - element.clientHeight < nearBottom;
      loadNearTop(element, element.clientHeight);
    }}>
      <div className="stream-inner" role="log" aria-label={text("conversation.stream")}>
        {before === null ? null : (
          <button className="ui-button ui-button-variant-outline ui-button-size-sm stream-older" type="button" disabled={loading || !online} onClick={() => {
            following.current = false;
            loadOlder();
          }}>{text("conversation.older")}</button>
        )}
        {items.map((item) => {
          const entry = item.kind === "entry" ? item.entry : undefined;
          const joined = entry?.kind === "owner" && entry.placement === "router-joined";
          const id = item.kind === "ended" && stream !== null ? item.turn.conversation
            : "topic" in item ? item.topic : joined ? entry.conversation : undefined;
          const statusTopic = item.kind === "status" ? item.topic ?? state?.id : undefined;
          const canSplit = joined && entry.seq === latestOwner.get(entry.conversation) && !olderOwners.has(entry.id);
          const match = entry?.kind === "owner" ? entry.possibleMatch : undefined;
          const source = entry?.kind === "owner" && entry.quotedMessage !== undefined ? previews.get(entry.quotedMessage) : undefined;
          if (item.kind === "held" && held !== undefined) return <div key={item.key} className="stream-item"><HeldTurn conversation={item.conversation} until={item.until} now={now} brain={brain} actions={held} topic={id === undefined ? undefined : topicLabel(id)} /></div>;
          if (entry?.kind === "chains" && waiting !== undefined && startChains !== undefined) return <div key={item.key} data-entry={entry.id} className="stream-item"><ConversationChains entry={entry} waiting={waiting} tickets={tickets ?? []} start={startChains} stop={stopTicket} /></div>;
          if (entry?.kind === "hold" && waiting !== undefined && answerHold !== undefined) return <div key={item.key} data-entry={entry.id} className="stream-item"><ConversationHold entry={entry} waiting={waiting} answer={answerHold} /></div>;
          const stopping = item.kind === "status" && stop !== undefined ? item.topic : undefined;
          return <div key={item.key} data-entry={entry?.id} className={stopping === undefined ? "stream-item" : "stream-item stream-working"}><StreamEntry item={item} thisYear={thisYear} topic={id === undefined ? undefined : topicLabel(id)}
            openedTool={tool !== null && tool.conversation === statusTopic ? tool : null} openTool={openTool}
            onQuestionSubmitted={(id) => setSubmittedQuestions((current) => new Set(current).add(id))}
            quote={entry === undefined || (quoteTopic != null && quoteTopic !== entry.conversation) || entry.kind === "question" || entry.kind === "chains" || entry.kind === "hold"
              ? undefined : () => selectQuote(entry)}
            move={entry?.kind !== "owner" || current?.machine ? undefined : () => openEdit({ source: entry.conversation, message: entry.id })}
            split={canSplit ? () => move(entry.conversation, entry.id, null) : undefined}
            quoted={entry?.kind === "owner" && entry.quotedMessage !== undefined ? (
              <div className="sent-quote ui-text-truncate">{entry.quotedText ?? (source === undefined ? text("conversation.quote") : previewOf(source))}</div>
            ) : undefined}
            match={match === undefined || entry === undefined ? undefined : (
              <button className="possible-match ui-text-truncate" type="button" onClick={() => void move(entry.conversation, entry.id, match)}>
                {text("conversation.possibleMatch", { topic: titleOf(topics.get(match)) })}
              </button>
            )} />
            {stopping === undefined ? null : <button className="ui-button ui-button-variant-ghost ui-button-size-icon-sm ui-icon-button stream-stop" type="button"
              aria-label={text("conversation.stopTopic", { topic: titleOf(topics.get(stopping)) })} title={text("conversation.stopTopic", { topic: titleOf(topics.get(stopping)) })}
              onClick={() => stop?.(stopping)}><Icon name="stop" size={14} /></button>}
          </div>;
        })}
      </div>
    </div>
  );
}
