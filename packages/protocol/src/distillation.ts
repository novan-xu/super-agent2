import { z } from "zod";
import { type FlowDefinition, FlowId, FlowNodeKind, FlowPatch, FlowProjectPath } from "./flows.js";
import { LocalVerifyName } from "./local-project-files.js";
import { LocalRunFailure } from "./local-project-runs.js";

export const distilFlowTitle = "整理";
export const distilRepeatThreshold = 2;
export const distilStatusLimit = 4000;
export const distilArchiveDays = 30;
export const distilDeleteDays = 90;
export const archiveIndexFile = "archive/archived.json";
export const distilArchiveFolder = "runs/_archive";
export const workstreamArchiveFolder = "archive/runs";
export const distilHistoryLimit = 20_000;
export const distilCommands = { collect: "superagent2:distil-collect", verify: "superagent2:distil-verify", archive: "superagent2:archive-runs" } as const;
export const deletionFileLimit = 2000;

export function neverDeleted(path: string): string | undefined {
  const lower = path.toLowerCase();
  const name = lower.split("/").at(-1) ?? lower;
  if (name === "run.json") return "a run record";
  if (name === "summary.md") return "an archive summary";
  if (name === "archived.json") return "the archive index";
  if (name === "decisions.md" || lower.includes("/decisions/")) return "a decision record";
  if (/(^|\/)docs\/log\.md$/.test(lower)) return "the work log";
  if (/(^|\/)archive\//.test(lower) && name.endsWith(".md")) return "a Markdown log in an archive";
  return undefined;
}

export const DistilHistoryFlow = z.object({
  id: FlowId,
  title: z.string(),
  confirmedRevision: z.number().int().positive().nullable(),
  latestRevision: z.number().int().positive(),
  nodes: z.array(z.object({ id: z.string(), kind: FlowNodeKind, title: z.string() })),
});
export type DistilHistoryFlow = z.infer<typeof DistilHistoryFlow>;

export const DistilHistoryApproval = z.object({
  flow: FlowId,
  run: z.string(),
  node: z.string(),
  title: z.string(),
  decision: z.enum(["approved", "rejected"]),
  comment: z.string(),
});
export type DistilHistoryApproval = z.infer<typeof DistilHistoryApproval>;

export const DistilHistoryFailure = z.object({ flow: FlowId, run: z.string(), failure: LocalRunFailure });
export type DistilHistoryFailure = z.infer<typeof DistilHistoryFailure>;

export const DistilHistory = z.object({
  project: z.string(),
  since: z.number().int().nullable(),
  flows: z.array(DistilHistoryFlow),
  approvals: z.array(DistilHistoryApproval),
  failures: z.array(DistilHistoryFailure),
});
export type DistilHistory = z.infer<typeof DistilHistory>;

export function boundHistory(history: DistilHistory, limit: number = distilHistoryLimit): DistilHistory {
  let bounded = history;
  while (JSON.stringify(bounded).length > limit) {
    const { approvals, failures, flows } = bounded;
    if (approvals.length === 0 && failures.length === 0 && flows.length === 0) break;
    bounded = approvals.length >= failures.length && approvals.length > 0
      ? { ...bounded, approvals: approvals.slice(1) }
      : failures.length > 0 ? { ...bounded, failures: failures.slice(1) } : { ...bounded, flows: flows.slice(0, -1) };
  }
  return bounded;
}

export const DistilRunSummary = z.object({
  run: z.string(),
  title: z.string(),
  outcome: z.enum(["done", "failed"]),
  endedAt: z.string(),
  failures: z.array(LocalRunFailure),
});
export type DistilRunSummary = z.infer<typeof DistilRunSummary>;

export const DistilFailureClass = z.object({
  key: z.string(),
  check: z.string(),
  runs: z.array(z.object({ run: z.string(), line: z.string() })),
});
export type DistilFailureClass = z.infer<typeof DistilFailureClass>;

export const DeletionFile = z.strictObject({ path: FlowProjectPath, size: z.number().int().nonnegative(), reason: z.string().min(1).max(200) });
export type DeletionFile = z.infer<typeof DeletionFile>;
export const DeletionGroup = z.strictObject({ folder: z.string().min(1).max(400), files: z.number().int().nonnegative(), bytes: z.number().int().nonnegative() });
export type DeletionGroup = z.infer<typeof DeletionGroup>;

export function deletionGroups(files: readonly DeletionFile[]): DeletionGroup[] {
  const groups = new Map<string, DeletionGroup>();
  for (const file of files) {
    const parts = file.path.split("/");
    const at = parts.indexOf("_sources");
    const archive = parts.indexOf("archive");
    const depth = at >= 0 ? at + 3 : archive >= 0 ? Math.min(parts.length - 1, archive + 3) : parts.length - 1;
    const folder = parts.slice(0, Math.max(1, depth)).join("/");
    const found = groups.get(folder) ?? { folder, files: 0, bytes: 0 };
    groups.set(folder, { folder, files: found.files + 1, bytes: found.bytes + file.size });
  }
  return [...groups.values()].sort((a, b) => a.folder.localeCompare(b.folder));
}

export const DistilEvidence = z.object({
  workstream: z.string().nullable().default(null),
  since: z.number().int().nullable(),
  runs: z.array(DistilRunSummary),
  repeated: z.array(DistilFailureClass),
  documents: z.object({ status: z.number().int().nonnegative(), decisions: z.number().int().nonnegative(), method: z.number().int().nonnegative() }),
  statusLimit: z.number().int().positive(),
  verifyNames: z.array(z.string()),
});
export type DistilEvidence = z.infer<typeof DistilEvidence>;

export interface DistilFailureSource {
  readonly run: string;
  readonly failures: readonly LocalRunFailure[];
}

export function repeatedFailures(sources: readonly DistilFailureSource[], threshold: number = distilRepeatThreshold): DistilFailureClass[] {
  const classes = new Map<string, DistilFailureClass>();
  for (const source of sources) {
    for (const failure of source.failures) {
      const found = classes.get(failure.key) ?? { key: failure.key, check: failure.check, runs: [] };
      if (!found.runs.some((item) => item.run === source.run)) found.runs.push({ run: source.run, line: failure.line });
      classes.set(failure.key, found);
    }
  }
  return [...classes.values()].filter((item) => item.runs.length >= threshold).sort((a, b) => b.runs.length - a.runs.length || a.key.localeCompare(b.key));
}

const Title = z.string().trim().min(1).max(160);
const OneLine = z.string().trim().min(1).max(400).refine((value) => !/[\r\n]/.test(value), { message: "must be one line" });
const ToolPath = FlowProjectPath.refine((path) => /^tools\/[^/\\]/.test(path), { message: "must be a file inside tools/" });

export const DistilEvidenceRef = z.strictObject({
  runs: z.array(z.string().trim().min(1).max(120)).min(1).max(20),
  excerpts: z.array(z.string().trim().min(1).max(500)).max(10).default([]),
});
export type DistilEvidenceRef = z.infer<typeof DistilEvidenceRef>;

export const distilProposalKinds = ["status", "decision", "check", "script", "flow-edit"] as const;
export const DistilProposalKind = z.enum(distilProposalKinds);
export type DistilProposalKind = z.infer<typeof DistilProposalKind>;

export const DistilProposal = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("status"), title: Title, content: z.string().trim().min(1).max(distilStatusLimit), evidence: DistilEvidenceRef }),
  z.strictObject({ kind: z.literal("decision"), title: Title, record: z.string().trim().min(1).max(4000).refine((value) => value.startsWith("## "), { message: "must be one record headed ## <yyyy-mm-dd> — <title>" }), evidence: DistilEvidenceRef }),
  z.strictObject({
    kind: z.literal("check"), title: Title, failure: z.string().min(1).max(320), name: LocalVerifyName, command: OneLine,
    script: z.strictObject({ path: ToolPath, content: z.string().min(1).max(20_000) }), rule: OneLine, evidence: DistilEvidenceRef,
  }),
  z.strictObject({ kind: z.literal("script"), title: Title, path: ToolPath, content: z.string().min(1).max(20_000), description: OneLine, evidence: DistilEvidenceRef }),
  z.strictObject({ kind: z.literal("flow-edit"), title: Title, flow: FlowId, patch: FlowPatch, evidence: DistilEvidenceRef }),
  z.strictObject({
    kind: z.literal("deletion"), title: Title, olderThanDays: z.number().int().positive(),
    groups: z.array(DeletionGroup).max(deletionFileLimit), files: z.array(DeletionFile).min(1).max(deletionFileLimit),
  }),
]);
export type DistilProposal = z.infer<typeof DistilProposal>;

