import { text } from "@super-agent2/catalog";
import {
  checkFlowDefinition,
  scheduleOfDefinition,
  triggerOfRecurrence,
  distilFlowDefinition,
  type FlowDefinition,
  type FlowDetail,
  type FlowPeers,
  FlowExport,
  flowDiff,
  flowEdgeKey,
  flowInputs,
  flowOrder,
  flowOutputs,
  openTicketStates,
  type FlowRevisionSummary,
  type FlowRun,
  type FlowApprovalDecision,
  type FlowProposalCard,
  type ModuleLibraryState,
  type ModulePromotion,
  type FlowsUpdate,
  type FlowSummary,
  type FlowTriggerInfo,
  type LocalProject,
  type MachineStatus,
} from "@super-agent2/protocol";
import { type KeyboardEvent, type ReactNode, useCallback, useEffect, useId, useLayoutEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from "react";
import type { Answer } from "../hub/api.js";
import { type FlowApi, flowApi } from "../hub/flow-api.js";
import { flushSync } from "react-dom";
import { clearFlowDraft, loadFlowDraft, saveFlowDraft } from "../live/device-drafts.js";
import { editFlow, editorOf, newNode } from "../live/flow-editor.js";
import { Icon } from "../parts/icons.js";
import { nodeChoices } from "../live/flow-palette.js";
import { FlowCanvas } from "./FlowCanvas.js";
import { FlowBrowser } from "./FlowBrowser.js";
import { FlowTabs } from "./FlowTabs.js";
import { TopicPaneDivider } from "./TopicPaneDivider.js";
import { remoteName } from "../parts/app-path.js";
import { FlowSettings } from "./FlowNodeSettings.js";
import { FlowProposals } from "./FlowProposals.js";
import { FlowRuns, waitingApproval } from "./FlowRuns.js";
import { MachineReach } from "./NewProjectDialogs.js";
import type { ProjectItem } from "./ProjectTabs.js";
import { ProjectSelect, sameRepository } from "./ProjectSelect.js";
import "../styles/views/flows.css";

export interface FlowsViewProps {
  readonly projects: readonly ProjectItem[];
  readonly selected: string | null | undefined;
  readonly localProjects: readonly LocalProject[];
  readonly machines: readonly MachineStatus[];
  readonly awaiting?: ReadonlySet<string>;
  readonly flow?: string | undefined;
  readonly selectFlow?: (flow: string | null) => void;
  readonly followLinkedProject?: boolean;
  readonly selectProject?: (project: string | null | undefined, flow?: string) => void;
  readonly topicChanged?: (topic: string | null) => void;
  readonly conversation?: ReactNode;
  readonly update?: FlowsUpdate | undefined;
  readonly connections?: number;
  readonly api?: FlowApi;
  readonly triggersOnly?: boolean;
}

function Empty({ icon, title, hint }: { readonly icon: "flow" | "chat" | "folder"; readonly title: string; readonly hint: string }) {
  return <div className="empty flows-empty">
    <Icon name={icon} />
    <strong>{title}</strong>
    <span>{hint}</span>
  </div>;
}


function closeMenuOnEscape(event: KeyboardEvent<HTMLDetailsElement>) {
  if (event.key !== "Escape" || !event.currentTarget.open) return;
  event.preventDefault();
  event.stopPropagation();
  event.currentTarget.open = false;
  event.currentTarget.querySelector("summary")?.focus();
}

const noneAwaiting: ReadonlySet<string> = new Set();

const emptyDefinition: FlowDefinition = { title: "", graph: { nodes: [], edges: [] } };

function failure(answer: Answer<unknown>): string {
  if (answer.ok) return "";
  if (answer.error === "conflict") return text("flows.conflict");
  return text("flows.failed", { reason: answer.reason ?? (answer.error === "network" || answer.error === "timeout" ? text(`failure.${answer.error}`) : text(`refusal.${answer.error}`)) });
}

function diffLine(before: FlowDefinition | undefined, after: FlowDefinition | undefined): string {
  if (after === undefined) return "";
  if (before === undefined) return text("flows.diffFirst");
  const diff = flowDiff(before.graph, after.graph);
  const total = diff.added.length + diff.removed.length + diff.changed.length + diff.addedEdges.length + diff.removedEdges.length;
  if (total === 0) return before.title === after.title && before.description === after.description ? text("flows.diffNone") : text("flows.diff", { added: 0, removed: 0, changed: 0, edgesAdded: 0, edgesRemoved: 0 });
  return text("flows.diff", { added: diff.added.length, removed: diff.removed.length, changed: diff.changed.length, edgesAdded: diff.addedEdges.length, edgesRemoved: diff.removedEdges.length });
}

function activeRunOf(runs: readonly FlowRun[]) {
  return runs.find((run) => openTicketStates.some((state) => state === run.state));
}

function stateChip(state: FlowRevisionSummary["state"]): string {
  return state === "pending" ? "z-badge z-badge-variant-warning-light" : state === "confirmed" ? "z-badge z-badge-variant-primary-light" : "z-badge z-badge-variant-secondary";
}

export function FlowSteps({ definition }: { readonly definition: FlowDefinition }) {
  const byId = new Map(definition.graph.nodes.map((node) => [node.id, node]));
  const { order, cyclic } = flowOrder(definition.graph);
  return <ol className="flows-steps" aria-label={text("flows.steps")}>
    {[...order, ...cyclic].map((id) => {
      const node = byId.get(id)!;
      if (node.kind === "relay") return null;
      const inputs = flowInputs(node);
      const outputs = flowOutputs(node);
      return <li key={id} className={`flows-step flows-step--${node.kind}`}>
        <div className="flows-step-head"><span className="z-badge z-badge-variant-secondary">{text(node.kind === "output" && node.destination.type === "lark" ? "flows.destination.lark" : `flows.node.${node.kind}`)}</span><strong className="ui-text-truncate">{node.title}</strong></div>
        {node.kind === "trigger" && node.trigger.type === "folder" ? <p className="muted">{text("flows.trigger.folderReplace")}</p> : null}
        {inputs.length === 0 ? null : <p className="muted">{text("flows.inputs")}: {inputs.map((port) => `${port.name} (${text(`flows.port.${port.kind}`)})`).join("，")}</p>}
        {outputs.length === 0 ? null : <p className="muted">{text("flows.outputs")}: {outputs.map((port) => `${port.name} (${text(`flows.port.${port.kind}`)})`).join("，")}</p>}
      </li>;
    })}
  </ol>;
}

function when(at: number): string {
  return new Date(at).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
}

export function triggerLabel(trigger: FlowTriggerInfo["trigger"]): string {
  if (trigger.type === "cron") return text("flows.trigger.label.cron", { cron: trigger.cron });
  if (trigger.type === "once") return text("flows.trigger.label.once", { time: when(trigger.at) });
  if (trigger.type === "service") return text("flows.trigger.label.service", { source: trigger.source });
  if (trigger.type === "folder") return text("flows.trigger.label.folder", { path: `${trigger.path}/${trigger.pattern}` });
  if (trigger.type === "flow") return text("flows.trigger.label.flow");
  return text("flows.trigger.manual");
}

function flowPreview(flow: FlowSummary): string {
  const triggers = flow.triggers.map((item) => {
    const state = item.state !== "active" ? text(`flows.trigger.state.${item.state}`)
      : item.nextAt === null ? "" : text("flows.trigger.next", { time: when(item.nextAt) });
    return [triggerLabel(item.trigger), state].filter(Boolean).join(" · ");
  });
  return triggers.join(" · ") || flow.description || text("flows.trigger.manual");
}

const readOnlyMedia = () => window.matchMedia?.("(max-width: 767px), (pointer: coarse)");
const readOnlySnapshot = () => readOnlyMedia()?.matches ?? false;
function watchReadOnly(listener: () => void) {
  const media = readOnlyMedia();
  media?.addEventListener?.("change", listener);
  return () => media?.removeEventListener?.("change", listener);
}

export function FlowsView({ projects, selected, localProjects, machines, awaiting = noneAwaiting, flow, selectFlow, selectProject, followLinkedProject = true, topicChanged, conversation, update, connections = 0, api = flowApi, triggersOnly: initialFilter = false }: FlowsViewProps) {
  const readOnly = useSyncExternalStore(watchReadOnly, readOnlySnapshot, () => false);
  const project = typeof selected === "string" ? projects.find((row) => sameRepository(row.id, selected)) ?? { id: selected, label: selected.split("/").at(-1) ?? selected, pinned: false } : undefined;
  const local = project?.local === true ? localProjects.find((row) => row.id === project.id) : undefined;
  const [allFlows, setAllFlows] = useState<readonly FlowSummary[]>([]);
  const [listRead, setListRead] = useState<"loading" | "failed" | "ready">("loading");
  const [listAttempt, setListAttempt] = useState(0);
  const [unread, setUnread] = useState<{ readonly flow: string; readonly state: "failed" | "missing" }>();
  const [loadedDetail, setDetail] = useState<FlowDetail | null>(null);
  const detail = loadedDetail?.id === flow ? loadedDetail : null;
  const activeFlow = useRef(flow);
  activeFlow.current = flow;
  const [definitions, setDefinitions] = useState<ReadonlyMap<number, FlowDefinition>>(new Map());
  const [editor, dispatch] = useReducer(editFlow, emptyDefinition, editorOf);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [peers, setPeers] = useState<FlowPeers>([]);
  const [syncNotice, setSyncNotice] = useState("");
  const listId = useId();
  const sideId = useId();
  const activity = useRef<HTMLDivElement>(null);
  const [activityOpen, setActivityOpen] = useState(false);
  const newImporter = useRef<HTMLInputElement>(null);
  const installation = remoteName() ?? "";
  const [runs, setRuns] = useState<readonly FlowRun[]>([]);
  const [proposals, setProposals] = useState<readonly FlowProposalCard[]>([]);
  const [library, setLibrary] = useState<ModuleLibraryState | null>(null);
  const [promotions, setPromotions] = useState<readonly ModulePromotion[]>([]);
  const [libraryName, setLibraryName] = useState("");
  const [selectedRun, setSelectedRun] = useState<number | null>(null);
  const [runForm, setRunForm] = useState<Record<string, string> | null>(null);
  const editorRef = useRef(editor);
  editorRef.current = editor;
  const loadedFlow = useRef<string | null>(null);
  const loadRequest = useRef(0);
  const layoutWrites = useRef(Promise.resolve());
  const [base, setBase] = useState<number | null>(null);
  const [restored, setRestored] = useState(false);
  useLayoutEffect(() => {
    if (flow !== undefined && loadedFlow.current === flow && editor.dirty && base !== null) saveFlowDraft(flow, base, editor.draft);
  }, [flow, editor.dirty, editor.draft, base]);
  const canvas = useRef<HTMLElement>(null);
  useEffect(() => {
    const finishField = () => {
      const field = document.activeElement;
      if ((field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) && canvas.current?.contains(field)) {
        flushSync(() => field.blur());
      }
    };
    window.addEventListener("pagehide", finishField);
    return () => window.removeEventListener("pagehide", finishField);
  }, []);
  const importer = useRef<HTMLInputElement>(null);
  const [triggersOnly, setTriggersOnly] = useState(initialFilter);
  const [deleting, setDeleting] = useState(false);
  useEffect(() => { if (initialFilter) setTriggersOnly(true); }, [initialFilter]);
  const pickerProjects = useMemo(() => {
    const known = new Map(projects.map((item) => [item.id.toLowerCase(), item]));
    for (const { project } of allFlows) {
      if (project !== null && !known.has(project.toLowerCase())) known.set(project.toLowerCase(), { id: project, label: project, pinned: false });
    }
    return [...known.values()];
  }, [projects, allFlows]);
  const flows = selected === undefined ? allFlows : allFlows.filter((item) => sameRepository(selected, item.project));
  const flowUpdate = update !== undefined && update.flow === flow ? update : undefined;

  useEffect(() => {
    let live = true;
    void api.all().then((answer) => {
      if (!live) return;
      if (!answer.ok) { setListRead((read) => read === "ready" ? read : "failed"); return; }
      setAllFlows(answer.value.flows);
      setPeers(answer.value.peers ?? []);
      setListRead("ready");
    });
    return () => { live = false; };
  }, [api, connections, update, listAttempt]);

  useEffect(() => {
    let live = true;
    const refresh = async () => {
      if (document.hidden) return;
      const answer = await api.peers();
      if (live && answer.ok) setPeers(answer.value.peers);
    };
    const timer = window.setInterval(refresh, 10_000);
    document.addEventListener("visibilitychange", refresh);
    return () => { live = false; window.clearInterval(timer); document.removeEventListener("visibilitychange", refresh); };
  }, [api]);

  const settled = useMemo(() => new Map<string, FlowDefinition>(), [api]);
  const load = useCallback(async (id: string, refreshClean: boolean) => {
    if (activeFlow.current !== id) return;
    const request = ++loadRequest.current;
    const answer = await api.flow(id, loadedFlow.current !== id);
    if (activeFlow.current !== id || request !== loadRequest.current) return;
    if (!answer.ok) {
      if (answer.error === "not_found") setDetail(null);
      setUnread({ flow: id, state: answer.error === "not_found" ? "missing" : "failed" });
      return;
    }
    const found = answer.value.flow;
    const map = new Map<number, FlowDefinition>();
    let unreadable = false;
    await Promise.all(found.revisions.map(async ({ revision }) => {
      const key = `${id}/${revision}`;
      let definition = settled.get(key);
      if (definition === undefined) {
        const read = await api.revision(id, revision);
        if (!read.ok) { unreadable = true; return; }
        definition = read.value.revision.definition;
        if (read.value.revision.state !== "pending") settled.set(key, definition);
      }
      map.set(revision, definition);
    }));
    if (activeFlow.current !== id || request !== loadRequest.current) return;
    if (unreadable) { setUnread({ flow: id, state: "failed" }); return; }
    setUnread(undefined);
    setDetail(found);
    setAllFlows((current) => current.some((item) => item.id === id) ? current.map((item) => item.id === id ? found : item) : [...current, found]);
    setDefinitions(map);
    const visible = found.revisions.findLast((item) => item.state !== "discarded" && item.state !== "superseded");
    const latest = map.get(visible?.revision ?? found.latestRevision);
    if (latest !== undefined && (loadedFlow.current !== id || (refreshClean && !editorRef.current.dirty))) {
      const draft = loadedFlow.current === id ? null : loadFlowDraft(id);
      dispatch({ type: "load", definition: draft?.definition ?? latest, restored: draft !== null });
      setRestored(draft !== null);
      loadedFlow.current = id;
      setBase(draft?.base ?? found.latestRevision);
    }
  }, [api, settled]);

  useEffect(() => {
    if (flow === undefined) { loadRequest.current++; setDetail(null); loadedFlow.current = null; setBase(null); dispatch({ type: "load", definition: emptyDefinition }); return; }
    setUnread(undefined);
    void load(flow, false);
  }, [flow, load]);

  useEffect(() => {
    if (flowUpdate === undefined || flow === undefined) return;
    void load(flow, true);
  }, [flowUpdate]);

  useEffect(() => {
    if (followLinkedProject && detail !== null && selected !== undefined && !sameRepository(detail.project, selected)) selectProject?.(detail.project, detail.id);
  }, [detail, followLinkedProject, selected, selectProject]);

  const flowRead = detail !== null || flow === undefined || (unread?.flow === flow && unread.state === "missing") ? "ready" : unread?.flow === flow ? "failed" : "loading";
  const retryFlow = () => {
    if (flow === undefined) return;
    setUnread(undefined);
    void load(flow, false);
  };
  const retryList = () => {
    setListRead((read) => read === "ready" ? read : "loading");
    setListAttempt((attempt) => attempt + 1);
  };
  const canvasRead = flowRead === "ready" && detail === null ? listRead : flowRead;
  const flowSummary = flow === undefined ? undefined : detail ?? allFlows.find((item) => item.id === flow);
  const conversationProject = selected !== undefined ? selected : flow === undefined ? null : flowSummary?.project;
  const [opened, setOpened] = useState<{ readonly project: string | null; readonly topic: string | null }>();
  useEffect(() => {
    if (conversationProject === undefined) return;
    let live = true;
    void api.conversation(conversationProject).then((answer) => { if (live) setOpened((before) => ({ project: conversationProject, topic: answer.ok ? answer.value.topic : before?.project === conversationProject ? before.topic : null })); });
    return () => { live = false; };
  }, [api, connections, conversationProject]);
  const conversationTopic = opened !== undefined && opened.project === conversationProject ? opened.topic : null;
  useEffect(() => { topicChanged?.(conversationTopic); }, [conversationTopic, topicChanged]);
  useEffect(() => () => topicChanged?.(null), [topicChanged]);
  const [phonePane, setPhonePane] = useState<"flows" | "conversation">("flows");

  const runsRequest = useRef(0);
  const loadRuns = useCallback(async (id: string, choose?: number) => {
    if (activeFlow.current !== id) return;
    const request = ++runsRequest.current;
    const answer = await api.runs(id);
    if (!answer.ok || activeFlow.current !== id) return;
    const active = activeRunOf(answer.value.runs);
    if (request !== runsRequest.current) return active;
    setRuns(answer.value.runs);
    if (active !== undefined) setRunForm(null);
    setSelectedRun((current) => active?.ticket ?? choose ?? (current !== null && answer.value.runs.some((item) => item.ticket === current) ? current : answer.value.runs[0]?.ticket ?? null));
    return active;
  }, [api]);

  const loadProposals = useCallback(async (id: string) => {
    const [answer, promoted] = await Promise.all([api.proposals(id), api.promotions(id)]);
    if (activeFlow.current !== id) return;
    if (answer.ok) setProposals(answer.value.proposals);
    if (promoted.ok) setPromotions(promoted.value.promotions);
  }, [api]);

  useEffect(() => {
    let live = true;
    void api.modules().then((answer) => { if (live && answer.ok) setLibrary(answer.value.library); });
    return () => { live = false; };
  }, [api, connections]);

  useEffect(() => {
    setRuns([]);
    setProposals([]);
    setPromotions([]);
    setSelectedRun(null);
    setRunForm(null);
    if (flow !== undefined) {
      void loadRuns(flow);
      void loadProposals(flow);
    }
  }, [flow, loadRuns, loadProposals]);

  useEffect(() => {
    if (flowUpdate !== undefined && flow !== undefined) {
      void loadRuns(flow);
      void loadProposals(flow);
    }
  }, [flowUpdate]);

  const caughtUp = useRef(connections);
  useEffect(() => {
    if (caughtUp.current === connections) return;
    caughtUp.current = connections;
    if (flow === undefined) return;
    void load(flow, true);
    void loadRuns(flow);
    void loadProposals(flow);
  }, [connections, flow, load, loadRuns, loadProposals]);

  const problems = useMemo(() => checkFlowDefinition(editor.draft, { runnable: true }).problems, [editor.draft]);
  const latest = detail?.revisions.findLast((item) => item.state !== "discarded" && item.state !== "superseded");
  const pending = latest?.state === "pending" ? latest : undefined;
  const completion = pending && !editor.dirty ? detail?.completion : undefined;
  const confirmedDefinition = detail?.confirmedRevision === null || detail === null ? undefined : definitions.get(detail.confirmedRevision);
  const newer = detail !== null && base !== null && detail.latestRevision !== base;
  const parent = pending?.origin === "brain" ? detail?.revisions.find((revision) => revision.revision === pending.basedOn) : undefined;
  const diffBase = parent?.origin === "editor" && parent.state === "pending" ? definitions.get(parent.revision) : confirmedDefinition;
  const diff = pending !== undefined && !editor.dirty && !newer ? flowDiff(diffBase?.graph, editor.draft.graph) : null;

  const run = async (work: () => Promise<Answer<unknown>>, after?: () => void) => {
    setBusy(true);
    setMessage(null);
    const answer = await work();
    setBusy(false);
    if (!answer.ok) { setMessage(failure(answer)); return; }
    after?.();
  };

  const sync = (peer: string) => run(async () => {
    const answer = await api.sync(peer);
    if (answer.ok) {
      setPeers(answer.value.peers);
      setSyncNotice(answer.value.blocked ? text("flows.sync.blocked", { count: answer.value.blocked }) : text("flows.sync.queued"));
    } else setSyncNotice(failure(answer));
    return answer;
  });
  const setSync = (item: FlowSummary, peer: string) => run(async () => {
    const answer = await api.setSync(item.id, !item.sync?.enabled, peer);
    if (answer.ok) {
      setSyncNotice("");
      setAllFlows((rows) => rows.map((row) => row.id === item.id ? answer.value.flow : row));
      if (activeFlow.current === item.id) setDetail(answer.value.flow);
    } else setSyncNotice(failure(answer));
    return answer;
  });
  const createFlow = async (template?: FlowDefinition, origin?: "import") => {
    const definition = template ?? { title: text("flows.newTitle"), graph: { nodes: [newNode("trigger", "trigger-1", { x: 24, y: 24 }, text("flows.node.trigger"))], edges: [] } };
    const answer = await api.create(project?.id ?? null, definition, origin);
    if (answer.ok) {
      setAllFlows((current) => [...current.filter((item) => item.id !== answer.value.flow.id), answer.value.flow]);
      selectFlow?.(answer.value.flow.id);
    }
    return answer;
  };
  const create = (template?: FlowDefinition) => run(() => createFlow(template));
  const save = () => detail === null ? undefined : run(async () => {
    const answer = await api.propose(detail.id, editor.draft, base ?? detail.latestRevision);
    if (answer.ok) clearFlowDraft(detail.id, editor.draft);
    if (answer.ok && activeFlow.current === detail.id) {
      setRestored(false);
      setBase(answer.value.revision);
      if (editorRef.current.draft === editor.draft) dispatch({ type: "load", definition: editor.draft });
      await load(detail.id, true);
    }
    return answer;
  });
  const decide = (action: "confirm" | "discard") => detail === null || pending === undefined ? undefined : run(async () => {
    const answer = await (action === "confirm" ? api.confirm(detail.id, pending.revision) : api.discard(detail.id, pending.revision));
    if (answer.ok) await load(detail.id, true);
    return answer;
  });
  const reviewable = pending !== undefined && definitions.has(pending.revision) && !editor.dirty && !newer;
  const schedule = detail === null || !reviewable ? undefined : scheduleOfDefinition(editor.draft, detail.project);
  const reviewButtons = (confirmClass: string, discardClass: string) => pending === undefined ? null : <>
    <button type="button" className={`ui-button ui-button-variant-default ui-button-size-sm ${confirmClass}`} disabled={busy || problems.length > 0} onClick={() => void decide("confirm")}>{text("flows.confirm", { revision: pending.revision })}</button>
    <button type="button" className={`ui-button ui-button-variant-outline ui-button-size-sm ${discardClass}`} disabled={busy} onClick={() => void decide("discard")}>{text("flows.discard", { revision: pending.revision })}</button>
  </>;
  const importFile = (file: File, asNew = false) => run(async () => {
    let value: unknown;
    try {
      value = JSON.parse(await file.text());
    } catch {
      return { ok: false, error: "bad_request", reason: text("flows.importFailed") };
    }
    if (asNew || detail === null) {
      const parsed = FlowExport.safeParse(value);
      return parsed.success ? createFlow(parsed.data.flow, "import") : { ok: false, error: "bad_request", reason: text("flows.importFailed") };
    }
    const answer = await api.importFile(detail.id, value);
    if (answer.ok) await load(detail.id, true);
    return answer.ok || answer.error !== "invalid_flow" ? answer : { ok: false, error: answer.error, reason: text("flows.importFailed") };
  });

  const runnable = detail === null || detail.confirmedRevision === null ? undefined : definitions.get(detail.confirmedRevision);
  const unknownProject = detail?.sync?.unknownProject === true;
  const ownerInputs = runnable?.graph.nodes.flatMap((node) => node.kind === "input" && node.source.type === "owner" ? [{ id: node.id, title: node.title, ask: node.source.ask }] : []) ?? [];
  const activeRun = activeRunOf(runs);
  const launchRun = async (id: string, request: () => ReturnType<FlowApi["startRun"]>) => {
    setBusy(true);
    setMessage(null);
    try {
      const answer = await request();
      if (activeFlow.current !== id) return;
      if (answer.ok) {
        setRunForm(null);
        await loadRuns(id, answer.value.run?.ticket);
      } else if (answer.error !== "conflict" || !await loadRuns(id)) {
        if (activeFlow.current === id) setMessage(answer.reason ?? failure(answer));
      }
    } finally {
      setBusy(false);
    }
  };
  const startRun = (inputs: Record<string, string>) => detail === null || activeRun !== undefined ? undefined : launchRun(detail.id, () => api.startRun(detail.id, inputs));
  const decideRun = (target: FlowRun, decision: FlowApprovalDecision) => detail === null || target.approval === null ? undefined : run(async () => {
    const answer = await api.decide(target.ticket, target.approval!.id, decision);
    if (answer.ok) await loadRuns(detail.id);
    return answer;
  });
  const resumeRun = (target: FlowRun) => launchRun(target.flow, () => api.resume(target.ticket));
  const currentRun = runs.find((item) => item.ticket === selectedRun);
  const shownRun = activeRun ?? (editor.dirty ? undefined : currentRun);
  const reviewedGraph = shownRun === undefined ? undefined : definitions.get(shownRun.revision)?.graph;
  const runDiff = useMemo(() => flowDiff(reviewedGraph, editor.draft.graph), [reviewedGraph, editor.draft.graph]);
  const newRunNodes = new Set([...runDiff.added, ...runDiff.changed]);
  const canvasRun = shownRun === undefined ? undefined : {
    ...shownRun,
    nodes: Object.fromEntries(Object.entries(shownRun.nodes).filter(([id]) => !newRunNodes.has(id))),
  };
  const unrunEdges = new Set(runDiff.addedEdges.map(flowEdgeKey));
  const attention = waitingApproval(activeRun) || proposals.some((item) => item.state === "pending");
  const decideProposal = (card: FlowProposalCard, accept: boolean) => detail === null ? undefined : run(async () => {
    const answer = await api.decideProposal(card.ticket, card.index, accept);
    if (answer.ok) await loadProposals(detail.id);
    return answer;
  });
  const libraryAction = (work: () => ReturnType<FlowApi["modules"]>) => run(async () => {
    const answer = await work();
    if (answer.ok) setLibrary(answer.value.library);
    return answer;
  });
  const promote = (node: string) => detail === null ? undefined : run(async () => {
    const answer = await api.promote(detail.id, node);
    if (answer.ok) setPromotions((current) => [...current, answer.value.promotion]);
    return answer;
  });
  const savedDefinition = detail === null ? undefined : definitions.get(detail.latestRevision);
  const moduleTools = library?.library === null || library === null ? undefined : {
    modules: library.modules, promotions, busy,
    saved: (node: string) => !editor.dirty && savedDefinition?.graph.nodes.some((item) => item.id === node) === true,
    promote: (node: string) => void promote(node),
  };
  const distilling = detail !== null && (proposals.length > 0 || editor.draft.graph.nodes.some((node) => node.kind === "output" && node.destination.type === "proposals"));

  useEffect(() => {
    setDeleting(false);
    setActivityOpen(false);
    setMessage(null);
  }, [flow]);
  const act = (action: "pause" | "resume" | "delete") => detail === null ? undefined : run(async () => {
    const answer = await api.act(detail.id, action);
    if (answer.ok) {
      setDeleting(false);
      if (action === "delete") {
        clearFlowDraft(detail.id);
        setAllFlows((current) => current.filter((item) => item.id !== detail.id));
        selectFlow?.(null);
      } else {
        await load(detail.id, false);
        setAllFlows((current) => current.map((item) => item.id === detail.id && answer.value.flow !== undefined ? answer.value.flow : item));
      }
    }
    return answer;
  });

  const keys = (event: KeyboardEvent) => {
    if (readOnly || (event.target as HTMLElement).closest("input, textarea, select") !== null) return;
    const command = event.ctrlKey || event.metaKey;
    if (command && event.key.toLowerCase() === "z") { event.preventDefault(); dispatch({ type: event.shiftKey ? "redo" : "undo" }); }
    else if (command && event.key.toLowerCase() === "y") { event.preventDefault(); dispatch({ type: "redo" }); }
    else if (event.key === "Delete" || event.key === "Backspace") { event.preventDefault(); dispatch({ type: "delete" }); }
  };

  useEffect(() => { if (editor.selected !== null) setActivityOpen(false); }, [editor.selected]);

  useEffect(() => {
    if (editor.selected === null && !activityOpen) return;
    const dismiss = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      setActivityOpen(false);
      dispatch({ type: "select", selected: null });
    };
    window.addEventListener("keydown", dismiss);
    return () => window.removeEventListener("keydown", dismiss);
  }, [editor.selected, activityOpen]);

  const choices = useMemo(() => nodeChoices(allFlows.filter((item) => item.id !== flow), library?.modules ?? []), [allFlows, flow, library]);
  const tools = <details className="flows-module-menu" onKeyDown={closeMenuOnEscape}>
      <summary className="ui-button ui-button-variant-ghost ui-button-size-icon-sm ui-icon-button" aria-label={text("flows.modules.title")} title={text("flows.modules.title")}><Icon name="repo" /></summary>
      <div className="flows-floating-menu flows-modules" role="group" aria-label={text("flows.modules.title")}>
        {library === null ? null : library.library === null ? <>
          <input className="ui-input flows-module-library" data-size="md" name="module-library" aria-label={text("flows.modules.library")} placeholder={library.suggested} value={libraryName} onChange={(event) => setLibraryName(event.target.value)} />
          <button type="button" className="ui-button ui-button-variant-outline ui-button-size-sm flows-module-enable" disabled={busy} onClick={() => void libraryAction(() => api.enableModules(libraryName.trim() === "" ? library.suggested : libraryName.trim()))}>{text("flows.modules.enable")}</button>
        </> : <>
          {library.modules.length === 0 ? <span className="muted">{text("flows.modules.none")}</span> : library.modules.map((item) => {
            const latest = item.versions[0]!;
            return <span key={item.id} className="flows-library-entry" title={latest.manifest.description}>{latest.manifest.title} · {latest.version}</span>;
          })}
          <button type="button" className="ui-button ui-button-variant-outline ui-button-size-sm flows-module-refresh" disabled={busy} onClick={() => void libraryAction(() => api.refreshModules())}>{text("flows.modules.refresh")}</button>
          {library.problems.length === 0 ? null : <span className="z-badge z-badge-variant-destructive-light" title={library.problems.join("\n")}>{text("flows.modules.problems", { count: library.problems.length })}</span>}
        </>}
      </div>
    </details>;
  const pick = (id: string | null) => {
    const target = allFlows.find((item) => item.id === id);
    if (selectProject !== undefined && target !== undefined && selected !== undefined && !sameRepository(selected, target.project)) selectProject(target.project, target.id);
    else selectFlow?.(id);
  };
  const runBadge = runs.some(waitingApproval) ? text("flows.run.node.waiting") : runs[0]?.state === "stopped" ? text("ticket.state.stopped")
    : runs[0]?.state === "working" ? text("ticket.state.working") : undefined;
  return <div className="flows" data-project={project?.id} data-phone-pane={phonePane} data-readonly={readOnly || undefined} data-unsaved={editor.dirty ? "" : undefined}>
    <div className="flows-phone-switch" role="group" aria-label={text("flows.conversation")}>
      {(["flows", "conversation"] as const).map((pane) => <button key={pane} type="button" aria-pressed={phonePane === pane}
        className={phonePane === pane ? "ui-button ui-button-variant-secondary ui-button-size-sm" : "ui-button ui-button-variant-ghost ui-button-size-sm"}
        onClick={() => setPhonePane(pane)}>{text(`flows.phone.${pane}`)}</button>)}
    </div>
    <FlowBrowser id={listId} flows={flows} projects={projects} current={flow} select={pick} triggersOnly={triggersOnly} toggleFilter={() => setTriggersOnly(!triggersOnly)}
      peers={peers} sync={(peer) => void sync(peer)} setSync={(item, target) => void setSync(item, target)} syncNotice={syncNotice}
      busy={busy} create={() => void create()} distil={project?.local === true ? () => void create(distilFlowDefinition()) : undefined}
      importFlow={() => newImporter.current?.click()} summary={flowPreview} runBadge={runBadge} awaiting={awaiting} read={listRead} retry={retryList}>
      {local === undefined ? null : <details className="flows-project-info"><summary>{local.path}</summary><MachineReach project={local} machines={machines} /></details>}
      <p className="flows-readonly muted">{text("flows.readOnly")}</p>
    </FlowBrowser>
    <input ref={newImporter} type="file" accept="application/json,.json" hidden onChange={(event) => {
      const file = event.target.files?.[0];
      event.target.value = "";
      if (file !== undefined) void importFile(file, true);
    }} />
    <TopicPaneDivider controls={listId} widthKey={`flows.listWidth:${installation}`} fraction={0.25} defaultWidth={248} label={text("flows.resizeList")} />
    <section className="flows-pane flows-chat" id={sideId} aria-label={text("flows.conversation")}>
      <div className="flows-chat-head"><span>{text("flows.conversation")}</span>
        <span className={flowSummary === undefined ? "z-badge z-badge-variant-secondary flows-focus" : "z-badge z-badge-variant-primary-light flows-focus"}
          title={flowSummary?.title}>{flowSummary === undefined ? text("flows.focusNone") : text("flows.focus", { flow: flowSummary.title })}</span>
      </div>
      <div className="flows-topic">{conversationTopic !== null && conversation ? conversation : <Empty icon="chat" title={text("flows.conversationEmpty")} hint={text("flows.conversationEmptyHint")} />}</div>
    </section>
    <TopicPaneDivider controls={sideId} widthKey={`flows.chatWidth:${installation}`} remaining={{ before: listId, minimum: 320 }}
      property="--flow-chat-width" className="flows-chat-divider" defaultWidth={336} label={text("workbench.resizePanel")} />
    <FlowTabs flows={allFlows} selected={flow} select={pick} />
    <section ref={canvas} className="flows-pane flows-canvas" aria-label={text("flows.canvas")} onKeyDown={keys} tabIndex={-1}>
      <div className="flows-overlay-top">
        <div className="flows-controls">
          {selectProject === undefined ? null : <div className="flows-project-hud canvas-hud"><ProjectSelect className="flows-project" projects={pickerProjects} selected={selected}
            select={(next) => selectProject(next, flow)} /></div>}
          {detail === null ? null : <div className="flows-toolbar canvas-hud" role="group" aria-label={text("flows.toolbar")}>
            <div className="flows-actions">
              {readOnly ? null : <button type="button" className="ui-button ui-button-variant-default ui-button-size-sm flows-save" disabled={busy || !editor.dirty || newer} onClick={() => void save()}>{text(busy ? "flows.saving" : "flows.save")}</button>}
              {reviewable ? reviewButtons("flows-confirm", "flows-discard") : null}
              {detail.scheduled ? null : <button type="button" className="ui-button ui-button-variant-default ui-button-size-sm flows-run-start" disabled={busy || activeRun !== undefined || runnable === undefined || unknownProject}
                title={activeRun ? text("flows.run.active", { reference: activeRun.reference }) : runnable === undefined ? text("flows.run.needsConfirm") : undefined}
                onClick={() => { if (ownerInputs.length === 0) void startRun({}); else setRunForm(Object.fromEntries(ownerInputs.map((input) => [input.id, ""]))); }}>{text("flows.run.start")}</button>}
            </div>
            {readOnly ? null : <details className="flows-more" onKeyDown={closeMenuOnEscape}>
              <summary className="ui-button ui-button-variant-ghost ui-button-size-icon-sm ui-icon-button" aria-label={text("flows.moreActions")} title={text("flows.moreActions")}><Icon name="more" /></summary>
              <div className="flows-floating-menu">
                <button type="button" className="ui-button ui-button-variant-outline ui-button-size-sm" disabled={editor.past.length === 0} onClick={() => dispatch({ type: "undo" })}>{text("flows.undo")}</button>
                <button type="button" className="ui-button ui-button-variant-outline ui-button-size-sm" disabled={editor.future.length === 0} onClick={() => dispatch({ type: "redo" })}>{text("flows.redo")}</button>
                {detail.triggers.some((item) => item.state === "active") ? <button type="button" className="ui-button ui-button-variant-outline ui-button-size-sm flows-pause" disabled={busy} onClick={() => void act("pause")}>{text("flows.triggers.pause")}</button> : null}
                {detail.triggers.some((item) => item.state === "paused") ? <button type="button" className="ui-button ui-button-variant-outline ui-button-size-sm flows-resume-triggers" disabled={busy} onClick={() => void act("resume")}>{text("flows.triggers.resume")}</button> : null}
                <button type="button" className={deleting ? "ui-button ui-button-variant-destructive ui-button-size-sm flows-delete-flow" : "ui-button ui-button-variant-outline ui-button-size-sm flows-delete-flow"} disabled={busy}
                  onClick={() => { if (deleting) void act("delete"); else setDeleting(true); }}>{text(deleting ? "flows.deleteConfirm" : "flows.delete")}</button>
                <a className="ui-button ui-button-variant-outline ui-button-size-sm" href={api.exportHref(detail.id, detail.latestRevision)} download>{text("flows.export")}</a>
                <button type="button" className="ui-button ui-button-variant-outline ui-button-size-sm" disabled={busy || editor.dirty} onClick={() => importer.current?.click()}>{text("flows.import")}</button>
                <input ref={importer} type="file" accept="application/json,.json" hidden onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (file !== undefined) void importFile(file);
                }} />
              </div>
            </details>}
            <button type="button" className="ui-button ui-button-variant-ghost ui-button-size-icon-sm ui-icon-button flows-activity-button" aria-label={text("flows.activity")} title={text("flows.activity")}
              aria-expanded={activityOpen} onClick={() => { dispatch({ type: "select", selected: null }); setActivityOpen(!activityOpen); }}><Icon name="history" />
              {attention ? <span className="flows-attention" /> : null}
            </button>
          </div>}
        </div>
        {detail === null ? null : <div className="flows-status" role="status">
          {unknownProject ? <span className="z-badge z-badge-variant-warning-light">{text("flows.sync.unknown", { project: detail.project ?? "" })}</span> : null}
          {detail.sync?.refusal === undefined ? null : <span className="flows-sync-refused">{text("flows.sync.notReceived", { reason: detail.sync.refusal })}</span>}
          {completion ? <span className="flows-completion z-badge z-badge-variant-warning-light">{text(completion === "pending" ? "flows.completing" : "flows.completionReview")}</span>
            : pending !== undefined && !editor.dirty ? <span className="z-badge z-badge-variant-warning-light">{text("flows.pendingNotice", { revision: pending.revision, origin: pending.conflict ? text("flows.sync.conflict", { peer: pending.peer ?? "" }) : pending.peer ?? text(`flows.origin.${pending.origin}`) })}</span>
            : detail.confirmedRevision === null ? <span className="z-badge z-badge-variant-secondary">{text("flows.notRunnable")}</span>
              : unknownProject ? null : <span className="z-badge z-badge-variant-primary-light">{text("flows.runnable", { revision: detail.confirmedRevision })}</span>}
          {activeRun ? <button type="button" className="flows-active-run z-badge z-badge-variant-primary-light" onClick={() => {
            setSelectedRun(activeRun.ticket);
            dispatch({ type: "select", selected: null });
            if (window.matchMedia?.("(max-width: 767px)").matches) activity.current?.scrollIntoView?.({ block: "start" });
            else setActivityOpen(true);
            if (activity.current) activity.current.scrollTop = 0;
          }}>{text(waitingApproval(activeRun) ? "flows.run.awaitingApproval" : "flows.run.active", { reference: activeRun.reference })}</button> : shownRun === undefined ? null : <span className="z-badge z-badge-variant-secondary">{text("flows.run.showing", { reference: shownRun.reference })}</span>}
          {editor.dirty ? <span className="z-badge z-badge-variant-warning-light">{text(restored ? "flows.restored" : "flows.unsaved")}</span> : null}
          {completion === "pending" ? null : <span className={problems.length === 0 ? "z-badge z-badge-variant-primary-light" : "z-badge z-badge-variant-destructive-light"}>{problems.length === 0 ? text("flows.valid") : text("flows.problems", { count: problems.length })}</span>}
          {message === null ? null : <span className="z-badge z-badge-variant-destructive-light flows-message">{message}</span>}
          {newer && base !== null ? <span className="z-badge z-badge-variant-warning-light">{text("flows.draftBase", { revision: base })}</span> : null}
          {editor.dirty || newer ? <button type="button" className="ui-button ui-button-variant-outline ui-button-size-sm flows-reload" disabled={busy || !definitions.has(latest?.revision ?? detail.latestRevision)} onClick={() => {
            const saved = definitions.get(latest?.revision ?? detail.latestRevision);
            if (!saved) return;
            clearFlowDraft(detail.id);
            setRestored(false);
            setBase(detail.latestRevision);
            setMessage(null);
            dispatch({ type: "load", definition: saved });
          }}>{newer ? text("flows.newerRevision", { revision: detail.latestRevision }) + " · " : ""}{text(editor.dirty ? "flows.discardDraft" : "flows.reload")}</button> : null}
        </div>}
      </div>
      {detail === null && canvasRead === "loading" ? <div className="flows-canvas-empty" role="status"><Icon name="flow" /><strong>{text("read.loading")}</strong></div>
        : detail === null && canvasRead === "failed" ? <div className="flows-canvas-empty" role="alert"><Icon name="alert" /><strong>{text("read.failed")}</strong><button type="button" className="ui-button ui-button-variant-outline ui-button-size-default" onClick={flowRead === "failed" ? retryFlow : retryList}>{text("read.retry")}</button></div>
        : detail === null ? <div className="flows-canvas-empty"><Icon name="flow" /><strong>{text(flows.length === 0 ? "flows.listEmpty" : "flows.canvasEmpty")}</strong><button type="button" className="ui-button ui-button-variant-default ui-button-size-default flows-empty-new" disabled={busy} onClick={() => void create()}>{text("flows.new")}</button>{message === null ? null : <span role="alert">{message}</span>}</div> : <>
        <FlowCanvas key={`${detail.id}-${readOnly}`} readOnly={readOnly} choices={choices} flows={allFlows} saveLayout={(node, position) => {
          const id = detail.id;
          layoutWrites.current = layoutWrites.current.then(async () => { const answer = await api.layout(id, node, position); if (!answer.ok) setMessage(failure(answer)); });
        }} graph={editor.draft.graph} selected={editor.selected} problems={problems} diff={diff} run={canvasRun} unrunEdges={unrunEdges} dispatch={dispatch} tools={tools} modules={moduleTools} flowId={detail.id} />
        <div ref={activity} className="flows-activity" data-open={activityOpen}>
          <div className="flows-activity-heading"><strong>{text("flows.activity")}</strong>
            <button type="button" className="sidebar-icon-button" aria-label={text("flows.form.close")} onClick={() => setActivityOpen(false)}><Icon name="x" /></button>
          </div>
          <FlowRuns runs={runs} active={activeRun} selected={selectedRun} selectedNodes={currentRun && definitions.get(currentRun.revision)?.graph.nodes} select={setSelectedRun} busy={busy}
            decide={(target, decision) => void decideRun(target, decision)} resume={(target) => void resumeRun(target)} />
          {distilling ? <FlowProposals proposals={proposals} busy={busy} decide={(card, accept) => void decideProposal(card, accept)} /> : null}
          {schedule === undefined ? null : <div className="flows-schedule-review">
            <strong>{text("flows.state.pending")}</strong>
            <span className="muted">{triggerLabel(triggerOfRecurrence(schedule.recurrence))}</span>
            <p>{schedule.instruction}</p>
            <div className="flows-actions">{reviewButtons("flows-schedule-confirm", "flows-schedule-discard")}</div>
            {message === null ? null : <span role="alert">{message}</span>}
          </div>}
          {readOnly && reviewable && schedule === undefined ? <div className="flows-actions">{reviewButtons("flows-review-confirm", "flows-review-discard")}</div> : null}
          <FlowSteps definition={editor.draft} />
          <section className="flows-revisions" aria-label={text("flows.revisions")}>
            <h3>{text("flows.revisions")}</h3>
            <ol>
              {[...detail.revisions].reverse().map((revision) => <li key={revision.revision} className="flows-revision">
                <div className="flows-revision-head">
                  <strong>{text("flows.revisionLine", { revision: revision.revision })}</strong>
                  <span className={stateChip(revision.state)}>{text(`flows.state.${revision.state}`)}</span>
                  <span className="z-badge z-badge-variant-secondary">{revision.conflict ? text("flows.sync.conflict", { peer: revision.peer ?? "" }) : revision.peer ?? text(`flows.origin.${revision.origin}`)}</span>
                </div>
                <span className="muted">{diffLine(revision.basedOn === null ? undefined : definitions.get(revision.basedOn), definitions.get(revision.revision))}</span>
              </li>)}
            </ol>
          </section>
          {readOnly ? null : <div className="flows-description"><FlowSettings draft={editor.draft} dispatch={dispatch} local={project?.local === true} /></div>}
        </div>
        {runForm === null ? null : <form className="flows-run-form" onSubmit={(event) => { event.preventDefault(); void startRun(runForm); }}>
          <strong>{text("flows.run.inputsTitle")}</strong>
          {ownerInputs.map((input) => <label key={input.id} className="flows-field"><span className="muted">{input.ask}</span>
            <textarea className="ui-textarea" data-size="md" rows={2} name={`run-${input.id}`} value={runForm[input.id] ?? ""} onChange={(event) => setRunForm({ ...runForm, [input.id]: event.target.value })} />
          </label>)}
          <div className="card-actions">
            <button type="button" className="ui-button ui-button-variant-outline ui-button-size-sm" onClick={() => setRunForm(null)}>{text("flows.run.cancel")}</button>
            <button type="submit" className="ui-button ui-button-variant-default ui-button-size-sm" disabled={busy || ownerInputs.some((input) => (runForm[input.id] ?? "").trim() === "")}>{text("flows.run.submit")}</button>
          </div>
        </form>}
        {problems.length === 0 || completion === "pending" ? null : <ul className="flows-problems flows-problems--all">
          {problems.map((problem, index) => <li key={index}>
            <button type="button" className="link" onClick={() => { if (problem.node !== undefined && editor.draft.graph.nodes.some((node) => node.id === problem.node)) dispatch({ type: "select", selected: { node: problem.node } }); }}>
              <strong>{text(`flows.rule.${problem.rule}`)}</strong> {problem.message}
            </button>
          </li>)}
        </ul>}

      </>}
    </section>
  </div>;
}
