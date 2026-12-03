import { text } from "@super-agent2/catalog";
import {
  checkFlowDefinition,
  scheduleOfDefinition,
  triggerOfRecurrence,
  distilFlowDefinition,
  type FlowDefinition,
  type FlowDetail,
  flowDiff,
  flowEdgeKey,
  flowInputs,
  flowPaletteKinds,
  flowOrder,
  flowOutputs,
  type FlowRevisionSummary,
  type FlowRun,
  type FlowApprovalDecision,
  type FlowProposalCard,
  type ModuleLibraryState,
  moduleNode,
  type ModulePromotion,
  type FlowsUpdate,
  type FlowSummary,
  type FlowTriggerInfo,
  type LocalProject,
  type MachineStatus,
} from "@super-agent2/protocol";
import { type KeyboardEvent, type ReactNode, useCallback, useEffect, useId, useMemo, useReducer, useRef, useState } from "react";
import { type Answer, type FlowApi, flowApi } from "../hub/api.js";
import { editFlow, editorOf, newNode } from "../live/flow-editor.js";
import { Icon } from "../parts/icons.js";
import { FlowCanvas, flowNodeIcons } from "./FlowCanvas.js";
import { FlowInspector } from "./FlowInspector.js";
import { FlowProposals } from "./FlowProposals.js";
import { FlowRuns, waitingApproval } from "./FlowRuns.js";
import { MachineReach } from "./NewProjectDialogs.js";
import type { ProjectItem } from "./ProjectTabs.js";
import { ProjectSelect, sameRepository } from "./ProjectSelect.js";
import { PaneLink } from "../parts/Workspace.js";

