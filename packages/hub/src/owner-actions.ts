import {
  BrainChoice, brainModels, brainOffers, AdoptionDecision, AttachmentCreate, AttachmentId, ChainChoice, ChoiceChange, ConversationId, DecisionReview, EngineTableBody,
  FlowApprovalDecision, FlowConversationRequest, FlowCreate, FlowOrderChange, FlowPinChange, FlowPosition, FlowProposalDecision, FlowPropose, FlowRunStart,
  type LocalProject, LocalProjectChange, LocalProjectCreate, LocalSourcesChange, type LocalWorkstream, resolveWorkstream, resolveWorkstreams, WorkstreamCreate, MachineAddRequest, MachineEngine, MachineAllowance, MachineLoadSettings, MachineName, MemoryText,
  ModuleLibraryChange, ModulePromote, programAutoUpdatePath, ProgramAutoUpdateChange, ProgramUpdateRequest, ProjectName, ProviderOrderChange, PushCategoryChange, PushRemoval, PushSubscriptionRequest, QuestionAnswers,
  RepositoryAccountChange, RepositoryAliasChange, RepositoryContributorChange, RepositoryName, RepositoryPinChange, RepositoryProject, ScheduleId, SidebarOrder,
  StorageSettings, StreamMessage, StuckAnswerRequest, TickTickSyncChange, TodoCreate, TodoEdit, TodoId, TodoListCreate,
  TodoListEdit, TodoReminderChange, TodoReorder, RetryWaiting, TopicMerge, TopicMove, TopicRename, TopicScope,
  WorkerMessage, hiddenLevelsPath, HiddenLevelsChange, pushCategorySettingsPath, refusalReasonLength, streamPath, tickTickSyncPath, todoListsPath, todoReminderSettingsPath, todosPath,
} from "@super-agent2/protocol";
import { text } from "@super-agent2/catalog";
import { Readable } from "node:stream";
import { z } from "zod";
import type { OwnerProof } from "./access.js";
import type { StartOutcome } from "./chains.js";
import { FlowRefused } from "./flows.js";
import { InboxName } from "./inbox.js";
import { AdoptionRefused } from "./local-project-adoptions.js";
import { changeOnMachine, type LocalProjectOutcome, type ProjectChangeOutcome, type ScaffoldOutcome, scaffoldOnMachine } from "./local-projects.js";
import { ModuleRefused } from "./module-library.js";
import { programUpdatesReport } from "./reports.js";
import type { HubServerOptions } from "./server.js";
import { TicketWriteRefused, type TicketTurn } from "./ticket-versions.js";
import { TicketError } from "./tickets.js";
import { TodoRefused } from "./todos.js";
import { publishAttachmentTransfer, publishTransfer, removeTransfer, TransferPost, transferFileBytes, transferFileCount, transferStore, transferUploadAllowed } from "./transfer.js";

const groups = {
  ticket_action: "Change ticket choices, reassign or stop a ticket, relay a worker message or answer, or review a recorded decision. Use the numeric ticket ID from read_ticket.",
  repository_settings: "Link, create, pin, rename, order, refresh, select the GitHub account for, or switch contributor mode of a repository. Contributor mode marks a repository owned by someone else, where the owner works under that project's rules; it cannot change while a ticket of the repository is working or verifying.",
  flow_action: "Create or edit a flow, set its layout or pin order, confirm or discard a pending revision, pause or resume triggers, delete a flow, or start, resume or decide a flow run.",
  module_library: "Configure or refresh the flow module library or promote a node into it.",
  hub_settings: "Change hub preferences, the default brain model, model order or machine settings, manage local projects, refresh allowance readings, or update worker CLIs and desktop apps. update_programs updates one machine or all, waits up to 45 s and reports each program; busy machines update after their work ends, and quit lists open desktop apps to quit, update and reopen only when the owner asks for that. read_hub_state settings shows the latest update states. auto_update changes the automatic updates of every machine: cli and apps switch them on or off, openApps is idle (quit, update and reopen an open desktop app after idleMinutes without input) or wait (until the app is closed); give only the values to change, and read programAutoUpdate in read_hub_state settings. machine_storage replaces all storage settings on one machine. Preserve unrelated settings and edit repositoryLocations to set or remove an absolute checkout path for a GitHub repository. brain_default sets one provider's default brain model and effort from those under brain.providers in read_hub_state settings; it applies from the next turn, the turn making the change keeps its current model, and topics with a chosen model keep theirs. brain_order decides which provider the default brain uses.",
  todo_action: "Create, edit, remove, reorder or hand off a to-do, or create, edit or reorder a to-do list.",
  topic_action: "Create, rename, archive, merge or interrupt a conversation, undo a merge, move a message, send on the owner's behalf, answer a question card or open the 流程 page's conversation of a project. A message sent with brainChoice runs on that brain model, taken from brain.providers in read_hub_state settings; the choice stays on the topic for later turns until a message sends null. machine_engine changes the program of a machine chat listed by read_hub_state machine_chats, and null restores automatic choice.",
  transfer_action: "Publish text or an attachment held by the hub to the transfer page, delete a transfer entry, or stage and upload file chunks.",
  device_action: "Manage inbox sources and browser push subscriptions, or stage and upload attachments.",
  remember_owner: "Add a memory the owner explicitly asks to store directly, with the given scope.",
} as const;

type Group = keyof typeof groups;
type Method = "POST" | "PUT" | "PATCH" | "DELETE";
type Access = "origin-json" | "json" | "origin" | "none";
type Gate = "start-card" | "memory-confirmation" | "held-command";
type Reply = { readonly status: number; readonly body: object };
export type OwnerActionContext = {
  readonly owner: string;
  readonly origin: string;
} & ({ readonly source: "page"; readonly proof: OwnerProof } | { readonly source: "brain"; readonly turn: TicketTurn });
type Context = OwnerActionContext;
type Extras = { readonly access?: Access; readonly limit?: number; readonly ignoreBody?: boolean; readonly emptyBody?: boolean; readonly enabled?: () => boolean; readonly adapter?: "attachment" | "transfer" };

export const programUpdateWaitMilliseconds = 45_000;
const positive = z.number().int().positive().max(9_999_999_999_999_999);
const empty = z.strictObject({});
const ownerRequested = z.literal(true).describe("Set only when the owner asks for this action in the current message.");
const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
const params = {
  ticket: positive, decision: positive, entry: z.number().int().nonnegative(), revision: positive.max(999_999_999), proposal: z.number().int().min(0).max(99),
  project: z.string().regex(/^local:[a-z0-9-]{1,63}$/), machine: z.string().min(1).max(63),
  topic: ConversationId, todo: TodoId, flow: uuid, approval: uuid, schedule: ScheduleId, call: z.string().regex(/^[a-f0-9-]{36}$/),
  source: z.string().regex(/^[0-9a-f-]+$/), memory: positive, command: ConversationId, file: AttachmentId,
};
const HubState = z.discriminatedUnion("section", [
  z.strictObject({ section: z.literal("settings") }),
  z.strictObject({ section: z.literal("flows"), project: ProjectName.nullable().optional() }),
  z.strictObject({ section: z.literal("runs"), flow: uuid }),
  z.strictObject({ section: z.literal("run_proposals"), flow: uuid }),
  z.strictObject({ section: z.literal("inbox_sources") }),
  z.strictObject({ section: z.literal("modules") }),
  z.strictObject({ section: z.literal("machine_chats") }),
]);
type Param = keyof typeof params;
type PathParams<Path extends string> = Path extends `${string}/:${infer Key}/${infer Rest}`
  ? Extract<Key, Param> | PathParams<`/${Rest}`> : Path extends `${string}/:${infer Key}` ? Extract<Key, Param> : never;