export const DistilProposals = z.strictObject({ proposals: z.array(DistilProposal).max(20) });
export type DistilProposals = z.infer<typeof DistilProposals>;

export function distilProblems(proposals: readonly DistilProposal[], evidence: DistilEvidence, history: DistilHistory | undefined): string[] {
  const problems: string[] = [];
  const statuses = proposals.filter((proposal) => proposal.kind === "status");
  if (statuses.length !== 1) problems.push(`Propose exactly one updated docs/status.md, not ${statuses.length}.`);
  const known = new Set([...evidence.runs.map((run) => run.run), ...(history?.approvals ?? []).map((item) => item.run), ...(history?.failures ?? []).map((item) => item.run)]);
  const repeated = new Map(evidence.repeated.map((item) => [item.key, item]));
  const covered = new Set<string>();
  const names = new Set<string>();
  const paths = new Set<string>();
  proposals.forEach((proposal, index) => {
    const label = `Proposal ${index + 1} (${proposal.kind})`;
    if (proposal.kind === "deletion") {
      problems.push(`${label} is a deletion, which only the archive step proposes.`);
      return;
    }
    for (const run of proposal.evidence.runs) if (!known.has(run)) problems.push(`${label} cites ${run}, which is not a run in the evidence.`);
    if (proposal.kind === "check") {
      const found = repeated.get(proposal.failure);
      if (found === undefined) {
        problems.push(`${label} proposes a check for ${JSON.stringify(proposal.failure)}, which did not fail in ${distilRepeatThreshold} or more runs; a new check needs the same failure twice.`);
      } else {
        covered.add(proposal.failure);
        const cited = found.runs.filter((run) => proposal.evidence.runs.includes(run.run)).length;
        if (cited < distilRepeatThreshold) problems.push(`${label} must cite at least ${distilRepeatThreshold} of the runs where ${JSON.stringify(proposal.failure)} failed.`);
      }
      if (names.has(proposal.name) || evidence.verifyNames.includes(proposal.name)) problems.push(`${label} names the verification script ${proposal.name}, which exists already.`);
      names.add(proposal.name);
    }
    const path = proposal.kind === "check" ? proposal.script.path : proposal.kind === "script" ? proposal.path : undefined;
    if (path !== undefined) {
      if (paths.has(path)) problems.push(`${label} writes ${path}, which another proposal writes too.`);
      paths.add(path);
    }
    if (proposal.kind === "flow-edit" && history !== undefined && !history.flows.some((flow) => flow.id === proposal.flow)) {
      problems.push(`${label} edits the flow ${proposal.flow}, which is not a flow of this project.`);
    }
  });
  for (const item of evidence.repeated) {
    if (!covered.has(item.key)) problems.push(`The failure ${JSON.stringify(item.key)} happened in ${item.runs.length} runs (${item.runs.map((run) => run.run).join(", ")}); propose a check for it.`);
  }
  return problems;
}