export interface FlowsViewProps {
  readonly projects: readonly ProjectItem[];
  readonly selected: string | null | undefined;
  readonly localProjects: readonly LocalProject[];
  readonly machines: readonly MachineStatus[];
  readonly flow?: string | undefined;
  readonly selectFlow?: (flow: string | null) => void;
  readonly selectProject?: (project: string | null | undefined) => void;
  readonly topicChanged?: (topic: string | null) => void;
  readonly conversation?: ReactNode;
  readonly update?: FlowsUpdate | undefined;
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

function stateChip(state: FlowRevisionSummary["state"]): string {
  return state === "pending" ? "z-badge z-badge-variant-warning-light" : state === "confirmed" ? "z-badge z-badge-variant-primary-light" : "z-badge z-badge-variant-secondary";
}

export function FlowSteps({ definition }: { readonly definition: FlowDefinition }) {
  const byId = new Map(definition.graph.nodes.map((node) => [node.id, node]));
  const { order, cyclic } = flowOrder(definition.graph);
  return <ol className="flows-steps" aria-label={text("flows.steps")}>
    {[...order, ...cyclic].map((id) => {
      const node = byId.get(id)!;
      const inputs = flowInputs(node);
      const outputs = flowOutputs(node);
      return <li key={id} className={`flows-step flows-step--${node.kind}`}>
        <div className="flows-step-head"><span className="z-badge z-badge-variant-secondary">{text(`flows.node.${node.kind}`)}</span><strong className="ui-text-truncate">{node.title}</strong></div>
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

function TriggerChips({ triggers }: { readonly triggers: readonly FlowTriggerInfo[] }) {
  return <>{triggers.map((item) => {
    const scheduled = item.trigger.type === "cron" || item.trigger.type === "once";
    const detail = item.state === "active" ? item.nextAt === null ? null : text("flows.trigger.next", { time: when(item.nextAt) })
      : text(`flows.trigger.state.${item.state}`);
    return <span key={item.node} className="flows-trigger" data-state={item.state}>
      <Icon name={scheduled ? "calendar" : "flow"} size={14} />
      <span className="flows-trigger-copy">
        <span>{triggerLabel(item.trigger)}</span>
        {detail === null ? null : <span className="flows-trigger-detail">{detail}</span>}
      </span>
    </span>;
  })}</>;
}

export function FlowsView({ projects, selected, localProjects, machines, flow, selectFlow, selectProject, topicChanged, conversation, update, api = flowApi, triggersOnly: initialFilter = false }: FlowsViewProps) {
  const project = typeof selected === "string" ? projects.find((row) => sameRepository(row.id, selected)) ?? { id: selected, label: selected.split("/").at(-1) ?? selected, pinned: false } : undefined;
  const daily = selected === null;
  const local = project?.local === true ? localProjects.find((row) => row.id === project.id) : undefined;
  const [flows, setFlows] = useState<readonly FlowSummary[]>([]);
  const [allFlows, setAllFlows] = useState<readonly FlowSummary[]>([]);
  const [loadedDetail, setDetail] = useState<FlowDetail | null>(null);
  const detail = loadedDetail?.id === flow ? loadedDetail : null;
  const activeFlow = useRef(flow);
  activeFlow.current = flow;
  const [definitions, setDefinitions] = useState<ReadonlyMap<number, FlowDefinition>>(new Map());
  const [editor, dispatch] = useReducer(editFlow, emptyDefinition, editorOf);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const listId = useId();
  const sideId = useId();
  const [listOpen, setListOpen] = useState(false);
  const [side, setSide] = useState<"inspector" | "conversation" | null>(null);
  const [runs, setRuns] = useState<readonly FlowRun[]>([]);
  const [proposals, setProposals] = useState<readonly FlowProposalCard[]>([]);
  const [library, setLibrary] = useState<ModuleLibraryState | null>(null);
  const [promotions, setPromotions] = useState<readonly ModulePromotion[]>([]);
  const [libraryName, setLibraryName] = useState("");
  const [selectedRun, setSelectedRun] = useState<number | null>(null);
  const [runForm, setRunForm] = useState<Record<string, string> | null>(null);
  const loadedFlow = useRef<string | null>(null);
  const loadRequest = useRef(0);
  const layoutWrites = useRef(Promise.resolve());
  const [base, setBase] = useState<number | null>(null);
  const importer = useRef<HTMLInputElement>(null);
  const [triggersOnly, setTriggersOnly] = useState(initialFilter);
  const [deleting, setDeleting] = useState(false);
  useEffect(() => setTriggersOnly(initialFilter), [initialFilter]);
  const projectUpdate = update !== undefined && (daily ? update.project === null : project === undefined || (update.project ?? "").toLowerCase() === project.id.toLowerCase()) ? update : undefined;
  const flowUpdate = update !== undefined && update.flow === flow ? update : undefined;

  useEffect(() => {
    let live = true;
    void (project === undefined ? api.all() : api.flows(project.id)).then((answer) => { if (live && answer.ok) setFlows(daily ? answer.value.flows.filter((item) => item.project === null) : answer.value.flows); });
    return () => { live = false; };
  }, [api, daily, project?.id, projectUpdate]);

  useEffect(() => {
    let live = true;
    void api.all().then((answer) => { if (live && answer.ok) setAllFlows(answer.value.flows); });
    return () => { live = false; };
  }, [api, update]);

  const load = useCallback(async (id: string, force: boolean) => {
    if (activeFlow.current !== id) return;
    const request = ++loadRequest.current;
    const answer = await api.flow(id);
    if (activeFlow.current !== id || request !== loadRequest.current) return;
    if (!answer.ok) { setDetail(null); return; }
    const found = answer.value.flow;
    if ((project !== undefined || daily) && !sameRepository(found.project, project?.id ?? null)) selectProject?.(found.project);
    const revisions = await Promise.all(found.revisions.map((revision) => api.revision(id, revision.revision)));
    if (activeFlow.current !== id || request !== loadRequest.current) return;
    const map = new Map<number, FlowDefinition>();
    for (const revision of revisions) if (revision.ok) map.set(revision.value.revision.revision, revision.value.revision.definition);
    setDetail(found);
    setDefinitions(map);
    const latest = map.get(found.latestRevision);
    if (latest !== undefined && (force || loadedFlow.current !== id)) {
      dispatch({ type: "load", definition: latest });
      loadedFlow.current = id;
      setBase(found.latestRevision);
    }
  }, [api, daily, project?.id, selectProject]);

  useEffect(() => {
    if (flow === undefined) { loadRequest.current++; setDetail(null); loadedFlow.current = null; setBase(null); dispatch({ type: "load", definition: emptyDefinition }); return; }
    void load(flow, false);
  }, [flow, load]);

  useEffect(() => {
    if (flowUpdate === undefined || flow === undefined) return;
    void load(flow, !editor.dirty);
  }, [flowUpdate]);

  useEffect(() => { topicChanged?.(detail?.topic ?? null); }, [detail?.topic, topicChanged]);

  const loadRuns = useCallback(async (id: string, choose?: number) => {
    const answer = await api.runs(id);
    if (!answer.ok || activeFlow.current !== id) return;
    setRuns(answer.value.runs);
    setSelectedRun((current) => choose ?? (current !== null && answer.value.runs.some((item) => item.ticket === current) ? current : answer.value.runs[0]?.ticket ?? null));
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
  }, [api]);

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

  const problems = useMemo(() => checkFlowDefinition(editor.draft, { runnable: true }).problems, [editor.draft]);
  const latest = detail?.revisions.at(-1);
  const pending = latest?.state === "pending" ? latest : undefined;
  const confirmedDefinition = detail?.confirmedRevision === null || detail === null ? undefined : definitions.get(detail.confirmedRevision);
  const newer = detail !== null && base !== null && detail.latestRevision !== base;
  const diff = pending !== undefined && !editor.dirty && !newer ? flowDiff(confirmedDefinition?.graph, editor.draft.graph) : null;

  const run = async (work: () => Promise<Answer<unknown>>, after?: () => void) => {
    setBusy(true);
    setMessage(null);
    const answer = await work();
    setBusy(false);
    if (!answer.ok) { setMessage(failure(answer)); return; }
    after?.();
  };

  const create = (template?: FlowDefinition) => run(async () => {
    const definition = template ?? { title: text("flows.newTitle"), graph: { nodes: [newNode("trigger", "trigger-1", { x: 24, y: 24 }, text("flows.node.trigger"))], edges: [] } };
    const answer = await api.create(project?.id ?? null, definition);
    if (answer.ok) {
      setFlows((current) => [...current, answer.value.flow]);
      selectFlow?.(answer.value.flow.id);
    }
    return answer;
  });
  const save = () => detail === null ? undefined : run(async () => {
    const answer = await api.propose(detail.id, editor.draft, base ?? detail.latestRevision);
    if (answer.ok) await load(detail.id, true);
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
  const importFile = (file: File) => detail === null ? undefined : run(async () => {
    let value: unknown;
    try {
      value = JSON.parse(await file.text());
    } catch {
      return { ok: false, error: "bad_request", reason: text("flows.importFailed") };
    }
    const answer = await api.importFile(detail.id, value);
    if (answer.ok) await load(detail.id, true);
    return answer.ok || answer.error !== "invalid_flow" ? answer : { ok: false, error: answer.error, reason: text("flows.importFailed") };
  });

  const runnable = detail === null || detail.confirmedRevision === null ? undefined : definitions.get(detail.confirmedRevision);
  const ownerInputs = runnable?.graph.nodes.flatMap((node) => node.kind === "input" && node.source.type === "owner" ? [{ id: node.id, title: node.title, ask: node.source.ask }] : []) ?? [];
  const startRun = (inputs: Record<string, string>) => detail === null ? undefined : run(async () => {
    const answer = await api.startRun(detail.id, inputs);
    if (answer.ok) {
      setRunForm(null);
      await loadRuns(detail.id, answer.value.run?.ticket);
    }
    return answer;
  });
  const decideRun = (target: FlowRun, decision: FlowApprovalDecision) => detail === null || target.approval === null ? undefined : run(async () => {
    const answer = await api.decide(target.ticket, target.approval!.id, decision);
    if (answer.ok) await loadRuns(detail.id);
    return answer;
  });
  const resumeRun = (target: FlowRun) => detail === null ? undefined : run(async () => {
    const answer = await api.resume(target.ticket);
    if (answer.ok) await loadRuns(detail.id, answer.value.run?.ticket);
    return answer;
  });
  const currentRun = runs.find((item) => item.ticket === selectedRun);
  const shownRun = editor.dirty ? undefined : currentRun;
  const reviewedGraph = shownRun === undefined ? undefined : definitions.get(shownRun.revision)?.graph;
  const runDiff = useMemo(() => flowDiff(reviewedGraph, editor.draft.graph), [reviewedGraph, editor.draft.graph]);
  const newRunNodes = new Set([...runDiff.added, ...runDiff.changed]);
  const canvasRun = shownRun === undefined ? undefined : {
    ...shownRun,
    nodes: Object.fromEntries(Object.entries(shownRun.nodes).filter(([id]) => !newRunNodes.has(id))),
  };
  const unrunEdges = new Set(runDiff.addedEdges.map(flowEdgeKey));
  const attention = waitingApproval(currentRun) || proposals.some((item) => item.state === "pending");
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

  const listed = triggersOnly ? flows.filter((item) => item.triggers.length > 0) : flows;
  useEffect(() => {
    setDeleting(false);
    setListOpen(false);
    setSide(null);
  }, [flow]);
  const act = (action: "pause" | "resume" | "delete") => detail === null ? undefined : run(async () => {
    const answer = await api.act(detail.id, action);
    if (answer.ok) {
      setDeleting(false);
      if (action === "delete") {
        setFlows((current) => current.filter((item) => item.id !== detail.id));
        selectFlow?.(null);
      } else {
        await load(detail.id, false);
        setFlows((current) => current.map((item) => item.id === detail.id && answer.value.flow !== undefined ? answer.value.flow : item));
      }
    }
    return answer;
  });

  const keys = (event: KeyboardEvent) => {
    if ((event.target as HTMLElement).closest("input, textarea, select") !== null) return;
    const command = event.ctrlKey || event.metaKey;
    if (command && event.key.toLowerCase() === "z") { event.preventDefault(); dispatch({ type: event.shiftKey ? "redo" : "undo" }); }
    else if (command && event.key.toLowerCase() === "y") { event.preventDefault(); dispatch({ type: "redo" }); }
    else if (event.key === "Delete" || event.key === "Backspace") { event.preventDefault(); dispatch({ type: "delete" }); }
  };

  useEffect(() => { if (editor.selected !== null) setSide("inspector"); }, [editor.selected]);

  const tools = <div className="flow-hud flow-hud-tools">
      <div className="flows-palette" role="group" aria-label={text("flows.palette")}>
        {flowPaletteKinds.map((kind) => <button key={kind} type="button" className={`ui-button ui-button-variant-ghost ui-button-size-icon-sm ui-icon-button flows-add flows-add--${kind}`} title={text(`flows.node.${kind}`)} aria-label={text(`flows.node.${kind}`)} onClick={() => dispatch({ type: "add", kind, title: text(`flows.node.${kind}`) })}>
          <Icon name={flowNodeIcons[kind]} />
        </button>)}
      </div>
    <details className="flows-module-menu" onKeyDown={closeMenuOnEscape}>
      <summary className="ui-button ui-button-variant-ghost ui-button-size-icon-sm ui-icon-button" aria-label={text("flows.modules.title")} title={text("flows.modules.title")}><Icon name="repo" /></summary>
      <div className="flows-floating-menu flows-modules" role="group" aria-label={text("flows.modules.title")}>
        {library === null ? null : library.library === null ? <>
          <input className="ui-input flows-module-library" data-size="md" name="module-library" aria-label={text("flows.modules.library")} placeholder={library.suggested} value={libraryName} onChange={(event) => setLibraryName(event.target.value)} />
          <button type="button" className="ui-button ui-button-variant-outline ui-button-size-sm flows-module-enable" disabled={busy} onClick={() => void libraryAction(() => api.enableModules(libraryName.trim() === "" ? library.suggested : libraryName.trim()))}>{text("flows.modules.enable")}</button>
        </> : <>
          {library.modules.length === 0 ? <span className="muted">{text("flows.modules.none")}</span> : library.modules.map((item) => {
            const latest = item.versions[0]!;
            return <button key={item.id} type="button" className="ui-button ui-button-variant-outline ui-button-size-sm flows-add flows-add--module" title={latest.manifest.description}
              onClick={() => dispatch({ type: "insert", node: (id, position) => moduleNode({ library: item.library, id: item.id, version: latest.version, commit: latest.commit }, latest.manifest, id, position) })}>
              <Icon name="plus" />{text("flows.modules.add", { title: latest.manifest.title, version: latest.version })}
            </button>;
          })}
          <button type="button" className="ui-button ui-button-variant-outline ui-button-size-sm flows-module-refresh" disabled={busy} onClick={() => void libraryAction(() => api.refreshModules())}>{text("flows.modules.refresh")}</button>
          {library.problems.length === 0 ? null : <span className="z-badge z-badge-variant-destructive-light" title={library.problems.join("\n")}>{text("flows.modules.problems", { count: library.problems.length })}</span>}
        </>}
      </div>
    </details>
  </div>;
  const shown = detail === null ? undefined : editor.draft;
  return <div className={`flows${detail === null ? " flows--unselected" : ""}`} data-project={project?.id}
    data-list-open={detail === null || listOpen}>
    <header className="flows-head">
      <div className="flows-bar canvas-hud">
      {selectProject === undefined ? null : <ProjectSelect className="flows-project" projects={projects} selected={selected} select={selectProject} />}
      {detail === null ? (project === undefined ? null : local === undefined ? <span className="z-badge z-badge-variant-secondary badge-mono ui-text-truncate" title={project.id}>{project.id}</span>
        : <span className="z-badge z-badge-variant-secondary badge-mono ui-text-truncate" title={local.path}><Icon name="folder" />{local.path}</span>
      ) : <><h2 className="flows-phone-title ui-text-truncate">{editor.draft.title}</h2><div className="flows-toolbar" role="group" aria-label={text("flows.toolbar")}>
        <button type="button" className="ui-button ui-button-variant-ghost ui-button-size-icon-sm ui-icon-button flows-toggle-list" aria-label={text("flows.list")} title={text("flows.list")}
          aria-controls={listId} aria-expanded={listOpen} onClick={() => setListOpen(!listOpen)}><Icon name="panel" />
          {attention ? <span className="flows-attention" aria-hidden="true" /> : null}
        </button>
        <select className="ui-native-select flows-switcher" data-size="sm" aria-label={text("flows.switchFlow")} value={detail.id} onChange={(event) => selectFlow?.(event.target.value)}>
          {flows.some((item) => item.id === detail.id) ? null : <option value={detail.id}>{editor.draft.title}</option>}
          {flows.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}
        </select>
        <div className="flows-actions">
          <button type="button" className="ui-button ui-button-variant-default ui-button-size-sm flows-save" disabled={busy || !editor.dirty} onClick={() => void save()}>{text(busy ? "flows.saving" : "flows.save")}</button>
          {reviewable ? reviewButtons("flows-confirm", "flows-discard") : null}
          {detail.scheduled ? null : <button type="button" className="ui-button ui-button-variant-default ui-button-size-sm flows-run-start" disabled={busy || runnable === undefined}
            title={runnable === undefined ? text("flows.run.needsConfirm") : undefined}
            onClick={() => { if (ownerInputs.length === 0) void startRun({}); else setRunForm(Object.fromEntries(ownerInputs.map((input) => [input.id, ""]))); }}>{text("flows.run.start")}</button>}
        </div>
        <details className="flows-more" onKeyDown={closeMenuOnEscape}>
          <summary className="ui-button ui-button-variant-ghost ui-button-size-icon-sm ui-icon-button" aria-label={text("flows.moreActions")} title={text("flows.moreActions")}><Icon name="more" /></summary>
          <div className="flows-floating-menu">
            <button type="button" className="ui-button ui-button-variant-outline ui-button-size-sm" disabled={editor.past.length === 0} onClick={() => dispatch({ type: "undo" })}>{text("flows.undo")}</button>
            <button type="button" className="ui-button ui-button-variant-outline ui-button-size-sm" disabled={editor.future.length === 0} onClick={() => dispatch({ type: "redo" })}>{text("flows.redo")}</button>
            {detail.triggers.some((item) => item.state === "active") ? <button type="button" className="ui-button ui-button-variant-outline ui-button-size-sm flows-pause" disabled={busy} onClick={() => void act("pause")}>{text("flows.triggers.pause")}</button> : null}
            {detail.triggers.some((item) => item.state === "paused") ? <button type="button" className="ui-button ui-button-variant-outline ui-button-size-sm flows-resume-triggers" disabled={busy} onClick={() => void act("resume")}>{text("flows.triggers.resume")}</button> : null}
            <button type="button" className={deleting ? "ui-button ui-button-variant-destructive ui-button-size-sm flows-delete-flow" : "ui-button ui-button-variant-outline ui-button-size-sm flows-delete-flow"} disabled={busy}
              onClick={() => { if (deleting) void act("delete"); else setDeleting(true); }}>{text(deleting ? "flows.deleteConfirm" : "flows.delete")}</button>
            <a className="ui-button ui-button-variant-outline ui-button-size-sm" href={api.exportHref(detail.id, detail.latestRevision)} download>{text("flows.export")}</a>
            <button type="button" className="ui-button ui-button-variant-outline ui-button-size-sm" disabled={busy} onClick={() => importer.current?.click()}>{text("flows.import")}</button>
            <input ref={importer} type="file" accept="application/json,.json" hidden onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file !== undefined) void importFile(file);
            }} />
          </div>
        </details>
        <div className="flows-side" role="group" aria-label={text("flows.inspector")}>
          <button type="button" className="ui-button ui-button-variant-ghost ui-button-size-icon-sm ui-icon-button" aria-label={text("flows.inspector")} title={text("flows.inspector")} aria-controls={sideId}
            aria-pressed={side === "inspector"} onClick={() => setSide(side === "inspector" ? null : "inspector")}><Icon name="sliders" /></button>
          <button type="button" className="ui-button ui-button-variant-ghost ui-button-size-icon-sm ui-icon-button" aria-label={text("flows.conversation")} title={text("flows.conversation")} aria-controls={sideId}
            aria-pressed={side === "conversation"} onClick={() => setSide(side === "conversation" ? null : "conversation")}><Icon name="chat" /></button>
        </div>
      </div></>}
      <PaneLink className="flows-link" />
      </div>
    </header>
    <section className="flows-pane flows-list" id={listId} aria-label={text("flows.list")} data-triggers-only={triggersOnly}>
      <div className="section-head">
        <h2>{text("flows.listTitle")}</h2>
        <span className="count">{flows.length}</span>
        <button type="button" className="ui-button ui-button-variant-outline ui-button-size-sm flows-filter" aria-pressed={triggersOnly} onClick={() => setTriggersOnly(!triggersOnly)}>{text("flows.filter.triggers")}</button>
        <button type="button" className="ui-button ui-button-variant-outline ui-button-size-sm flows-new" aria-label={text("flows.new")} title={text("flows.new")} disabled={busy} onClick={() => void create()}><Icon name="plus" /></button>
        {project?.local === true ? <button type="button" className="ui-button ui-button-variant-outline ui-button-size-sm flows-new-distil" aria-label={text("flows.newDistil")} title={text("flows.newDistil")} disabled={busy} onClick={() => void create(distilFlowDefinition())}><Icon name="flow" /></button> : null}
      </div>
      {listed.length === 0 ? null : <ul className="flows-items">
        {listed.map((item) => <li key={item.id}>
          <button type="button" className="flows-item" aria-current={item.id === flow ? "true" : undefined} onClick={() => selectFlow?.(item.id)}>
            <strong className="ui-text-truncate">{item.title}</strong>
            <span className="flows-item-meta">
              {item.pending > 0 ? <span className="z-badge z-badge-variant-warning-light">{text("flows.state.pending")}</span> : null}
              {item.confirmedRevision === null ? null : <span className="z-badge z-badge-variant-primary-light">{text("flows.revisionLine", { revision: item.confirmedRevision })}</span>}
              {project === undefined && !daily ? <span className="z-badge z-badge-variant-secondary">{item.project === null ? text("flows.daily") : projects.find((row) => row.id.toLowerCase() === item.project!.toLowerCase())?.label ?? item.project}</span> : null}
              {item.scheduled ? <span className="z-badge z-badge-variant-secondary">{text("flows.scheduled")}</span> : null}
            </span>
            {item.triggers.length === 0 ? null : <span className="flows-trigger-list"><TriggerChips triggers={item.triggers} /></span>}
          </button>
        </li>)}
      </ul>}
      {detail === null ? null : <FlowRuns runs={runs} selected={selectedRun} select={setSelectedRun} busy={busy}
        decide={(target, decision) => void decideRun(target, decision)} resume={(target) => void resumeRun(target)} />}
      {distilling ? <FlowProposals proposals={proposals} busy={busy} decide={(card, accept) => void decideProposal(card, accept)} /> : null}
      {schedule === undefined ? null : <div className="flows-schedule-review">
        <strong>{text("flows.state.pending")}</strong>
        <span className="muted">{triggerLabel(triggerOfRecurrence(schedule.recurrence))}</span>
        <p>{schedule.instruction}</p>
        <div className="flows-actions">{reviewButtons("flows-schedule-confirm", "flows-schedule-discard")}</div>
        {message === null ? null : <span role="alert">{message}</span>}
      </div>}
      {shown === undefined ? null : <FlowSteps definition={shown} />}
      {detail === null ? null : <section className="flows-revisions" aria-label={text("flows.revisions")}>
        <h3>{text("flows.revisions")}</h3>
        <ol>
          {[...detail.revisions].reverse().map((revision) => <li key={revision.revision} className="flows-revision">
            <div className="flows-revision-head">
              <strong>{text("flows.revisionLine", { revision: revision.revision })}</strong>
              <span className={stateChip(revision.state)}>{text(`flows.state.${revision.state}`)}</span>
              <span className="z-badge z-badge-variant-secondary">{text(`flows.origin.${revision.origin}`)}</span>
            </div>
            <span className="muted">{diffLine(revision.basedOn === null ? undefined : definitions.get(revision.basedOn), definitions.get(revision.revision))}</span>
          </li>)}
        </ol>
      </section>}
      {local === undefined ? null : <MachineReach project={local} machines={machines} />}
      <p className="flows-readonly muted">{text("flows.readOnly")}</p>
    </section>
    <section className="flows-pane flows-canvas" aria-label={text("flows.canvas")} onKeyDown={keys} tabIndex={-1}>
      {detail === null ? <div className="flows-canvas-empty"><Icon name="flow" /><strong>{text(flows.length === 0 ? "flows.listEmpty" : "flows.canvasEmpty")}</strong>{flows.length === 0 ? <button type="button" className="ui-button ui-button-variant-default ui-button-size-default flows-empty-new" disabled={busy} onClick={() => void create()}>{text("flows.new")}</button> : null}{message === null ? null : <span role="alert">{message}</span>}</div> : <>
        <div className="flows-status" role="status">
          {pending !== undefined && !editor.dirty ? <span className="z-badge z-badge-variant-warning-light">{text("flows.pendingNotice", { revision: pending.revision, origin: text(`flows.origin.${pending.origin}`) })}</span>
            : detail.confirmedRevision === null ? <span className="z-badge z-badge-variant-secondary">{text("flows.notRunnable")}</span>
              : <span className="z-badge z-badge-variant-primary-light">{text("flows.runnable", { revision: detail.confirmedRevision })}</span>}
          {shownRun === undefined ? null : <span className="z-badge z-badge-variant-secondary">{text("flows.run.showing", { reference: shownRun.reference })}</span>}
          {editor.dirty ? <span className="z-badge z-badge-variant-warning-light">{text("flows.unsaved")}</span> : null}
          <span className={problems.length === 0 ? "z-badge z-badge-variant-primary-light" : "z-badge z-badge-variant-destructive-light"}>{problems.length === 0 ? text("flows.valid") : text("flows.problems", { count: problems.length })}</span>
          {message === null ? null : <span className="z-badge z-badge-variant-destructive-light flows-message">{message}</span>}
          {newer ? <button type="button" className="ui-button ui-button-variant-outline ui-button-size-sm flows-reload" onClick={() => { if (detail !== null) void load(detail.id, true); }}>{text("flows.newerRevision", { revision: detail.latestRevision })} · {text("flows.reload")}</button> : null}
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
        {problems.length === 0 ? null : <ul className="flows-problems flows-problems--all">
          {problems.map((problem, index) => <li key={index}>
            <button type="button" className="link" onClick={() => { if (problem.node !== undefined && editor.draft.graph.nodes.some((node) => node.id === problem.node)) dispatch({ type: "select", selected: { node: problem.node } }); }}>
              <strong>{text(`flows.rule.${problem.rule}`)}</strong> {problem.message}
            </button>
          </li>)}
        </ul>}
        <FlowCanvas key={detail.id} flows={allFlows} saveLayout={(node, position) => {
          const id = detail.id;
          layoutWrites.current = layoutWrites.current.then(async () => { const answer = await api.layout(id, node, position); if (!answer.ok) setMessage(failure(answer)); });
        }} graph={editor.draft.graph} selected={editor.selected} problems={problems} diff={diff} run={canvasRun} unrunEdges={unrunEdges} dispatch={dispatch} tools={tools} />
      </>}
    </section>
    {detail === null || side === null ? null : <section className="flows-pane flows-chat" id={sideId} aria-label={text(side === "inspector" ? "flows.inspector" : "flows.conversation")}>
      {side === "inspector"
        ? <FlowInspector draft={editor.draft} selected={editor.selected} problems={problems} dispatch={dispatch} modules={moduleTools} run={canvasRun}
          flows={allFlows.filter((item) => item.id !== detail.id).map((item) => ({ id: item.id, title: item.title }))} />
        : <div className="flows-topic">{conversation ?? <Empty icon="chat" title={text("flows.conversationEmpty")} hint={text("flows.conversationEmptyHint")} />}</div>}
    </section>}
  </div>;
}