type Targets<Path extends string> = { readonly [K in PathParams<Path>]: z.output<typeof params[K]> };
const numericParams = new Set<Param>(["ticket", "decision", "entry", "revision", "proposal", "memory"]);

export interface OwnerRoute {
  readonly method: Method;
  readonly path: string;
  readonly access: Access;
  readonly limit: number | undefined;
  readonly ignoreBody: boolean;
  readonly emptyBody: boolean;
  readonly adapter: Extras["adapter"] | "gate";
  readonly enabled: () => boolean;
  match(pathname: string): Record<string, unknown> | undefined;
  run(target: Record<string, unknown>, input: unknown, context: Context): Promise<Reply>;
  readonly tool?: Group;
  readonly action?: string;
  readonly schema?: z.ZodType;
  readonly gate?: { readonly name: Gate; readonly reason: string };
}

const ok = (body: object, status = 200): Reply => ({ status, body });
const refusal = (status: number, error: string, detail?: object): Reply => ({ status, body: { error, ...detail } });
const bad = () => refusal(400, "bad_request");
const missing = () => refusal(404, "not_found");
const conflict = () => refusal(409, "conflict");
const explained = (status: 404 | 409, reason: string) =>
  refusal(status, status === 404 ? "not_found" : "conflict", { reason: reason.slice(0, refusalReasonLength) });
const unknownTopic = () => explained(404, "There is no topic with this ID.");

function routeTarget(path: string) {
  const names: Param[] = [];
  const pattern = path.split("/").map((part) => {
    if (!part.startsWith(":")) return part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    names.push(part.slice(1) as Param);
    return "([^/]+)";
  }).join("/");
  const regexp = new RegExp(`^${pattern}$`);
  const target = z.strictObject(Object.fromEntries(names.map((name) => [name, params[name]])));
  return {
    target,
    match(pathname: string): Record<string, unknown> | undefined {
      const found = regexp.exec(pathname);
      if (found === null) return undefined;
      const values = Object.fromEntries(names.map((name, index) => {
        const value = found[index + 1]!;
        if (!numericParams.has(name)) return [name, value];
        return [name, /^\d{1,16}$/.test(value) && (name === "entry" || value === "0" || !value.startsWith("0")) ? Number(value) : undefined];
      }));
      const parsed = target.safeParse(values);
      return parsed.success ? parsed.data : undefined;
    },
  };
}

const gates = [
  ["POST", "/api/chains/start", "start-card", "Starting a card requires the owner's direct confirmation."],
  ["PUT", "/api/memories/:memory", "memory-confirmation", "Direct edits would bypass memory confirmation."],
  ["DELETE", "/api/memories/:memory", "memory-confirmation", "Direct removal would bypass memory confirmation."],
  ["POST", "/api/memories/suggestions/:memory/confirm", "memory-confirmation", "A memory suggestion needs the owner's direct consent."],
  ["POST", "/api/memories/suggestions/:memory/decline", "memory-confirmation", "The owner decides whether to decline memory suggestions."],
  ["POST", "/api/commands/:command/release", "held-command", "Releasing a held command requires the owner's direct confirmation."],
  ["POST", "/api/commands/:command/refuse", "held-command", "The owner decides how to resolve held commands."],
] as const;

export const ownerStopReason = { en: "The owner stopped it", zh: text("ticket.reason.ownerStopped") };