export const ProjectEdit = z.discriminatedUnion("mode", [
  z.strictObject({ mode: z.literal("replace"), path: FlowProjectPath, text: z.string().max(20_000) }),
  z.strictObject({ mode: z.literal("append"), path: FlowProjectPath, text: z.string().min(1).max(20_000) }),
  z.strictObject({ mode: z.literal("verify"), name: LocalVerifyName, command: OneLine }),
  z.strictObject({ mode: z.literal("delete"), path: FlowProjectPath }),
]);
export type ProjectEdit = z.infer<typeof ProjectEdit>;

const ensureLine = (text: string) => text.endsWith("\n") ? text : `${text}\n`;

export function projectEditsOf(proposal: DistilProposal, workstream: string | null = null): ProjectEdit[] | undefined {
  const at = (path: string) => workstream === null ? path : `${workstream}/${path}`;
  switch (proposal.kind) {
    case "status":
      return [{ mode: "replace", path: at("docs/status.md"), text: ensureLine(proposal.content.trim()) }];
    case "decision":
      return [{ mode: "append", path: at("docs/decisions.md"), text: `\n${ensureLine(proposal.record.trim())}` }];
    case "check":
      return [
        { mode: "replace", path: at(proposal.script.path), text: ensureLine(proposal.script.content) },
        { mode: "append", path: at("docs/method.md"), text: `- ${proposal.rule}\n` },
        { mode: "verify", name: proposal.name, command: proposal.command },
      ];
    case "script":
      return [{ mode: "replace", path: at(proposal.path), text: ensureLine(proposal.content) }];
    case "flow-edit":
      return undefined;
    case "deletion":
      return proposal.files.map((file) => ({ mode: "delete" as const, path: file.path }));
  }
}

export function editLabel(edit: ProjectEdit): string {
  if (edit.mode === "verify") return `.superagent2/check.json: add the verification script ${edit.name} running \`${edit.command}\``;
  if (edit.mode === "delete") return `${edit.path}: deleted`;
  return `${edit.path}: ${edit.mode === "replace" ? "replaced" : "appended to"}`;
}

const draftPrompt = [
  "Distil the project's recent work into proposals the owner approves one by one.",
  "Read the evidence (runs since the last consolidation, their check failures and the repeated failure classes) and the history (the project's flows, approvals and rejections with comments, and failures of flow checks).",
  "The evidence's workstream is the folder of the workstream this consolidation covers: docs, tools and runs below are that workstream's, and every path in a proposal is relative to that folder.",
  "Commands of verification scripts run from the project root, so a command names its script with the workstream folder in front, in quotes when the folder has a space.",
  "Read docs/status.md, docs/decisions.md, docs/method.md and the runs the evidence names.",
  "Write the proposals JSON with these proposals, each citing its evidence as run names or run references with short excerpts:",
  "- exactly one `status` proposal: the whole new docs/status.md, short, within the evidence's statusLimit characters, one sentence per line, saying where the work stands and where to resume;",
  "- `decision` proposals for standing decisions the runs show, each one record in the docs/decisions.md format;",
  "- one `check` proposal for every failure class in `repeated`, with `failure` set to its key: a deterministic Node script in tools/ without comments, the command that runs it, a verification name and one rule sentence for the closed list in docs/method.md; propose no check for a failure that happened only once;",
  "- `script` proposals for procedures that were done the same way in several runs, as scripts in tools/ without comments;",
  "- `flow-edit` proposals, as a patch of one of the history's flows, for steps the owner keeps adding by hand.",
  "Propose nothing without evidence, and leave the project files unchanged: the owner's acceptance applies each proposal.",
].join("\n");

export function distilFlowDefinition(workstream?: string): FlowDefinition {
  const json = (name: string) => ({ name, kind: "json" as const });
  return {
    title: distilFlowTitle,
    description: "Distils the workstream's runs since the last consolidation into proposals for the status, decisions, checks, scripts and flows, archives old runs, and proposes deleting old archived files and unused source copies.",
    ...(workstream === undefined ? {} : { workstream }),
    graph: {
      nodes: [
        { id: "start", kind: "trigger", title: "Start", trigger: { type: "manual" }, position: { x: 24, y: 24 } },
        { id: "history", kind: "input", title: "Flow history", source: { type: "flow-history" }, outputs: [json("history")], position: { x: 24, y: 184 } },
        { id: "collect", kind: "script", title: "Collect runs", command: distilCommands.collect, inputs: [json("history")], outputs: [json("evidence")], position: { x: 264, y: 184 } },
        { id: "draft", kind: "agent", title: "Draft proposals", prompt: draftPrompt, inputs: [json("evidence"), json("history")], outputs: [json("proposals")], position: { x: 504, y: 104 } },
        { id: "verify", kind: "check", title: "Check proposals", command: distilCommands.verify, pass: { exitCode: 0 }, inputs: [json("proposals"), json("evidence"), json("history")], outputs: [json("proposals")], position: { x: 744, y: 104 } },
        { id: "archive", kind: "script", title: "Archive old runs", command: distilCommands.archive, parameters: { days: String(distilArchiveDays), deleteDays: String(distilDeleteDays) }, inputs: [json("proposals")], outputs: [json("proposals"), json("archived")], position: { x: 984, y: 24 } },
        { id: "cards", kind: "output", title: "Proposal cards", destination: { type: "proposals" }, inputs: [json("proposals")], position: { x: 1224, y: 104 } },
      ],
      edges: [
        { from: { node: "history", port: "history" }, to: { node: "collect", port: "history" } },
        { from: { node: "collect", port: "evidence" }, to: { node: "draft", port: "evidence" } },
        { from: { node: "history", port: "history" }, to: { node: "draft", port: "history" } },
        { from: { node: "draft", port: "proposals" }, to: { node: "verify", port: "proposals" } },
        { from: { node: "collect", port: "evidence" }, to: { node: "verify", port: "evidence" } },
        { from: { node: "history", port: "history" }, to: { node: "verify", port: "history" } },
        { from: { node: "verify", port: "proposals" }, to: { node: "archive", port: "proposals" } },
        { from: { node: "archive", port: "proposals" }, to: { node: "cards", port: "proposals" } },
      ],
    },
  };
}

export const flowProposalStates = ["pending", "accepted", "declined"] as const;
export const FlowProposalState = z.enum(flowProposalStates);
export type FlowProposalState = z.infer<typeof FlowProposalState>;

export const FlowProposalCard = z.object({
  ticket: z.number().int().positive(),
  reference: z.string(),
  index: z.number().int().nonnegative(),
  proposal: DistilProposal,
  edits: z.array(ProjectEdit),
  state: FlowProposalState,
  decidedAt: z.number().int().nullable(),
  result: z.object({ ticket: z.number().int().positive().nullable(), reference: z.string().nullable(), flow: FlowId.nullable(), revision: z.number().int().positive().nullable() }).nullable(),
});
export type FlowProposalCard = z.infer<typeof FlowProposalCard>;

export const FlowProposalList = z.object({ proposals: z.array(FlowProposalCard) });
export type FlowProposalList = z.infer<typeof FlowProposalList>;

export const FlowProposalDecision = z.strictObject({ accept: z.boolean() });
export type FlowProposalDecision = z.infer<typeof FlowProposalDecision>;

export const FlowProposalsEvent = z.object({ kind: z.literal("flow.proposals"), proposals: z.array(DistilProposal).max(20), workstream: z.string().min(1).max(120).nullable().optional() });
export type FlowProposalsEvent = z.infer<typeof FlowProposalsEvent>;