export function createOwnerActions(options: HubServerOptions, changed: () => void, devices: { readonly transfer: boolean; readonly deviceTransfer: boolean }) {
  const routes: OwnerRoute[] = gates.map(([method, path, name, reason]) => ({
    method, path, gate: { name, reason }, access: "origin-json", limit: undefined, ignoreBody: false, emptyBody: false, adapter: "gate",
    enabled: () => true, match: routeTarget(path).match, run: async () => refusal(403, "forbidden"),
  }));
  const additional: { tool: Group; action: string; schema: z.ZodType; run(args: Record<string, unknown>, context: Context): Promise<Reply> }[] = [];
  const add = <Path extends string, Schema extends z.ZodType>(
    tool: Group, action: string, method: Method, path: Path, input: Schema,
    execute: (target: Targets<Path>, input: z.output<Schema>, context: Context) => Reply | Promise<Reply>, extras: Extras = {},
  ) => {
    const { target, match } = routeTarget(path);
    const schema = z.strictObject({ ...target.shape, action: z.literal(action), ownerRequested, input: input.optional() });
    routes.push({
      method, path, tool, action, schema, match,
      access: extras.access ?? "origin-json", limit: extras.limit, ignoreBody: extras.ignoreBody ?? false,
      emptyBody: extras.emptyBody ?? false, adapter: extras.adapter, enabled: extras.enabled ?? (() => true),
      async run(values, raw, context) {
        if (context.source === "brain" && extras.limit !== undefined && Buffer.byteLength(JSON.stringify(raw)) > extras.limit) return bad();
        const parsed = input.safeParse(raw);
        if (!parsed.success) return context.source === "page" ? bad() : refusal(400, "bad_request", { reason: z.prettifyError(parsed.error) });
        try {
          return await execute(values as Targets<Path>, parsed.data, context);
        } catch (error) {
          if (error instanceof FlowRefused) {
            const status = error.code === "not_found" ? 404 : error.code === "conflict" ? 409 : 422;
            const module = tool === "module_library";
            return refusal(status, error.code === "invalid" && !module ? "invalid_flow" : error.code, {
              reason: error.message.slice(0, refusalReasonLength), ...(module ? {} : { problems: error.problems }),
            });
          }
          if (error instanceof ModuleRefused) {
            return refusal(error.code === "not_found" ? 404 : error.code === "conflict" ? 409 : error.code === "invalid" ? 422 : 503, error.code, { reason: error.message.slice(0, refusalReasonLength) });
          }
          if (error instanceof TodoRefused) return refusal(error.code === "not_found" ? 404 : error.code === "conflict" ? 409 : 400, error.code);
          if (error instanceof TicketError) return refusal(409, "refused", { reason: error.message.slice(0, refusalReasonLength) });
          if (error instanceof TicketWriteRefused) return refusal(409, "conflict", { reason: error.message.slice(0, refusalReasonLength) });
          throw error;
        }
      },
    });
  };

  const { adoptions, admin, attachments, chains, commands, conversations, defaults, flowAction, flowProjects, flowProposals, flowRuns, flows,
    inbox, localProjects, loop, memories, modules, projectRepositories, push, repositories, reviews, runners, schedules, settings,
    tickets, tickTickSync, todos, waiting, work } = options;
  const attachmentChoice = (ids: readonly string[]) => ids.length === 0 ? { ok: true as const, attachments: [] } : attachments?.choose(ids);
  const messageSource = (context: Context) => context.source === "brain" ? { delegated: true }
    : { ownerSession: { subject: context.owner, origin: context.origin } };
  const brainChoiceRefusal = ({ provider, model, effort }: BrainChoice) => {
    const state = conversations?.providers()?.providers.find((item) => item.provider === provider);
    if (state === undefined) return explained(409, `The brain reports no provider ${provider} now.`);
    const models = brainModels(state);
    const found = models.find(({ id }) => id === model);
    if (found === undefined) return explained(409, `The provider ${provider} offers no model "${model}". It offers: ${models.map(({ id }) => id).join(", ")}.`);
    return explained(409, `The model ${model} does not offer effort "${effort}". ${found.efforts.length === 0 ? "Give an empty effort." : `It offers: ${found.efforts.join(", ")}.`}`);
  };
  const proof = (context: Context) => context.source === "page" ? context.proof : undefined;
  const turn = (context: Context) => context.source === "brain" ? context.turn : undefined;
  const ticketOutcome = (outcome: StartOutcome) => {
    if (!outcome.ok) return refusal({ forbidden: 403, not_found: 404, conflict: 409, incomplete: 409, unsupported: 422 }[outcome.error], outcome.error);
    waiting?.refresh();
    return ok({ tickets: outcome.tickets }, 202);
  };

  add("ticket_action", "move_lane", "POST", "/api/tickets/:ticket/next-batch", z.strictObject({ batch: z.string().min(1) }), ({ ticket }, { batch }, ctx) => {
    if (!options.batches || tickets?.get(ticket)?.lane?.batch !== batch) return conflict();
    const next = options.batches.moveToNext(ticket, turn(ctx));
    waiting?.refresh();
    return ok({ batch: next });
  });
  add("ticket_action", "choose", "POST", "/api/chains/choice", ChainChoice.strict(), async (_, { ticket, ...change }, ctx) =>
    chains === undefined ? missing() : ticketOutcome(await chains.choose({ assertion: proof(ctx), ticket, change }, turn(ctx))));
  add("ticket_action", "reassign", "POST", "/api/tickets/:ticket/reassign", ChoiceChange.strict(), async ({ ticket }, change, ctx) =>
    chains === undefined ? missing() : ticketOutcome(await chains.reassign({ assertion: proof(ctx), ticket, change }, turn(ctx))));
  add("ticket_action", "answer", "POST", "/api/tickets/:ticket/answer", StuckAnswerRequest.strict(), async ({ ticket }, request, ctx) => {
    if (loop === undefined || tickets?.get(ticket) === undefined) return missing();
    const outcome = await loop.answer({ assertion: proof(ctx), ticket, request }, turn(ctx));
    if (!outcome.ok) return refusal({ forbidden: 403, not_found: 404, conflict: 409 }[outcome.error], outcome.error);
    waiting?.refresh();
    return ok({ ticket: outcome.ticket }, 202);
  });
  add("ticket_action", "stop", "POST", "/api/tickets/:ticket/stop", empty, ({ ticket }, _, ctx) => {
    if (tickets?.get(ticket) === undefined) return missing();
    const outcome = tickets.stop(ticket, ownerStopReason, turn(ctx));
    if (!outcome.ok) return outcome.error === "not_found" ? missing() : conflict();
    loop?.ownerStopped(outcome.ticket);
    return ok({ ticket: outcome.ticket }, 202);
  }, { ignoreBody: true });
  add("ticket_action", "message", "POST", "/api/tickets/:ticket/messages", WorkerMessage, ({ ticket }, given, ctx) => {
    if (work === undefined || tickets?.get(ticket) === undefined) return missing();
    const chosen = attachmentChoice(given.attachments);
    if (!chosen?.ok) return conflict();
    const sent = work.message(ticket, given.text, "owner", chosen.attachments, turn(ctx), given.id);
    return sent.ok ? ok({ id: sent.id }, 202) : conflict();
  });
  add("ticket_action", "review_decision", "POST", "/api/tickets/:ticket/decisions/:decision", DecisionReview, ({ ticket, decision }, given, ctx) => {
    const outcome = reviews?.review(ticket, decision, given, turn(ctx));
    return outcome?.ok ? ok({ ticket: outcome.ticket }, 202) : outcome === undefined || outcome.error === "not_found" ? missing() : conflict();
  });
  add("ticket_action", "decide_adoption_plan", "POST", "/api/tickets/:ticket/adoption/:approval", AdoptionDecision, ({ ticket, approval }, given, ctx) => {
    if (adoptions === undefined) return missing();
    try {
      return ok({ decision: adoptions.decide(ticket, approval, given, turn(ctx)) }, 202);
    } catch (error) {
      if (error instanceof AdoptionRefused) return refusal(error.status, error.status === 404 ? "not_found" : "conflict", { reason: error.message });
      throw error;
    }
  });
  add("ticket_action", "stop_command", "POST", "/api/commands/:command/stop", empty, ({ command }) => {
    const record = commands.get(command);
    return record === undefined ? missing() : ok({ command: commands.stop(command) ?? record }, 202);
  }, { access: "json", ignoreBody: true });

  const repositoryChanged = (updated: boolean | undefined, fail = missing) => {
    if (settings === undefined) return missing();
    if (!updated) return fail();
    settings.changed();
    return ok(settings.snapshot());
  };
  const withSettings = { enabled: () => settings !== undefined };
  add("repository_settings", "pin", "POST", "/api/repositories/pin", RepositoryPinChange.strict(), (_, given) =>
    repositoryChanged(repositories?.setPinned(given.repository, given.pinned)), withSettings);
  add("repository_settings", "alias", "POST", "/api/repositories/alias", RepositoryAliasChange.strict(), (_, given) =>
    repositoryChanged(repositories?.setAlias(given.repository, given.alias)), withSettings);
  add("repository_settings", "contributor", "POST", "/api/repositories/contributor", RepositoryContributorChange.strict(), (_, given) => {
    const outcome = repositories?.setContributor(given.repository, given.contributor);
    if (outcome === "busy") return refusal(409, "conflict", { reason: "A ticket of this repository is working or verifying; contributor mode can change once it has finished." });
    return repositoryChanged(outcome === "changed");
  }, withSettings);
  add("repository_settings", "order", "POST", "/api/repositories/order", z.union([
    z.strictObject({ repositories: z.array(RepositoryName) }), z.strictObject({ sidebar: SidebarOrder }),
  ]), (_, given) => {
    const stale = () => refusal(409, "pinned_set_changed");
    if ("repositories" in given) return repositoryChanged(repositories?.setOrder(given.repositories), stale);
    const { sidebar } = given;
    if (new Set(sidebar).size !== sidebar.length) return bad();
    for (const id of sidebar) {
      if (id.startsWith("local:") && !localProjects?.active(id)) return stale();
      if (id.startsWith("machine:")) {
        const machine = conversations?.get(id.slice("machine:".length))?.machine;
        if (!machine || machine.retired) return stale();
      }
    }
    return repositoryChanged(repositories?.setOrder(sidebar.filter((id) => id.includes("/")), sidebar), stale);
  }, withSettings);
  add("repository_settings", "account", "PUT", "/api/repositories/account", RepositoryAccountChange.strict(), (_, given) =>
    repositoryChanged(repositories?.set(given.repository, given.account), bad), withSettings);
  add("repository_settings", "refresh", "POST", "/api/repositories/refresh", empty, () => {
    if (options.refreshRepositories === undefined) return missing();
    void options.refreshRepositories();
    return ok({}, 202);
  }, { ignoreBody: true });
  add("repository_settings", "add", "POST", "/api/repositories", RepositoryProject, async (_, given) => {
    if (projectRepositories === undefined || settings === undefined) return missing();
    const outcome = await projectRepositories.add(given);
    if (!outcome.ok) return refusal(outcome.status, outcome.error, { reason: outcome.reason });
    settings.changed();
    return ok({ repository: outcome.repository, account: outcome.account, created: outcome.created, settings: settings.snapshot() }, outcome.created ? 201 : 200);
  });

  add("flow_action", "pin", "POST", "/api/flows/pin", FlowPinChange.strict(), (_, given) =>
    repositoryChanged(flowProjects?.setPinned(given.project, given.pinned)), withSettings);
  add("flow_action", "order", "POST", "/api/flows/order", FlowOrderChange.strict(), (_, given) =>
    repositoryChanged(flowProjects?.setOrder(given.projects), () => refusal(409, "pinned_set_changed")), withSettings);
  add("flow_action", "sync", "POST", "/api/flows/sync", z.strictObject({ peer: z.string().optional() }), (_, given) =>
    options.peerFlows === undefined ? missing() : ok(options.peerFlows.sync(given.peer), 202));
  add("flow_action", "set_sync", "POST", "/api/flows/:flow/sync", z.strictObject({ enabled: z.boolean(), peer: z.string().optional() }), ({ flow }, given) =>
    options.peerFlows === undefined ? missing() : ok({ flow: options.peerFlows.set(flow, given.enabled, given.peer) }));
  add("flow_action", "create", "POST", "/api/flows", FlowCreate, (_, given, context) =>
    flows === undefined ? missing() : ok({ flow: flows.create(given.project, given.definition, given.origin ?? (context.source === "brain" ? "brain" : "editor")) }, 201));
  add("topic_action", "open_flow_topic", "POST", "/api/flows/:flow/open", empty, ({ flow }) => {
    const found = flows?.get(flow);
    if (found === undefined) return missing();
    if (found.topic !== null) conversations?.restoreArchived(found.topic);
    return ok({ flow: found });
  });
  add("topic_action", "open_flow_conversation", "POST", "/api/flows/conversation", FlowConversationRequest, (_, given) => {
    if (flows === undefined) return missing();
    const topic = flows.conversation(given.project);
    conversations?.restoreArchived(topic);
    return ok({ topic });
  });
  add("flow_action", "layout", "POST", "/api/flows/:flow/layout", z.strictObject({ node: z.string().min(1).max(200), position: FlowPosition }), ({ flow }, given) => {
    if (flows === undefined) return missing();
    flows.layout(flow, given.node, given.position);
    return ok({});
  });
  add("flow_action", "propose_revision", "POST", "/api/flows/:flow/revisions", FlowPropose, ({ flow }, given, context) => {
    if (flows === undefined) return missing();
    const result = flows.propose(flow, given.definition, context.source === "brain" ? "brain" : "editor", given.basedOn, turn(context)?.id);
    return ok({ flow: result.flow, revision: result.revision }, 201);
  });
  add("flow_action", "import_revision", "POST", "/api/flows/:flow/import", z.unknown().refine((value) => value !== undefined), ({ flow }, given) => {
    if (flows === undefined) return missing();
    const result = flows.importRevision(flow, given);
    return ok({ flow: result.flow, revision: result.revision }, 201);
  });
  for (const action of ["confirm", "discard"] as const) {
    add("flow_action", action, "POST", `/api/flows/:flow/revisions/:revision/${action}`, empty, ({ flow, revision }) =>
      flows === undefined ? missing() : ok({ flow: flows[action](flow, revision) }));
  }
  for (const action of ["pause", "resume", "delete"] as const) {
    add("flow_action", action, "POST", `/api/flows/:flow/${action}`, empty, ({ flow }) => {
      if (flows === undefined || flowAction?.(flow, action) !== true) return missing();
      const found = flows.get(flow);
      return ok(found === undefined ? { deleted: true } : { flow: found });
    });
    add("flow_action", `${action}_schedule`, "POST", `/api/schedules/:schedule/${action}`, empty, ({ schedule }) =>
      schedules === undefined || flowAction?.(schedule, action) !== true ? missing() : ok(schedules.list()));
  }
  add("flow_action", "start_run", "POST", "/api/flows/:flow/runs", FlowRunStart, ({ flow }, given) => {
    if (flowRuns === undefined) return missing();
    const started = flowRuns.start(flow, given.inputs ?? {});
    return ok({ run: flowRuns.run(started.id) ?? null }, 201);
  });
  add("flow_action", "resume_run", "POST", "/api/flows/runs/:ticket/resume", empty, ({ ticket }) => {
    const run = flowRuns?.run(ticket);
    if (flowRuns === undefined || run === undefined) return missing();
    const started = flowRuns.start(run.flow, undefined, ticket);
    return ok({ run: flowRuns.run(started.id) ?? null }, 201);
  });
  add("flow_action", "decide_approval", "POST", "/api/flows/runs/:ticket/approvals/:approval", FlowApprovalDecision, ({ ticket, approval }, given, ctx) =>
    flowRuns === undefined ? missing() : ok({ run: flowRuns.decide(ticket, approval, given, turn(ctx)) }));
  add("flow_action", "decide_proposal", "POST", "/api/flows/runs/:ticket/proposals/:proposal", FlowProposalDecision, ({ ticket, proposal }, given) =>
    flowProposals === undefined ? missing() : ok({ proposal: flowProposals.decide(ticket, proposal, given.accept) }));

  add("module_library", "configure", "POST", "/api/modules/library", ModuleLibraryChange, async (_, given) =>
    modules === undefined ? missing() : ok({ library: await modules.enable(given.library) }));
  add("module_library", "refresh", "POST", "/api/modules/refresh", empty, async () =>
    modules === undefined ? missing() : ok({ library: await modules.refresh() }));
  add("module_library", "promote", "POST", "/api/modules/promote", ModulePromote, async (_, given) =>
    modules === undefined ? missing() : ok({ promotion: await modules.promote(given.flow, given.node, given.id) }, 201));

  add("hub_settings", "todo_reminders", "PUT", todoReminderSettingsPath, TodoReminderChange, (_, given) => {
    if (settings === undefined || push === undefined) return missing();
    settings.setTodoReminders(given);
    return ok(settings.snapshot());
  });
  add("hub_settings", "push_categories", "PUT", pushCategorySettingsPath, PushCategoryChange, (_, given) => {
    if (settings === undefined || push === undefined) return missing();
    settings.setPushCategories(given);
    return ok(settings.snapshot());
  });
  add("hub_settings", "hidden_levels", "PUT", hiddenLevelsPath, HiddenLevelsChange, (_, given) => {
    if (settings === undefined) return missing();
    settings.setHiddenLevels(given);
    return ok(settings.snapshot());
  });
  add("hub_settings", "ticktick_sync", "PUT", tickTickSyncPath, TickTickSyncChange, (_, given) => {
    if (settings === undefined || tickTickSync === undefined) return missing();
    return tickTickSync.setEnabled(given.enabled) ? ok(settings.snapshot()) : conflict();
  });
  add("hub_settings", "machine_load", "PUT", "/api/settings/machine-load", MachineLoadSettings, (_, given) => {
    if (settings === undefined) return missing();
    settings.setLoadSettings(given);
    return ok(settings.snapshot());
  });
  add("hub_settings", "auto_update", "PUT", programAutoUpdatePath, ProgramAutoUpdateChange, (_, given) => {
    if (settings === undefined) return missing();
    settings.setProgramAutoUpdate(given);
    return ok(settings.snapshot());
  });
  add("hub_settings", "brain_default", "PUT", "/api/brain/default", BrainChoice, (_, given, ctx) => {
    if (settings === undefined) return missing();
    if (!settings.setBrainDefault(given)) return brainChoiceRefusal(given);
    if (ctx.source === "page") return ok(settings.snapshot());
    const applies = "From the next turn of topics without a chosen model; this turn keeps its current model.";
    return ok({ applies, ...settings.snapshot() });
  });
  for (const system of ["brain", "worker"] as const) {
    add("hub_settings", `${system}_order`, "PUT", system === "brain" ? "/api/brain/order" : "/api/workers/order", ProviderOrderChange.strict(), (_, given) => {
      if (settings === undefined) return missing();
      settings.setOrder(system, given.order);
      return ok(settings.snapshot());
    });
  }
  add("hub_settings", "refresh_allowance", "POST", "/api/allowance", empty, () => {
    if (defaults === undefined) return missing();
    return ok({ requested: defaults.allowances?.refresh() ?? 0 });
  });
  add("hub_settings", "engine_table", "PUT", "/api/engine-table", EngineTableBody.strict(), (_, given) => {
    if (defaults === undefined) return missing();
    if (settings !== undefined) {
      const outcome = settings.setTable(given.table);
      if (!outcome.ok) return refusal(422, "unsupported");
      waiting?.refresh();
      return ok({ table: outcome.table });
    }
    const table = defaults.setTable(given.table);
    waiting?.refresh();
    return ok({ table });
  });
  add("hub_settings", "add_machine", "POST", "/api/machines", MachineAddRequest.strict(), async (_, given, ctx) => {
    if (admin === undefined) return missing();
    if (ctx.origin === "") return refusal(403, "forbidden");
    const outcome = await admin.add({ ...given, hub: ctx.origin });
    if (outcome.ok) return ok({ name: outcome.name, system: outcome.system, command: outcome.command }, 201);
    if (outcome.error === "cloudflare_refused") return refusal(502, outcome.error, { reason: outcome.reason });
    return refusal(outcome.error === "conflict" ? 409 : outcome.error === "bad_request" ? 400 : 503, outcome.error);
  }, { enabled: () => admin !== undefined });
  add("hub_settings", "revoke_machine", "POST", "/api/machines/:machine/revoke", empty, async ({ machine }) => {
    const name = MachineName.safeParse(machine);
    if (!name.success) return bad();
    const outcome = await admin?.revoke(name.data);
    if (!outcome?.ok) return missing();
    waiting?.refresh();
    return ok({ name: name.data, accessToken: outcome.accessToken });
  }, { enabled: () => admin !== undefined });
  add("hub_settings", "machine_allowance", "PUT", "/api/machines/:machine/allowance", MachineAllowance, ({ machine }, given) => {
    const name = MachineName.safeParse(machine);
    if (!name.success) return bad();
    if (settings === undefined || !runners?.setAllowanceMode(name.data, given.mode)) return missing();
    return ok(settings.snapshot());
  });
  add("hub_settings", "machine_storage", "PUT", "/api/machines/:machine/storage", StorageSettings, ({ machine }, given) => {
    const name = MachineName.safeParse(machine);
    if (!name.success) return bad();
    return runners?.setStorage(name.data, given) ? ok(given) : missing();
  });

  add("hub_settings", "update_programs", "POST", "/api/program-updates", ProgramUpdateRequest, async (_, { machine, quit }, ctx) => {
    if (runners === undefined) return missing();
    if (machine !== undefined && !runners.statuses().some((status) => status.name === machine)) return missing();
    const sent = runners.updatePrograms(machine, quit);
    if (ctx.source === "page") return ok({ machines: sent.map(({ name, status }) => ({ name, status })) });
    const settled = await runners.settledUpdates(sent, programUpdateWaitMilliseconds);
    return ok({ report: programUpdatesReport(sent.map((outcome, index) => ({ ...outcome, report: settled[index]?.report, finished: settled[index]?.finished ?? false }))) });
  }, { enabled: () => runners !== undefined });

  const scaffold = (target: { readonly id: string; readonly name: string; readonly path: string; readonly machines: readonly string[] | null; readonly workstreams?: LocalWorkstream[] }) =>
    runners === undefined ? Promise.resolve({ ok: false as const, status: 503 as const, reason: "No machine can be reached." })
      : scaffoldOnMachine(target, runners.statuses(), (machine, project) => runners.scaffold(machine, project));
  const scaffoldFailure = (outcome: Extract<ScaffoldOutcome, { ok: false }>) =>
    refusal(outcome.status, outcome.status === 409 ? "refused" : "unavailable", { reason: outcome.reason, ...(outcome.machine === undefined ? {} : { machine: outcome.machine }) });
  const projectReply = (outcome: LocalProjectOutcome, status = 200) => outcome.ok ? ok({ project: outcome.project }, status)
    : refusal(outcome.status, outcome.status === 404 ? "not_found" : "conflict", { reason: outcome.reason });
  add("hub_settings", "create_local_project", "POST", "/api/local-projects", LocalProjectCreate, async (_, given, ctx) => {
    if (localProjects === undefined) return missing();
    if (given.adopt === true) {
      if (given.scaffold === true) return refusal(400, "bad_request", { reason: "Ask for either scaffold or adopt; adopting keeps the folder's files and maps them to the structure." });
      if (adoptions === undefined) return missing();
      const workstreams = resolveWorkstreams(given.workstreams ?? []);
      if (!workstreams.ok) return refusal(400, "bad_request", { reason: workstreams.reason });
      try {
        const started = adoptions.start(given, turn(ctx));
        waiting?.refresh();
        return ok(started, 202);
      } catch (error) {
        if (error instanceof AdoptionRefused) return refusal(error.status, error.status === 404 ? "not_found" : "conflict", { reason: error.message });
        throw error;
      }
    }
    if (given.scaffold !== true) {
      if (given.workstreams !== undefined && given.workstreams.length > 0) return refusal(400, "bad_request", { reason: "Workstreams are created by the scaffold; ask for scaffold as well." });
      return projectReply(localProjects.create(given), 201);
    }
    const workstreams = resolveWorkstreams(given.workstreams ?? []);
    if (!workstreams.ok) return refusal(400, "bad_request", { reason: workstreams.reason });
    const chosen = localProjects.idFor(given);
    if (!chosen.ok) return refusal(chosen.status, "conflict", { reason: chosen.reason });
    const outcome = await scaffold({ id: chosen.id, name: given.name, path: given.path, machines: given.machines ?? null, workstreams: workstreams.workstreams });
    if (!outcome.ok) return scaffoldFailure(outcome);
    const { workstreams: _named, ...registered } = given;
    const created = localProjects.create({ ...registered, slug: chosen.id.slice("local:".length) });
    return created.ok ? ok({ project: created.project, scaffold: { machine: outcome.machine, ...outcome.result } }, 201) : projectReply(created);
  });
  add("hub_settings", "edit_local_project", "PATCH", "/api/local-projects/:project", LocalProjectChange, ({ project }, given) =>
    localProjects === undefined ? missing() : projectReply(localProjects.change(project, given)));
  add("hub_settings", "scaffold_local_project", "POST", "/api/local-projects/:project/scaffold", empty, async ({ project }) => {
    const active = localProjects?.active(project);
    if (active === undefined) return missing();
    const outcome = await scaffold(active);
    return outcome.ok ? ok({ project: active, scaffold: { machine: outcome.machine, ...outcome.result } }) : scaffoldFailure(outcome);
  }, { ignoreBody: true });
  const changeReply = (project: LocalProject, outcome: ProjectChangeOutcome) => outcome.ok
    ? ok({ project, machine: outcome.machine, declared: outcome.declared })
    : refusal(outcome.status, outcome.status === 409 ? "refused" : "unavailable", { reason: outcome.reason, ...(outcome.machine === undefined ? {} : { machine: outcome.machine }) });
  const changeProject = (project: LocalProject, change: Parameters<typeof changeOnMachine>[2]) =>
    runners === undefined ? Promise.resolve<ProjectChangeOutcome>({ ok: false, status: 503, reason: "No machine can be reached." })
      : changeOnMachine(project, runners.statuses(), change, (machine, target, request) => runners.changeProject(machine, target, request));
  add("hub_settings", "add_local_workstream", "POST", "/api/local-projects/:project/workstreams", WorkstreamCreate, async ({ project }, given) => {
    const active = localProjects?.active(project);
    if (active === undefined) return missing();
    const outcome = await changeProject(active, (declared) => {
      const resolved = resolveWorkstream(declared?.workstreams ?? [], given);
      return resolved.ok ? { kind: "add-workstream", workstream: resolved.workstream } : resolved.reason;
    });
    return changeReply(active, outcome);
  });
  add("hub_settings", "set_local_sources", "PUT", "/api/local-projects/:project/sources", LocalSourcesChange, async ({ project }, given) => {
    const active = localProjects?.active(project);
    if (active === undefined) return missing();
    return changeReply(active, await changeProject(active, () => ({ kind: "set-sources", sources: given.sources })));
  });
  add("hub_settings", "deactivate_local_project", "POST", "/api/local-projects/:project/deactivate", empty, ({ project }) =>
    localProjects === undefined ? missing() : projectReply(localProjects.deactivate(project)), { ignoreBody: true });

  const addTodo = <Path extends string, Schema extends z.ZodType>(
    action: string, method: Method, path: Path, input: Schema,
    execute: (service: NonNullable<typeof todos>, target: Targets<Path>, given: z.output<Schema>, context: Context) => Reply,
  ) => add("todo_action", action, method, path, input, (target, given, context) =>
    todos === undefined ? missing() : execute(todos, target, given, context), { limit: 64_000 });
  addTodo("create", "POST", todosPath, TodoCreate, (service, _, input) => ok(service.add(input), 201));
  addTodo("edit", "PUT", `${todosPath}/:todo`, TodoEdit, (service, { todo }, input) => ok(service.edit(todo, input)));
  addTodo("delete", "DELETE", `${todosPath}/:todo`, empty, (service, { todo }) => {
    service.remove(todo);
    return ok({ ok: true });
  });
  addTodo("reorder", "POST", `${todosPath}/:todo/reorder`, TodoReorder, (service, { todo }, input) => {
    service.reorder(todo, input);
    return ok({ ok: true });
  });
  addTodo("handoff", "POST", `${todosPath}/:todo/handoff`, empty, (service, { todo }, _, context) => ok({ topic: service.handoff(todo, context.source === "brain") }));
  addTodo("create_list", "POST", todoListsPath, TodoListCreate, (service, _, input) => ok(service.addList(input.name), 201));
  addTodo("edit_list", "PUT", `${todoListsPath}/:todo`, TodoListEdit, (service, { todo }, input) => ok(service.editList(todo, input)));
  addTodo("reorder_list", "POST", `${todoListsPath}/:todo/reorder`, TodoReorder, (service, { todo }, input) => {
    service.reorderList(todo, input);
    return ok({ ok: true });
  });

  const topicAccess = { access: "json" as const, enabled: () => conversations !== undefined };
  const topicReply = (target: string | undefined, outcome: { ok: true; value: string } | { ok: false; error: string } | undefined): Reply => {
    if (target === undefined || conversations?.get(target) === undefined || outcome === undefined) return missing();
    if (!outcome.ok) return refusal(outcome.error === "not_found" ? 404 : 409, outcome.error);
    const found = conversations.get(outcome.value);
    return found === undefined ? missing() : ok({ conversation: found });
  };
  add("topic_action", "create", "POST", "/api/conversations", z.object({ title: z.string().trim().max(120).optional(), scope: TopicScope.optional() }), (_, input) =>
    conversations === undefined ? missing() : ok({ conversation: conversations.create(input.title, false, input.scope) }, 201), { ...topicAccess, emptyBody: true });
  add("topic_action", "rearrange", "POST", "/api/workbench/rearrange", z.strictObject({ repository: ProjectName.nullable().optional() }), (_, input) => {
    if (conversations === undefined) return missing();
    const conversation = conversations.rearrange(input.repository);
    return conversation === undefined ? conflict() : ok({ conversation }, 201);
  });
  add("topic_action", "rename", "POST", "/api/conversations/:topic/rename", TopicRename, ({ topic }, input) =>
    topicReply(topic, conversations?.rename(topic, input.title)), topicAccess);
  add("topic_action", "archive", "POST", "/api/conversations/:topic/archive", empty, ({ topic }) =>
    topicReply(topic, conversations?.archive(topic)), { ...topicAccess, ignoreBody: true });
  add("topic_action", "merge", "POST", "/api/conversations/:topic/merge", TopicMerge, ({ topic }, input) =>
    topicReply(topic, conversations?.merge(topic, input.destination)), topicAccess);
  add("topic_action", "undo_merge", "POST", "/api/conversations/:topic/undo-merge", TopicMerge, ({ topic }, input) =>
    topicReply(topic, conversations?.undoMerge(topic, input.destination)), topicAccess);
  add("topic_action", "move_message", "POST", "/api/conversations/:topic/move", TopicMove, ({ topic }, input) =>
    topicReply(topic, conversations?.move(input.message, input.destination, topic)), topicAccess);
  add("topic_action", "machine_engine", "POST", "/api/conversations/:topic/engine", z.strictObject({ engine: MachineEngine.nullable() }), ({ topic }, { engine }) => {
    const switched = conversations?.switchMachine(topic, engine);
    if (switched !== undefined) return ok({ conversation: switched });
    const found = conversations?.get(topic);
    if (found === undefined) return unknownTopic();
    const chat = found.machine;
    if (!chat) return explained(409, "This topic is not a machine chat.");
    if (!chat.online) return explained(409, `The machine ${chat.name} is offline or does not take chat now.`);
    if (engine !== null && !chat.engines.includes(engine)) {
      return explained(409, `The machine ${chat.name} does not offer ${engine} now. It offers: ${chat.engines.join(", ") || "no program"}.`);
    }
    return explained(409, "A reply is running in this machine chat; change the program after it ends.");
  }, topicAccess);
  add("topic_action", "retry_waiting", "POST", "/api/conversations/:topic/retry", RetryWaiting, ({ topic }, input, ctx) => {
    if (conversations?.get(topic) === undefined) return missing();
    const conversation = ctx.source === "page" && conversations.retryWaiting(topic, input.brainChoice);
    return conversation ? ok({ conversation }, 202) : conflict();
  }, topicAccess);
  add("topic_action", "interrupt", "POST", "/api/conversations/:topic/interrupt", empty, ({ topic }) => {
    const conversation = conversations?.interrupt(topic);
    return conversation === undefined ? missing() : ok({ conversation }, 202);
  }, { ...topicAccess, ignoreBody: true });
  add("topic_action", "dismiss_question", "POST", "/api/conversations/:topic/questions/dismiss", z.object({ id: z.string().min(1) }), ({ topic }, input) => {
    const entry = conversations?.dismissQuestion(topic, input.id);
    return entry === undefined ? missing() : ok(entry);
  }, topicAccess);
  add("topic_action", "answer_question", "POST", "/api/conversations/:topic/questions", z.object({ id: z.string().min(1), answers: QuestionAnswers }), ({ topic }, input, ctx) => {
    if (conversations?.get(topic) === undefined) return missing();
    const entry = conversations.answerQuestions(topic, input.id, input.answers, messageSource(ctx));
    return entry === undefined ? conflict() : ok({ entry }, 202);
  }, topicAccess);
  const send = async (topic: string | undefined, message: z.output<typeof StreamMessage>, context: Context) => {
    if (conversations === undefined) return missing();
    if (topic !== undefined && conversations.get(topic) === undefined) return unknownTopic();
    if (message.brainChoice != null && !brainOffers(conversations.providers()?.providers ?? [], message.brainChoice)) {
      return brainChoiceRefusal(message.brainChoice);
    }
    const chosen = attachmentChoice(message.attachments);
    if (!chosen?.ok) return explained(409, chosen?.reason ?? "This hub holds no attachments.");
    const source = messageSource(context);
    const result = await conversations.sendOwner(topic === undefined
      ? { ...message, attachments: chosen.attachments, ...source }
      : { id: message.id, conversation: topic, brainChoice: message.brainChoice, text: message.text, attachments: chosen.attachments, quotedMessage: message.quotedMessage, flowFocus: message.flowFocus, ...source });
    if (result.ok) return ok(topic === undefined ? result.item : { entry: result.item.entry }, 202);
    if (result.error === "conflict") return explained(409, "A different message was already sent with this ID.");
    return explained(404, context.source === "brain" && topic !== undefined && conversations.get(topic)?.machine
      ? "Only the owner can send a message in a machine chat."
      : "The topic, the quoted message or the proposed destination cannot take this message.");
  };
  add("topic_action", "send_in_topic", "POST", "/api/conversations/:topic/messages", StreamMessage, ({ topic }, input, ctx) => send(topic, input, ctx), topicAccess);
  add("topic_action", "send_to_stream", "POST", streamPath, StreamMessage, (_, input, ctx) => send(undefined, input, ctx), topicAccess);

  add("remember_owner", "add", "POST", "/api/memories", MemoryText.strict(), (_, input) => {
    const outcome = memories?.add(input.text, input.scope);
    if (outcome === undefined) return missing();
    return outcome.ok ? ok(outcome.list) : refusal(outcome.error === "not_found" ? 404 : 400, outcome.error);
  });

  const inboxAvailable = () => inbox !== undefined && options.verifyInbox !== undefined;
  add("device_action", "create_inbox_source", "POST", "/api/inbox/sources", z.strictObject({ name: InboxName }), async (_, input) => {
    if (!inboxAvailable() || inbox === undefined) return refusal(503, "unavailable");
    try {
      const result = await inbox.create(input.name);
      return result.error === undefined ? ok(result, 201) : refusal(result.error === "conflict" ? 409 : 503, result.error);
    } catch {
      return refusal(502, "cloudflare_refused");
    }
  });
  add("device_action", "revoke_inbox_source", "POST", "/api/inbox/sources/:source/revoke", empty, async ({ source }) => {
    if (!inboxAvailable() || inbox === undefined) return refusal(503, "unavailable");
    const result = await inbox.revoke(source);
    return result === undefined ? missing() : ok(result);
  });
  add("device_action", "subscribe_push", "POST", "/api/push/subscription", PushSubscriptionRequest, (_, input, ctx) => {
    if (push === undefined) return missing();
    if (ctx.origin === "") return refusal(403, "forbidden");
    const outcome = push.subscribe(input, ctx.origin);
    if (outcome !== "saved") return outcome === "invalid" ? bad() : conflict();
    settings?.changed();
    return ok({ subscribed: true });
  }, { enabled: () => push !== undefined });
  add("device_action", "unsubscribe_push", "DELETE", "/api/push/subscription", PushRemoval, (_, input) => {
    if (push === undefined) return missing();
    push.unsubscribe(input.endpoint);
    settings?.changed();
    return ok({ subscribed: false });
  }, { enabled: () => push !== undefined });

  const uploadInput = z.strictObject({ offset: z.number().int().nonnegative(), data: z.base64() });
  const registerFiles = (group: Group, transfer: boolean) => {
    const store = transfer ? transferStore(options.database) : attachments;
    const path = transfer ? "/api/transfer/files" : "/api/attachments";
    const adapter = transfer ? "transfer" : "attachment";
    const max = transfer ? transferFileBytes : undefined;
    const enabled = () => store !== undefined && (!transfer || devices.deviceTransfer);
    add(group, "stage_file", "POST", path, AttachmentCreate, (_, given) => {
      if (store === undefined) return missing();
      if (max !== undefined && given.size > max) return refusal(400, "too_large");
      return ok(store.create(given), 201);
    }, { adapter, enabled });
    add(group, "upload_chunk", "PUT", `${path}/:file/upload`, uploadInput, async ({ file }, input) => {
      if (store === undefined) return missing();
      if (transfer) {
        const available = transferUploadAllowed(options.database, file);
        if (available !== 200) return available === 404 ? missing() : conflict();
      }
      const attachment = store.get(file);
      if (attachment === undefined) return missing();
      const outcome = await store.write(file, input.offset, Readable.from([Buffer.from(input.data, "base64")]));
      if (outcome.ok) return ok({ attachment, received: outcome.received });
      return refusal(outcome.error === "not_found" ? 404 : outcome.error === "conflict" ? 409 : 400, outcome.error, { received: outcome.received });
    }, { adapter, enabled });
  };
  registerFiles("device_action", false);
  registerFiles("transfer_action", true);
  add("transfer_action", "publish", "POST", "/api/transfer", TransferPost, (_, input) => publishTransfer(options.database, input, changed), {
    enabled: () => devices.deviceTransfer,
  });
  add("transfer_action", "delete", "DELETE", "/api/transfer/:entry", empty, ({ entry }) => removeTransfer(options.database, entry, changed), {
    access: "origin", ignoreBody: true, enabled: () => devices.transfer || devices.deviceTransfer,
  });

  const addTool = <S extends z.ZodType>(tool: Group, action: string, input: S, execute: (given: z.output<S>, context: Context) => Reply | Promise<Reply>) => {
    const schema = z.strictObject({ action: z.literal(action), ownerRequested, input });
    additional.push({ tool, action, schema, async run(args, context) { return execute(input.parse(args["input"]), context); } });
  };
  addTool("transfer_action", "publish_attachments", z.strictObject({
    text: z.string().default(""), attachments: z.array(AttachmentId).min(1).max(transferFileCount),
  }), (input) => devices.transfer && attachments !== undefined
    ? publishAttachmentTransfer(options.database, attachments, input, changed) : missing());
  for (const action of ["confirm", "discard"] as const) {
    addTool("flow_action", `${action}_legacy_schedule`, z.strictObject({ proposal: uuid }), ({ proposal }, context) => {
      const id = options.legacyProposal?.(proposal);
      if (id === undefined) return missing();
      const route = routes.find((item) => item.tool === "flow_action" && item.action === action)!;
      return route.run({ flow: id, revision: id === proposal ? 1 : 2 }, {}, context);
    });
  }

  const toolActions = [...routes.filter((item) => item.tool !== undefined).map((route) => ({
    tool: route.tool!, action: route.action!, schema: route.schema!,
    async run(args: Record<string, unknown>, context: Context) {
      if (!route.enabled()) return missing();
      const { action: _action, ownerRequested: _confirmation, input = {}, ...target } = args;
      return route.run(target, input, context);
    },
  })), ...additional];
  const definitions = Object.entries(groups).filter(([name]) => name !== "transfer_action" || devices.transfer || devices.deviceTransfer).map(([name, description]) => {
    const variants = toolActions.filter((item) => item.tool === name).map((item) => item.schema);
    const schema = variants.length === 1 ? variants[0]! : z.union(variants);
    const converted = z.toJSONSchema(schema, { io: "input", unrepresentable: "any" });
    return {
      name, description: `${description} Call only when the owner asks in the current message, and set ownerRequested to true.`,
      inputSchema: { ...converted, type: "object" as const },
    };
  });
  definitions.push({
    name: "read_hub_state",
    description: "Look up settings, flow IDs, flow runs and approvals, run proposals, module library state, inbox source IDs, or machine chats with their topic IDs and programs before acting on the owner's request.",
    inputSchema: { ...z.toJSONSchema(HubState, { io: "input" }), type: "object" },
  });
  const inspect = (raw: unknown): Reply => {
    const given = HubState.safeParse(raw);
    if (!given.success) return refusal(400, "bad_request", { reason: z.prettifyError(given.error) });
    const query = given.data;
    switch (query.section) {
      case "settings": return settings === undefined ? missing() : ok(settings.snapshot());
      case "flows": return flows === undefined ? missing() : ok({ flows: flows.list(query.project) });
      case "runs": return flows?.get(query.flow) === undefined || flowRuns === undefined ? missing() : ok({ runs: flowRuns.list(query.flow) });
      case "run_proposals": return flows?.get(query.flow) === undefined || flowProposals === undefined ? missing() : ok({ proposals: flowProposals.list(query.flow) });
      case "inbox_sources": return inbox === undefined || !inboxAvailable() ? missing() : ok({ sources: inbox.list() });
      case "modules": return modules === undefined ? missing() : ok({ library: modules.state() });
      case "machine_chats": return conversations === undefined ? missing()
        : ok({ chats: conversations.list().flatMap(({ id, state, machine }) => machine ? [{ topic: id, state, ...machine }] : []) });
    }
  };
  return {
    routes,
    definitions,
    match({ method, pathname }: { readonly method: string; readonly pathname: string }) {
      for (const route of routes) {
        if (route.method !== method) continue;
        const target = route.match(pathname);
        if (target !== undefined) return { route, target };
      }
      return undefined;
    },
    async call(name: string, args: Record<string, unknown>, context: OwnerActionContext) {
      if (name === "read_hub_state") return inspect(args);
      const action = toolActions.find((item) => item.tool === name && item.action === args["action"]);
      if (action === undefined) return bad();
      const parsed = action.schema.safeParse(args);
      if (!parsed.success) return refusal(400, "bad_request", { reason: z.prettifyError(parsed.error) });
      return action.run({ ...parsed.data as Record<string, unknown>, input: args["input"] }, context);
    },
  };
}

export type OwnerActions = ReturnType<typeof createOwnerActions>;
