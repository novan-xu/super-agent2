import { createAllowanceMonitor, hubReaders } from "./allowance.js";
import type { Server } from "node:http";
import { createPeerQueue, nasPeer, sharedUpdateRepository, type PeerExchange } from "./peer-exchange.js";
import { createPeerUpdates, type PeerUpdates } from "./peer-updates.js";
import { createPeerFlows, type PeerFlows } from "./peer-flows.js";
import { createPeerHandoffs, type PeerHandoffs } from "./peer-handoffs.js";
import { receivePrinciple } from "./peer-principles.js";
import { connectToPeer } from "./peer-link.js";
import { createPeerStore } from "./peer-store.js";
import { codexMailFilter, type MailFilter } from "./mail-filter.js";
import { extraMcpFromEnvironment } from "./extra-mcp.js";
import { configuredFeatures } from "./features.js";
import { type FlowTriggerAction, hasTransfer, isBrainFlow, isLocalProjectId, localProjectTargets, pagePath, scheduleOfDefinition } from "@super-agent2/protocol";
import { createModelDiscovery } from "./model-discovery.js";
import type { AddressInfo } from "node:net";
import { messages, text } from "@super-agent2/catalog";
import { createAccessVerifier, ownerOnly } from "./access.js";
import { AppGateway } from "./app-gateway.js";
import { createTickTickGateway, type TickTickGateway } from "./ticktick-gateway.js";
import { createTickTickSync, type TickTickSync } from "./ticktick-sync.js";
import { createTodoTools } from "./todo-tools.js";
import { createMailIntake } from "./mail-intake.js";
import { createMailTriage, type MailTriage } from "./mail-triage.js";
import { brainTokenCheck, ensureBrainToken } from "./brain-token.js";
import { createBatches } from "./batches.js";
import { type Chains, createChains } from "./chains.js";
import { type Clock, type Sleep, systemClock } from "./clock.js";
import { allowEverything, type CommandGate, type CommandService, createCommandService } from "./commands.js";
import type { Config } from "./config.js";
import { type ConversationService, createConversationService, flowFocusNote, storeTopic } from "./conversations.js";
import { type CredentialSource, environmentCredentials, secretValues } from "./credentials.js";
import { type HubDatabase, openDatabase } from "./database.js";
import { lockSettings } from "./irreversible.js";
import { createMemoryService, type MemoryService } from "./memories.js";
import { createTodos, type Todos } from "./todos.js";
import { createTodoReminders } from "./todo-reminders.js";
import { createKeyCache, fetchKeySource, type KeySource } from "./keys.js";
import { type ConfirmationLock, createConfirmationLock } from "./lock.js";
import { localOwnerEmail, loopbackHost, verifyLoopbackOwner } from "./loopback.js";
import { pageFiles } from "./page.js";
import { createPushService, type PushService } from "./push-service.js";
import type { PushWait } from "./push.js";
import { flowRunPayload, lightPayload, questionPayload, schedulePayload, ticketPayload, topicAddress } from "./push-payloads.js";
import { gitHubRelease } from "./release.js";
import { createHubServer, type HubServer, ownerStopReason } from "./server.js";
import { approvalCards, createWaiting, type Waiting } from "./waiting.js";
import { createMachineStore, type MachineStore } from "./machines.js";
import { createRunners, type Runners } from "./runners.js";
import { type Environment, fixedTargets, localTarget, type Target } from "./targets.js";
import { createToolServer } from "./tools.js";
import { commandIssueHost, createIssueFiler, type IssueHost } from "./filing.js";
import { createFollowUps, createFollowUpRecords } from "./follow-ups.js";
import { createTicketService, type TicketEnd, type TicketService, type TicketWork } from "./tickets.js";
import { createStartDefaults, type StartDefaults, type SubscriptionAdjustment } from "./defaults.js";
import { createWorkService, deliveredText, type WorkService } from "./work.js";
import { createTicketFiles } from "./files.js";
import { createTaskTransfer } from "./transfer.js";
import { type ArticleWait, isAgentWringWriting } from "./agent-wring.js";
import { createTaskTickets, type LocalInstallation, type TaskTickets } from "./task-tickets.js";
import { createWorkerQuestions } from "./worker-questions.js";
import { createSchedules, type Schedules } from "./schedules.js";
import { type AttachmentStore, attachmentsFolder, createAttachmentStore } from "./attachments.js";
import { createGitHubApi, type Fetch } from "./github-api.js";
import { type GeneratedText, type Ticket, ticketReference } from "@super-agent2/protocol";
import { createVerification, type MergedPart, type Ticker, type VerificationService } from "./verification.js";
import { createFailureLoop, type FailureLoop } from "./failure-loop.js";
import { createDecisionReviews, type DecisionReviews } from "./reviews.js";
import type { AccessServiceTokens } from "./cloudflare.js";
import { createMachineAdmin, type MachineAdmin } from "./machine-admin.js";
import { createRepositoryDiscovery } from "./repository-discovery.js";
import { createFlowProjects, type FlowProjects } from "./flow-projects.js";
import { createFlows, type Flows } from "./flows.js";
import { handOffLark } from "./flow-lark.js";
import { createFlowProposals, type FlowProposals } from "./flow-proposals.js";
import { createModuleLibrary, type ModuleForge, type ModuleLibrary } from "./module-library.js";
import { createFlowRuns, type FlowRuns } from "./flow-runs.js";
import { createFlowTriggers, type FlowTriggers } from "./flow-triggers.js";
import { createRefusalNotices } from "./work-refusals.js";
import { FlowRefused } from "./flows.js";
import { ScheduleRefused } from "./schedules.js";
import { randomUUID as newId } from "node:crypto";
import { createProjectRepositories, type ProjectRepositories } from "./project-repositories.js";
import { createRepositoryAccounts, type RepositoryAccounts } from "./repositories.js";
import { contributorOccupant, createContributorWaves } from "./contributor.js";
import { describeMove, type RepositoryMove } from "./repository-moves.js";
import { createLocalProjects, declaredOn, lastDeclared, type LocalProjects, projectOutputPath, projectWatchPath } from "./local-projects.js";
import { bgeSmallZh, modelScorer } from "@super-agent2/routing";
import type { ModelLoader } from "./topic-routing.js";
import { createSettings, type Settings } from "./settings.js";
import { createInbox } from "./inbox.js";
import { createTransferTools } from "./transfer-tools.js";
import { scheduleBackups } from "./backups.js";
import { createHealthNotices } from "./health-notices.js";
import { createStorageUpkeep, reclaimSpace } from "./storage-upkeep.js";
import { createTopicTidy } from "./topic-tidy.js";
import { createWorkRequestServer } from "./work-requests.js";
import { createApprovals } from "./approvals.js";
import { createLocalProjectAdoptions, type LocalProjectAdoptions } from "./local-project-adoptions.js";

export interface HubOptions {
  readonly builtInRunner?: string;
  readonly commandShell?: { readonly powerShell?: string };
  readonly config: Config;
  readonly localInstallation?: LocalInstallation;
  readonly appGateway?: AppGateway;
  readonly mailPollTicker?: Ticker;
  readonly mailTriageTicker?: Ticker;
  readonly mailFilter?: MailFilter;
  readonly keySource?: KeySource;
  readonly clock?: Clock;
  readonly environment?: Environment;
  readonly targets?: readonly Target[];
  readonly credentials?: CredentialSource;
  readonly gate?: CommandGate;
  readonly pushFetch?: typeof fetch;
  readonly pushWait?: PushWait;
  readonly machinePollMilliseconds?: number;
  readonly heartbeatMilliseconds?: number;
  readonly issueHost?: IssueHost;
  readonly ticketWork?: TicketWork;
  readonly adjustSubscriptions?: SubscriptionAdjustment;
  readonly forgeFetch?: Fetch;
  readonly moduleForge?: (library: string) => ModuleForge | string;
  readonly gitHubBase?: string;
  readonly verificationTicker?: Ticker;
  readonly workTicker?: Ticker;
  readonly workSchedule?: (drain: () => void) => void;
  readonly articleWait?: ArticleWait;
  readonly scheduleTicker?: Ticker;
  readonly todoReminderTicker?: Ticker;
  readonly tickTickTicker?: Ticker;
  readonly peerRetryTicker?: Ticker;
  readonly tickTickGateway?: TickTickGateway;
  readonly healthTicker?: Ticker;
  readonly topicTidyTicker?: Ticker;
  readonly storageTicker?: Ticker;
  readonly verificationPollMilliseconds?: number;
  readonly serviceTokens?: AccessServiceTokens;
  readonly inboxServiceTokens?: AccessServiceTokens;
  readonly report?: (line: string) => void;
  readonly routingModel?: ModelLoader;
  readonly routingSleep?: Sleep;
}

export function scheduleWorkDrain(drain: () => void): void {
  setImmediate(drain);
}

const accessCheckMilliseconds = 60 * 60 * 1000;
const repositoryRefreshMilliseconds = 60 * 60 * 1000;

export function defaultTargets(environment: Environment, commandShell?: HubOptions["commandShell"]): Target[] {
  return [localTarget({ environment, ...commandShell })];
}

export interface Hub {
  readonly database: HubDatabase;
  readonly commands: CommandService;
  readonly conversations: ConversationService;
  readonly lock: ConfirmationLock | undefined;
  readonly waiting: Waiting;
  readonly push: PushService | undefined;
  readonly machines: MachineStore;
  readonly runners: Runners;
  readonly tickets: TicketService;
  readonly chains: Chains;
  readonly defaults: StartDefaults;
  readonly work: WorkService | undefined;
  readonly verification: VerificationService;
  readonly loop: FailureLoop;
  readonly reviews: DecisionReviews;
  readonly taskTickets: TaskTickets;
  readonly schedules: Schedules;
  readonly memories: MemoryService;
  readonly todos: Todos;
  readonly admin: MachineAdmin;
  readonly repositories: RepositoryAccounts;
  readonly flowProjects: FlowProjects;
  readonly flows: Flows;
  readonly flowRuns: FlowRuns;
  readonly flowProposals: FlowProposals;
  readonly modules: ModuleLibrary;
  readonly flowTriggers: FlowTriggers;
  readonly flowAction: (flow: string, action: FlowTriggerAction) => boolean;
  readonly projectRepositories: ProjectRepositories;
  readonly localProjects: LocalProjects;
  readonly settings: Settings;
  readonly attachments: AttachmentStore;
  readonly address: AddressInfo;
  readonly server: Server;
  readonly workRequestAddress?: AddressInfo;
  close(): Promise<void>;
}

export async function startHub(options: HubOptions): Promise<Hub> {
  const clock = options.clock ?? systemClock;
  const { config } = options;
  const loopback = config.accessTeam === undefined;
  const ownerEmail = loopback ? localOwnerEmail : config.ownerEmail;
  const host = loopback ? loopbackHost(config.host) : config.host;
  if (host === undefined) throw new Error("The hub must bind to a loopback address when Access is not configured");
  if (!loopback && config.outboundPeer !== undefined) throw new Error("The outbound peer link requires a loopback hub");
  const environment = options.environment ?? process.env;
  const appGateway = options.appGateway ?? (config.appGateway ? new AppGateway({
    cwd: config.dataDir,
    environment,
    report: options.report ?? ((line) => process.stderr.write(`${line}\n`)),
  }) : undefined);
  const mailEnabled = appGateway !== undefined && (config.mailIntake ?? (config.appGateway === true));
  const extraMcp = extraMcpFromEnvironment(environment);
  const features = configuredFeatures({ config, environment, appGateway: appGateway !== undefined, mailIntake: mailEnabled, inboxSources: options.inboxServiceTokens !== undefined, extraMcp });
  const { enabled } = features;
  const database = openDatabase({ dataDir: config.dataDir, clock, ...(config.ticketTimeZone === undefined ? {} : { ticketTimeZone: config.ticketTimeZone }) });
  reclaimSpace(database, options.report ?? ((line) => process.stderr.write(`${line}\n`)));
  const accessVerifier = config.accessTeam === undefined ? undefined : (team => {
    const keys = createKeyCache({ source: options.keySource ?? fetchKeySource(team), clock });
    return (audience: string | undefined) => audience === undefined ? undefined : createAccessVerifier({ team, audience, keys, clock });
  })(config.accessTeam);
  const verify = accessVerifier?.(config.accessAudience) ?? verifyLoopbackOwner;
  const verifyRunner = accessVerifier?.(config.accessRunnerAudience);
  const verifyInbox = accessVerifier?.(config.accessInboxAudience);
  const verifyMcp = accessVerifier?.(config.accessMcpAudience);
  const verifyPeer = accessVerifier?.(config.accessPeerAudience);
  const peerStore = verifyPeer === undefined ? undefined : createPeerStore(database);
  const nas = config.outboundPeer === undefined ? undefined : nasPeer(config.outboundPeer.hub, config.outboundPeer.clientId);
  const flowPeers = () => nas !== undefined ? [nas] : (peerStore?.list() ?? []).map(({ name, clientId }) => ({ name, id: clientId }));
  let peerFlows: PeerFlows;
  const peerReport = options.report ?? ((line: string) => { process.stderr.write(`${line}\n`); });
  const peerQueue = nas === undefined && peerStore === undefined ? undefined
    : createPeerQueue(database, () => flowPeers().map(({ id }) => id), {
      clock,
      delivered: (target, payload) => peerFlows.delivered(target, payload),
      refused: (target, payload, reason) => {
        if (payload.kind === "flow-copy") return peerFlows.refused(target, payload, reason);
        if (payload.kind === "handoff") return peerHandoffs?.receive({ id: target, name: "" }, { kind: "handoff-reply", handoff: payload.handoff, accepted: false, reason });
        const peer = flowPeers().find(({ id }) => id === target)?.name ?? "";
        const message = messages[`peer.message.${payload.kind}`] ?? payload.kind;
        return () => conversations.systemNotice(text("notice.peerRefused", { peer, message, reason }));
      },
      report: peerReport,
      secrets: () => peerSecrets(),
    });
  let peerSecrets: () => readonly string[] = () => [];
  let peerExchange: PeerExchange | undefined;
  let peerUpdates: PeerUpdates | undefined;
  let peerHandoffs: PeerHandoffs | undefined;
  const localUpdates = options.localInstallation?.repository.toLowerCase() === sharedUpdateRepository;
  const updateVersion = localUpdates ? options.localInstallation?.commit
    : config.sourceRepository?.toLowerCase() === sharedUpdateRepository ? config.version : undefined;
  let closePeer: (() => void) | undefined;
  let commands: CommandService;
  let conversations: ConversationService;
  let lock: ConfirmationLock | undefined;
  let waiting: Waiting;
  let push: PushService | undefined;
  let todoReminders: ReturnType<typeof createTodoReminders> | undefined;
  let health: ReturnType<typeof createHealthNotices> | undefined;
  let server: HubServer;
  let chains: Chains;
  let schedules: Schedules;
  let storage: ReturnType<typeof createStorageUpkeep> | undefined;
  let topicTidy: ReturnType<typeof createTopicTidy> | undefined;
  let mailIntake: ReturnType<typeof createMailIntake> | undefined;
  let mailTriage: MailTriage | undefined;
  let verification: VerificationService;
  let loop: FailureLoop | undefined;
  let reviews: DecisionReviews;
  let taskTickets: TaskTickets;
  let memories: MemoryService;
  let todos: Todos;
  let tickTickSync: TickTickSync | undefined;
  let settings: Settings;
  const machines = createMachineStore(database, clock);
  const localProjects = createLocalProjects(database, clock);
  let adoptions: LocalProjectAdoptions | undefined;
  const projectOrAdoption = (id: string) => localProjects.get(id) ?? adoptions?.project(id);
  const retiredFolders = database.connection.prepare(`
    WITH RECURSIVE folders(id, folder) AS (
      SELECT t.id, coalesce(f.folder, t.id) FROM tickets t
      LEFT JOIN ticket_follow_ups f ON t.id = f.ticket_id
      WHERE NOT EXISTS (SELECT 1 FROM ticket_repairs WHERE ticket_id = t.id)
      UNION ALL
      SELECT r.ticket_id, f.folder FROM ticket_repairs r JOIN folders f ON r.repairs = f.id
    )
    SELECT DISTINCT f.folder FROM folders f JOIN ticket_attempts a ON a.ticket_id = f.id
    WHERE a.machine = ? AND f.folder NOT IN (
      SELECT x.folder FROM folders x JOIN tickets t ON x.id = t.id
      WHERE t.state NOT IN ('merged', 'delivered', 'stopped')
    ) ORDER BY f.folder DESC LIMIT 50000
  `);
  const runners = createRunners({
    machines,
    log: options.report ?? ((line) => process.stderr.write(`${line}\n`)),
    retiredFolders: (name) => retiredFolders.all(name).map((row) => Number(row["folder"])),
    lowSpace: (name, free, threshold) => conversations.systemNotice(text("machine.cleanup.lowNotice", { name, free: `${(free / 2 ** 30).toFixed(1)} GiB`, threshold: `${threshold} GiB` })),
    now: () => clock.now(),
    ...(config.version === undefined ? {} : { version: config.version }),
    ...(options.machinePollMilliseconds === undefined ? {} : { pollMilliseconds: options.machinePollMilliseconds }),
  });
  const allowances = createAllowanceMonitor({
    database, clock, runners, readers: hubReaders(clock, appGateway, environment.DEEPSEEK_API_KEY),
    changed: () => defaults.changed(),
  });
  const defaults = createStartDefaults({
    allowances,
    database,
    clock,
    statuses: () => runners.statuses(),
    ...(config.deepseekLowBalance === undefined ? {} : { lowBalance: config.deepseekLowBalance }),
    providerOrder: () => settings?.workerOrder(),
    localProject: projectOrAdoption,
    recheck: (machine) => runners.recheckPrograms(machine),
    ...(options.adjustSubscriptions === undefined ? {} : { adjust: options.adjustSubscriptions }),
  });
  runners.subscribe(() => defaults.changed());
  const setRunnerProjects = () => runners.setLocalProjects((machine) => [...localProjectTargets(localProjects.list(), machine), ...(adoptions?.targets(machine) ?? [])]);
  setRunnerProjects();
  let work: WorkService | undefined;
  const ticketWork: TicketWork = options.ticketWork ?? {
    begin: (ticket) => work?.begin(ticket),
    stop: (ticket) => work?.stop(ticket),
    reassign: (ticket) => work?.reassign(ticket),
  };
  const ticketEnded = (ticket: Ticket, end: TicketEnd) => {
    if (push === undefined || ticket.joinedInto !== null || end === "stopped" && ticket.stopReason?.en === ownerStopReason.en) return;
    if (ticket.directDelivery === undefined) {
      push.notify("tickets", ticketPayload(ticket, end));
      return;
    }
    const flow = flowRuns.flowOf(ticket.id);
    if (end !== "stopped" || flow === undefined && ticket.scheduleRun === undefined) return;
    const body = text("push.run.stopped", { reason: ticket.stopReason?.zh ?? text("notice.lightTaskStopped") });
    const topic = ticket.conversation === null ? undefined : conversations.get(ticket.conversation);
    if (flow !== undefined) {
      const notice = flowRuns.failureNotice(ticket.id);
      push.notify("schedules", flowRunPayload(flows.get(flow)?.title ?? ticket.title.zh, notice === null ? body : `${notice}${body}`, flow, ticket.id));
    } else if (topic !== undefined) push.notify("schedules", lightPayload(ticket, body, topicAddress(topic, `light-ended-${ticket.id}`)));
  };
  const tickets = createTicketService({
    database, clock, machines: () => runners.statuses(), work: ticketWork, topicChanged: (id) => conversations.announce(id), entryChanged: (id) => conversations.announceEntry(id),
    ended: (ticket, end) => ticketEnded(ticket, end),
    endedDetail: (ticket) => flowRuns.endedDetail(ticket),
    worked: (repository) => workStarted(repository),
  });
  adoptions = createLocalProjectAdoptions({
    database, clock, tickets, localProjects,
    topicFor: (project, name, turn) => turn?.conversation
      ?? conversations.create(`接管 ${name}`, false, { kind: "repository", repository: project }).id,
    message: (ticket, body, from, turn) => work?.message(ticket, body, from, [], turn) ?? { ok: false },
  });
  const adoptionService = adoptions;
  adoptionService.subscribe(() => {
    setRunnerProjects();
    defaults.changed();
  });
  tickets.subscribe((ticket) => {
    if (adoptionService.forTicket(ticket.id) !== undefined) setRunnerProjects();
  });
  const repositories = createRepositoryAccounts(database, clock, config.sourceRepository);
  const workStarted = (repository: string) => {
    if (repositories.pinForWork(repository)) settingsChanged();
  };
  const accountOf = (repository: string) => repositories.accountOf(repository);
  const contributor = (repository: string) => repositories.isContributor(repository);
  const waves = createContributorWaves(database, clock);
  const followed = (move: RepositoryMove) => {
    settingsChanged();
    for (const topic of move.topics) conversations.announce(topic);
    conversations.systemNotice(describeMove(move));
  };
  const knownProject = (project: string) => isLocalProjectId(project)
    ? localProjects.active(project)?.id
    : repositories.list().find((row) => row.repository.toLowerCase() === project.toLowerCase())?.repository;
  const flowProjects = createFlowProjects(database, knownProject);
  let flowTriggers: FlowTriggers | undefined;
  const flows = createFlows({
    database, clock, owner: ownerEmail, project: knownProject,
    declared: (id) => {
      const found = localProjects.active(id);
      return found === undefined ? undefined : declaredOn(found, runners.statuses());
    },
    describe: (id, confirmed) => {
      if (confirmed === undefined || !isBrainFlow(confirmed.graph)) return { scheduled: false, triggers: flowTriggers?.info(id, confirmed) ?? [] };
      const status = schedules?.status(id);
      return {
        scheduled: true,
        triggers: confirmed.graph.nodes.flatMap((node) => node.kind === "trigger" ? [{ node: node.id, trigger: node.trigger, state: status?.state ?? "paused", nextAt: status?.nextAt ?? null }] : []),
      };
    },
    completion: {
      write: (entry, topic, title, revision, changes, prompt) => conversations.writePromptNotice(entry, topic, text("flows.completionNotice", { title, revision, changes }), prompt, "hub"),
      publish: (entry) => conversations.publishPromptNotice(entry),
    },
    confirmed: (flow, definition, previous) => {
      const paused = schedules?.status(flow.id)?.state === "paused" || flowTriggers?.paused(flow.id) === true;
      const fields = scheduleOfDefinition(definition, flow.project);
      if (fields !== undefined) {
        const followers = previous !== undefined && isBrainFlow(previous.graph) ? [] : flowTriggers?.followers(flow.id) ?? [];
        if (followers.length > 0) {
          const message = `The brain cannot run this flow while other flows start after it: ${followers.map((title) => JSON.stringify(title)).join(", ")}. Change their triggers first.`;
          throw new FlowRefused(message, "invalid", [{ rule: "brain-flow", message }]);
        }
        const existed = schedules.exists(flow.id);
        try {
          schedules.apply(flow.id, fields, flow.topic, paused);
        } catch (error) {
          if (error instanceof ScheduleRefused) throw new FlowRefused(error.message, "invalid", [{ rule: "brain-flow", message: error.message }]);
          throw error;
        }
        flowTriggers?.clear(flow.id);
        if (flow.topic !== null) {
          const notice = newId();
          conversations.writePromptNotice(notice, flow.topic, text(existed ? "schedule.notice.revised" : "schedule.notice.confirmed", { title: fields.title }));
          queueMicrotask(() => conversations.publishPromptNotice(notice));
        }
      } else {
        schedules?.remove(flow.id);
        flowTriggers?.sync(flow.id, definition, { previous, paused });
      }
      queueMicrotask(() => schedules?.changed());
    },
    unlink: (id) => peerFlows.unlink(id),
    deactivate: (id) => {
      schedules?.remove(id);
      flowTriggers?.clear(id);
      queueMicrotask(() => schedules?.changed());
    },
    problems: (definition) => moduleLibrary?.problems(definition) ?? [],
    topic: (title, project) => {
      const id = storeTopic(database, clock.now(), title, { repository: project });
      if (project !== null && repositories.pinForWork(project)) queueMicrotask(() => settingsChanged());
      queueMicrotask(() => conversations?.announce(id));
      return id;
    },
  });
  let flowProposals: FlowProposals | undefined;
  let moduleLibrary: ModuleLibrary | undefined;
  const flowRuns = createFlowRuns({
    database, clock, flows, tickets, machines: () => runners.statuses(),
    history: (flow) => flowProposals?.history(flow) ?? "{}",
    modules: (definition) => moduleLibrary?.bundles(definition) ?? [],
    outputPath: (project, workstream, path) => {
      const found = localProjects.active(project);
      return projectOutputPath(found === undefined ? undefined : lastDeclared(found, runners.statuses()), workstream, path);
    },
    message: (ticket, body, turn) => {
      const outcome = work?.message(ticket, body, "owner", [], turn);
      return outcome === undefined ? { ok: false, reason: "No worker can be reached." } : outcome.ok ? { ok: true } : { ok: false, reason: outcome.reason };
    },
  });
  flowProposals = createFlowProposals({ database, clock, flows, runs: flowRuns, tickets });
  const proposals = flowProposals;
  flowTriggers = createFlowTriggers({
    database, clock, runs: () => flowRuns, definition: (id) => flows.confirmed(id)?.definition,
    latest: (id) => {
      const found = flows.get(id);
      return found === undefined ? undefined : flows.revision(id, found.confirmedRevision ?? found.latestRevision)?.definition;
    },
    notice: (flow, notice) => {
      const found = flows.get(flow);
      if (found === undefined || conversations === undefined) return;
      const id = newId();
      conversations.writePromptNotice(id, flows.topicOf(flow), notice.kind !== "refused"
        ? text(`flows.trigger.${notice.kind}`, { flow: found.title, trigger: notice.trigger })
        : text("flows.trigger.refused", { flow: found.title, trigger: notice.trigger, reason: notice.reason }));
      conversations.publishPromptNotice(id);
    },
    changed: (flow) => flows.announce(flow),
    projectOf: (flow) => flows.get(flow)?.project,
    workstreamOf: (flow) => flows.confirmed(flow)?.definition.workstream,
    watchPath: (project, workstream, source, path) => {
      const found = localProjects.active(project);
      const declared = found === undefined ? undefined : localProjects.lastDeclared(found, runners.statuses());
      return projectWatchPath(declared, workstream, source, path);
    },
    projectPath: (project) => localProjects.active(project)?.path,
    watchesChanged: () => runners.flowWatchesChanged(),
    ticker: options.scheduleTicker,
    report: options.report ?? ((line) => process.stderr.write(`${line}\n`)),
  });
  const triggers = flowTriggers;
  runners.setFlowWatches(
    (machine) => {
      const allowed = new Set(localProjectTargets(localProjects.list(), machine).map((target) => target.id));
      return triggers.watches(allowed);
    },
    (_machine, arrival) => triggers.arrive(arrival),
  );
  const flowAction = (flow: string, action: FlowTriggerAction): boolean => {
    if (flows.get(flow) === undefined) return false;
    if (action === "resume" && flows.resumePeerTriggers(flow)) return true;
    if (schedules?.exists(flow) === true) {
      schedules.change(flow, action);
      if (action === "delete") flows.remove(flow);
      else flows.announce(flow);
      return true;
    }
    if (action === "delete") return flows.remove(flow);
    triggers.change(flow, action);
    return true;
  };
  let settingsChanged = () => undefined as void;
  let tellOwner: (notice: string, prompt: string) => void = () => undefined;
  const admin = createMachineAdmin({
    clock,
    machines,
    revoke: (name) => {
      runners.revoke(name);
    },
    tokens: options.serviceTokens,
    version: config.version !== undefined && config.sourceRepository !== undefined ? config.version : undefined,
    report: options.report ?? ((line) => process.stderr.write(`${line}\n`)),
    changed: () => { conversations.refreshMachines(); settingsChanged(); },
    tell: (notice, prompt) => tellOwner(notice, prompt),
  });
  const files = createTicketFiles(database);
  const storeTaskTransfer = createTaskTransfer(database);
  const workerQuestions = createWorkerQuestions(database);
  const attachments = createAttachmentStore(database, clock, config.attachmentsDir ?? attachmentsFolder(config.dataDir));
  const credentials = options.credentials ?? environmentCredentials(environment);
  const projectRepositories = createProjectRepositories({ repositories, credentials, fetch: options.forgeFetch ?? fetch, base: options.gitHubBase });
  moduleLibrary = createModuleLibrary({
    database, clock, flows,
    forge: options.moduleForge ?? ((library) => {
      const account = repositories.accountOf(library);
      const found = credentials(account);
      if (!found.ok) return found.reason;
      const token = found.credentials.GITHUB_TOKEN ?? found.credentials.GH_TOKEN;
      if (token === undefined || token === "") return `There is no GitHub token for ${account}.`;
      return createGitHubApi({ fetch: options.forgeFetch ?? fetch, token, ...(options.gitHubBase === undefined ? {} : { base: options.gitHubBase }) });
    }),
    created: (library) => repositories.link(library, repositories.accountOf(library)),
  });
  const modules = moduleLibrary;
  const repositoryDiscovery = createRepositoryDiscovery({
    repositories,
    credentials,
    clock,
    fetch: options.forgeFetch ?? fetch,
    ...(options.gitHubBase === undefined ? {} : { base: options.gitHubBase }),
    changed: () => settingsChanged(),
    report: options.report ?? ((line) => process.stderr.write(`${line}\n`)),
    moved: followed,
  });
  const targets = fixedTargets(options.targets ?? defaultTargets(environment, options.commandShell));
  try {
    const brainSecret = ensureBrainToken(config.brainTokenFile);
    const brainToken = brainTokenCheck(brainSecret);
    const vapidKey = config.vapid?.privateKey;
    const secrets = () => secretValues(environment, [
      ...extraMcp.brain.map((server) => server.token), ...extraMcp.workers.map((server) => server.token),
      brainSecret, ...(vapidKey === undefined ? [] : [vapidKey]),
      ...(config.outboundPeer === undefined ? [] : [config.outboundPeer.token, config.outboundPeer.clientSecret]),
    ]);
    peerSecrets = secrets;
    peerFlows = createPeerFlows(database, clock, flows, peerQueue, flowPeers, secrets);
    memories = createMemoryService({ database, clock, secrets, ...(peerQueue === undefined ? {} : { peerQueue, proposePrinciples: nas !== undefined }) });
    peerExchange = peerQueue === undefined ? undefined : {
      queue: peerQueue,
      receive: (source, payload) => {
        if (payload.kind === "flow-copy" || payload.kind === "flow-unlink" || payload.kind === "flow-pull") return peerFlows.receive(source, payload);
        if (payload.kind === "update") return peerUpdates?.receive(payload.commit);
        if (payload.kind === "handoff" || payload.kind === "handoff-reply") return peerHandoffs?.receive(source, payload);
        if (payload.kind === "principle") {
          return peerStore === undefined ? undefined : receivePrinciple({ database, clock, conversations, source, proposal: payload.text, secrets: secrets() });
        }
        return memories.receivePeer(source, payload);
      },
    };
    lock =
      options.gate === undefined
        ? createConfirmationLock({
            database,
            clock,
            verify,
            ownerEmail,
            settings: lockSettings({ projectFolders: config.projectFolders }),
          })
        : undefined;
    commands = createCommandService({
      database,
      clock,
      targets,
      credentials,
      gate: options.gate ?? lock?.gate ?? allowEverything,
      report: options.report ?? ((line) => process.stderr.write(`${line}\n`)),
    });
    const routingModels = config.routingModels;
    conversations = createConversationService({
      attachments,
      chat: {
        runners, defaults, attachments, builtInRunner: options.builtInRunner,
        memory: () => memories.list().map(({ text }) => text).join("\n"),
        repositories: () => repositories.conversationNames(),
      },
      extraMcp: extraMcp.brain,
      mailReviewEnabled: mailEnabled,
      dismissWorkerQuestion: (card) => {
        const ticket = workerQuestions.dismiss(card);
        return ticket === undefined ? undefined : work?.queueWorkerAnswer(ticket,
          "The owner dismissed this question without answering. Continue with your best judgment and record the choice as a decision.");
      },
      queueWorkerAnswer: (topic, card, owner, text) => {
        const ticket = workerQuestions.forCard(topic, card, owner);
        return ticket === undefined ? undefined : work?.queueWorkerAnswer(ticket, text);
      },
      workerQuestionContext: (topic, message) => workerQuestions.context(topic, message),
      flowFocusNote: (focus) => {
        const found = focus.flow === null ? undefined : flows.get(focus.flow);
        if (found === undefined) return flowFocusNote({ flow: null });
        return `[hub] The owner sent this from the 流程 page while looking at the flow ${JSON.stringify(found.title)} (ID ${found.id}, latest revision ${found.latestRevision}). read_flow and propose_flow_revision without a flow ID use this flow in this turn.`;
      },
      asked: (topic, entry, questions) => push?.notify("questions", questionPayload(questions[0]?.prompt ?? text("push.question.title"), topic, entry)),
      startCards: () => chains?.cards() ?? [],
      hold: (command) => lock?.get(command),
      worked: workStarted,
      database, clock, commands, tickets, memory: memories, archiveMilliseconds: config.topicArchiveMilliseconds, order: () => settings?.brainOrder(), brainDefaults: () => settings?.brainDefaults() ?? [],
      routing: {
        primary: config.routingPrimary,
        model: options.routingModel ?? (routingModels === undefined ? undefined : () => modelScorer(bgeSmallZh, { directory: routingModels, offline: true })),
        sleep: options.routingSleep,
        report: options.report ?? ((line) => process.stderr.write(`${line}
`)),
      },
    });
    conversations.subscribe((event) => {
      if (event.type === "turn" && event.turn.state !== "running") flows.completionTurnEnded(event.turn.id);
    });
    todos = createTodos(database, clock, conversations);
    const told = conversations;
    const modelDiscovery = createModelDiscovery(database, defaults, (notice, prompt) => told.tell(null, notice, prompt));
    modelDiscovery.scan(runners.statuses());
    runners.subscribe(() => modelDiscovery.scan(runners.statuses()));
    tellOwner = (notice, prompt) => {
      told.tell(null, notice, prompt);
    };
    if (options.ticketWork === undefined) {
      work = createWorkService({
        budget: told.budget,
        database,
        clock,
        tickets,
        runners,
        credentials,
        verifiesHead: (repository) => verification?.verifiesHead(repository) ?? Promise.resolve(false),
        extraMcp: extraMcp.workers,
        files,
        attachments,
        defaults,
        localProject: projectOrAdoption,
        adoption: (ticket) => adoptionService.forTicket(ticket),
        adoptionEvent: (ticket, _attempt, event) => {
          if (event.kind === "adoption.adopted") {
            return () => {
              try {
                adoptionService.adopted(ticket);
              } catch (error) {
                (options.report ?? ((line: string) => process.stderr.write(`${line}
`)))(`Could not register the adopted project ${event.project}: ${error instanceof Error ? error.message : String(error)}`);
              }
            };
          }
          const topic = ticket.conversation;
          if (topic === null) return undefined;
          const notice = `adoption-plan-${event.id}`;
          conversations.writePromptNotice(notice, topic, text("adoption.planNotice", { reference: ticketReference(ticket), files: event.counts.files, deleted: event.counts.deleted }));
          return () => conversations.publishPromptNotice(notice);
        },
        ...(options.workTicker === undefined ? {} : { ticker: options.workTicker }),
        ...(config.workerSilenceMinutes === undefined ? {} : { silenceMinutes: config.workerSilenceMinutes }),
        ...(options.localInstallation === undefined ? {} : { pauseLocalWork: () => taskTickets?.pausesLocalWork() === true }),
        schedule: options.workSchedule ?? scheduleWorkDrain,
        ...(options.articleWait === undefined ? {} : { articleWait: options.articleWait }),
        log: options.report ?? ((line) => process.stderr.write(`${line}\n`)),
        tell: told.tell,
        deliver: told.deliver,
        workerQuestions,
        announceQuestion: told.announceEntry,
        cleanupFailed: (ticket, machine, event) => {
          if (ticket.conversation === null || ticket.directDelivery !== undefined) return undefined;
          const notice = `cleanup-failed-${ticket.id}-${machine}`;
          conversations.writePromptNotice(notice, ticket.conversation, text("notice.cleanupFailed", { ticket: ticket.code, machine, path: event.path }));
          return () => conversations.publishPromptNotice(notice);
        },
        larkOutput: (ticket, node, body) => handOffLark(ticket, node, body, flowRuns.plan(ticket), environment.HUB_LARK_INBOX, environment.HUB_PUBLIC_URL),
        flowPlan: (ticket) => flowRuns.plan(ticket),
        projectEdits: (ticket) => proposals.edits(ticket),
        flowEvent: (ticket, attempt, event) => {
          const flow = flowRuns.flowOf(ticket.id);
          if (flow === undefined) return undefined;
          const topic = ticket.conversation;
          let notice: string | undefined;
          if (event.kind === "flow.approval" && topic !== null) {
            notice = `flow-approval-${event.id}`;
            const title = flows.get(flow)?.title ?? "";
            conversations.writePromptNotice(notice, topic, text("flows.run.approvalNotice", { flow: title, node: event.title }));
            push?.flow(title, text("flows.run.approvalPush", { node: event.title }), pagePath({ view: "flows", flow }), `flow-approval:${event.id}`);
          }
          if (event.kind === "flow.proposals" && topic !== null && event.proposals.length > 0) {
            notice = `flow-proposals-${ticket.id}-${attempt}`;
            conversations.writePromptNotice(notice, topic, text("flows.proposals.notice", { flow: flows.get(flow)?.title ?? "", count: event.proposals.length }));
          }
          return () => {
            if (notice !== undefined) conversations.publishPromptNotice(notice);
            flows.announce(flow);
          };
        },
        workerQuestion: (ticket, attempt, event) => {
          const topic = ticket.conversation;
          if (topic === null) return undefined;
          const entry = workerQuestions.ask(ticket.id, attempt, event.id, (id) => told.writeWorkerQuestion(topic, id, event.text));
          return entry === undefined ? undefined : () => {
            told.announceEntry(entry);
            const conversation = told.get(topic);
            if (conversation !== undefined) push?.notify("questions", questionPayload(event.text, conversation, entry));
          };
        },
        taskDelivery: (ticket, attempt, event) => {
          if (ticket.conversation === null) throw new Error("A task must have a conversation.");
          const article = isAgentWringWriting(ticket) && event.products !== undefined && event.files.length === event.products.length;
          const flow = flowRuns.flowOf(ticket.id);
          const delivered = event.files;
          const ownerText = article ? null : deliveredText(event, event.textZh === undefined ? "en" : "zh");
          const transfer = delivered.length > 0 || ticket.directDelivery !== "agent_wring" && ownerText !== null && ownerText.trim() !== "";
          if (transfer) {
            storeTaskTransfer(ticket.id, attempt, ticket.title.zh, article ? "" : ownerText ?? event.report.zh, delivered,
              (part) => files.stagedPath(ticket.id, attempt, part), clock.now());
          }
          if (ticket.directDelivery === undefined) return () => { if (transfer) server?.transferChanged(); };
          const flowSuccess = flow !== undefined && event.outcome !== "failed";
          const posted = flowSuccess ? delivered.filter((file) => event.topicFiles?.includes(file.name)) : delivered;
          const postedText = article ? null : flowSuccess ? event.text : deliveredText(event);
          const entry = flowSuccess && postedText === null && posted.length === 0 ? undefined : told.writeDelivery(ticket.conversation, {
            ticket: ticket.id, title: ticket.title, report: article || flowSuccess ? undefined : event.report,
            text: postedText,
            ...(ownerText === null || event.textZh === undefined ? {} : { textZh: ownerText }),
            files: posted.map(({ name, size }) => ({ name, size })), light: true, prompt: "",
          });
          return () => {
            if (entry !== undefined) told.announceEntry(entry);
            if (transfer) server?.transferChanged();
            const topic = ticket.conversation === null ? undefined : told.get(ticket.conversation);
            if (flow !== undefined) push?.notify("schedules", flowRunPayload(flows.get(flow)?.title ?? ticket.title.zh, text("push.run.delivered"), flow, ticket.id));
            else if (topic !== undefined && entry !== undefined) push?.notify(ticket.scheduleRun === undefined ? "lightTasks" : "schedules", lightPayload(ticket, event.textZh === undefined ? event.report.zh : ownerText ?? event.report.zh, topicAddress(topic, entry)));
          };
        },
        report: (report) => loop?.failed(report),
        accountOf,
        contributor,
        waves,
      });
      const settleQuestions = (id: number) => workerQuestions.settle(id, clock.now(), told.announceEntry);
      tickets.subscribe((ticket) => settleQuestions(ticket.id));
      work.subscribe((event) => {
        if (event.event.kind === "message" || event.event.kind === "failed") settleQuestions(event.ticket);
        told.taskProgress(event);
      });
    }
    const forge = (repository: string) => {
      const found = credentials(accountOf(repository));
      if (!found.ok) throw new Error(found.reason);
      const token = found.credentials["GH_TOKEN"];
      if (!token) throw new Error(`No GitHub token for ${repository}`);
      return createGitHubApi({ fetch: options.forgeFetch ?? fetch, token, ...(options.gitHubBase === undefined ? {} : { base: options.gitHubBase }) });
    };
    chains = createChains({
      forge,
      ...(options.ticketWork ? {} : { batches: createBatches({
        database, tickets, clock, contributor, forge,
        deploy: (ticket) => taskTickets.deployBatch(ticket),
        deploymentBlocked: (ticket, reason) => told.tell(ticket.id, text("notice.batchDeploymentBlocked", { ticket: ticket.code }),
          `[hub] Ticket ${ticketReference(ticket)} merged but its automatic deployment could not start. ${reason} The hub will retry. Report the blocker and do not open a duplicate deployment.`),
        retry: (id, note) => work?.again(id, note).ok ?? false,
        tell: told.tell,
        ...(config.workerSilenceMinutes === undefined ? {} : { stallMinutes: config.workerSilenceMinutes }),
        report: options.report ?? ((line) => process.stderr.write(`${line}\n`)),
      }) }),
      database,
      clock,
      tickets,
      verify,
      ownerEmail,
      defaults,
      tell: told.tell,
      work: ticketWork,
      freeSlots: (name) => {
        const slots = runners.report(name)?.slots;
        return slots ? Math.min(slots.free, slots.total - (work?.activeOn(name) ?? 0)) : 0;
      },
      contributor: {
        occupant: (ticket) => ticket.repository !== null && contributor(ticket.repository) ? contributorOccupant(database, ticket) : undefined,
        starting: (ticket) => verification?.contributorStarting(ticket),
      },
    });
    schedules = createSchedules({
      inbox: environment.HUB_LARK_INBOX, publicUrl: environment.HUB_PUBLIC_URL,
      database, clock, conversations, tickets, chains, owner: ownerEmail, ticker: options.scheduleTicker,
      flowRequests: triggers.requestTargets,
      report: options.report ?? ((line) => process.stderr.write(`${line}\n`)),
      finished: (run) => {
        const topic = told.get(run.topic);
        if (topic !== undefined) push?.notify("schedules", schedulePayload(run.title, run.text, topic, run.entry, run.id));
      },
    });
    const worker = work;
    verification = createVerification({
      budget: told.budget,
      batches: chains.batches,
      mergedCommit: (repository, commit) => peerUpdates?.merged(repository, commit),
      database,
      clock,
      tickets,
      runners,
      credentials,
      fetch: options.forgeFetch ?? fetch,
      ...(options.gitHubBase === undefined ? {} : { gitHubBase: options.gitHubBase }),
      ...(options.localInstallation === undefined ? {} : { localInstallation: options.localInstallation }),
      ...(options.verificationTicker === undefined ? {} : { ticker: options.verificationTicker }),
      ...(options.verificationPollMilliseconds === undefined ? {} : { pollMilliseconds: options.verificationPollMilliseconds }),
      tell: told.tell,
      report: (report) => loop?.failed(report),
      accountOf,
      contributor,
      waves,
      moved: (from: string, to: string) => {
        const move = repositories.move(from, to);
        if (move !== undefined) followed(move);
      },
      ...(config.firstPipelineAllowanceMinutes === undefined ? {} : { firstAllowanceMinutes: config.firstPipelineAllowanceMinutes }),
      ...(worker === undefined
        ? {}
        : {
            sendBack: (ticket: number, note: string, reason: GeneratedText) => {
              const outcome = worker.again(ticket, note, reason);
              return outcome.ok ? { ok: true as const } : { ok: false as const, reason: outcome.reason };
            },
            onward: (ticket: number, merged: MergedPart) => {
              const outcome = worker.onward(ticket, merged);
              return outcome.ok ? { ok: true as const } : { ok: false as const, reason: outcome.reason };
            },
            resumeOpenIssues: (ticket: number, note: string) => worker.again(ticket, note),
          }),
    });
    const listed = chains;
    const checked = verification;
    const failures = createFailureLoop({
      budget: told.budget,
      batches: chains.batches,
      tickets,
      work: () => worker,
      verification: () => checked,
      tell: told.tell,
      verify,
      ownerEmail,
    });
    loop = failures;
    reviews = createDecisionReviews({
      tickets,
      tell: told.tell,
    });
    taskTickets = createTaskTickets({
      database,
      tickets,
      machines,
      ...(options.localInstallation === undefined ? {} : {
        localInstallation: options.localInstallation,
        localIdle: () => {
          const slots = runners.report("local")?.slots;
          if (slots === undefined || slots.free !== slots.total || (work?.activeOn("local") ?? 0) > 0) return "busy";
          return commands.hasRunning() ? "commands" : "idle";
        },
      }),
      tell: told.tell,
      attachments,
      credentials,
      fetch: options.forgeFetch ?? fetch,
      ...(options.gitHubBase === undefined ? {} : { gitHubBase: options.gitHubBase }),
      accountOf,
      marked: (ticket, _deployed, notes) => {
        if (notes.length > 0) {
          told.tell(
            ticket.id,
            text("notice.deploymentUnclear", { ticket: ticket.code }),
            [`[hub] Task ticket ${ticketReference(ticket)} (${ticket.title.en}) deployed ${ticket.repository ?? ""}, but not every merged ticket could be checked against what it deployed:`, ...notes, "Those tickets stay unmarked; if they are in fact deployed, record it with report_deployment so what waits for them begins."].join("\n"),
          );
        }
      },
    });
    if (options.localInstallation !== undefined) {
      runners.subscribe(taskTickets.refreshLocal);
      commands.subscribe((event) => {
        if (event.type === "command" && event.command.endedAt !== null) taskTickets.refreshLocal();
      });
    }
    const issueHost = options.issueHost ?? commandIssueHost({ commands });
    peerHandoffs = createPeerHandoffs({
      database, clock, queue: peerQueue ?? { enqueue: () => false }, tickets, host: issueHost, accountOf, conversations, secrets,
      peers: () => nas !== undefined ? [{ name: nas.name, target: nas.id }]
        : peerStore?.list().map(({ name, clientId }) => ({ name, target: clientId })) ?? [],
      configured: (account) => credentials(account).ok,
      report: peerReport,
      ticker: options.peerRetryTicker,
    });
    if (peerQueue !== undefined && updateVersion !== undefined) {
      peerUpdates = createPeerUpdates({
        database, queue: peerQueue, tasks: taskTickets, conversations, running: updateVersion, local: localUpdates,
      });
    }
    const linkedConversations = conversations;
    const syncGateway = options.tickTickGateway ?? (appGateway === undefined ? undefined : createTickTickGateway(appGateway, database.ticketTimeZone));
    if (!loopback && options.localInstallation === undefined && syncGateway !== undefined) {
      tickTickSync = createTickTickSync({
        database, clock, todos, gateway: syncGateway, ticker: options.tickTickTicker,
        changed: () => settingsChanged(),
      });
    }
    settings = createSettings({
      database,
      clock,
      runners,
      admin,
      repositories,
      localProjects: () => localProjects.list(true),
      flowProjects: flowProjects.list,
      conversations: () => linkedConversations,
      defaults,
      credentials,
      features: features.snapshot,
      pushKey: config.vapid?.publicKey,
      tickTickSync: () => tickTickSync?.status(),
      ...(appGateway === undefined ? {} : { appGateway: () => {
        const status = appGateway.status();
        return { ...status, mailboxes: mailIntake?.status() ?? status.mailboxes };
      } }),
    });
    conversations.refreshMachines();
    const current = settings;
    settingsChanged = () => current.changed();
    localProjects.subscribe(() => {
      setRunnerProjects();
      defaults.changed();
      current.changed();
    });
    const approvals = createApprovals(database);
    waiting = createWaiting({
      commands, lock, tickets, starts: () => listed.cards(), stuck: () => failures.cards(), approvals: approvalCards(tickets, approvals),
      project: (command) => conversations.commandProject(command),
      projects: (changed) => conversations.subscribe((event) => {
        if (event.type === "conversation" || (event.type === "entry" && event.entry.kind === "hold")) changed();
      }),
    });
    const refreshed = waiting;
    runners.subscribe(() => refreshed.refresh());
    defaults.subscribe(() => refreshed.refresh());
    push =
      config.vapid === undefined
        ? undefined
        : createPushService({ database, clock, settings: config.vapid, fetch: options.pushFetch ?? fetch, ...(options.pushWait === undefined ? {} : { wait: options.pushWait }), waiting, allowed: (category) => current.pushCategories()[category] });
    if (appGateway !== undefined && mailEnabled) {
      const report = options.report ?? ((line: string) => process.stderr.write(`${line}\n`));
      mailTriage = createMailTriage({ inbox: environment.HUB_LARK_INBOX, database, clock, conversations, push, filter: options.mailFilter ?? codexMailFilter(process.cwd(), environment), memory: () => memories.list().map(({ text }) => text).join("\n"), ticker: options.mailTriageTicker, report });
      mailIntake = createMailIntake({
        database, clock, gateway: appGateway, ownerEmail, ticker: options.mailPollTicker, report,
        writeNotice: mailTriage.writeNotice, changed: () => { settingsChanged(); mailTriage?.pump(); },
      });
    }
    health = createHealthNotices({ database, clock, runners, defaults, conversations, push, ticker: options.healthTicker, report: options.report ?? ((line) => process.stderr.write(`${line}\n`)) });
    server = createHubServer({
      features: enabled,
      ...(options.report === undefined ? {} : { report: options.report }),
      ...(config.converterUrl === undefined ? {} : { converterUrl: config.converterUrl }),
      database,
      commands,
      verify,
      ...(verifyRunner === undefined ? {} : { verifyRunner }),
      ...(verifyInbox === undefined ? {} : { verifyInbox }),
      ...(verifyMcp === undefined ? {} : { verifyMcp }),
      ...(verifyPeer === undefined || peerStore === undefined ? {} : { peer: { verify: verifyPeer, store: peerStore, ...(peerExchange === undefined ? {} : { exchange: peerExchange }) } }),
      ...(loopback ? { loopback } : {}),
      ...(verifyInbox === undefined && verifyMcp === undefined ? {} : { inbox: createInbox({ database, clock, todos, conversations, tokens: options.inboxServiceTokens, push }) }),
      admit: ownerOnly(ownerEmail),
      conversations,
      waiting,
      approvals,
      schedules,
      todos,
      tools: createToolServer({
        localProjects,
        canonicalValues: repositories.canonicalValues,
        ...(peerQueue === undefined || peerHandoffs === undefined ? {} : { handoffs: peerHandoffs }),
        localDeclared: (id) => {
          const project = localProjects.active(id);
          return project === undefined ? undefined : declaredOn(project, runners.statuses());
        },
        commands,
        conversations,
        ...(options.commandShell === undefined ? {} : { commandLocation: options.commandShell.powerShell === undefined ? "the local hub's POSIX shell" : "the local hub's Windows PowerShell" }),
        memories,
        attachments,
        ...(hasTransfer(enabled) ? { transferTools: createTransferTools(database, attachments) } : {}),
        features: enabled,
        todoTools: createTodoTools(database, todos),
        ...(appGateway === undefined ? {} : { appGateway }),
        ...(mailTriage === undefined ? {} : { mailTriage }),
        tickets: {
          tickets,
          files,
          tasks: taskTickets,
          schedules,
          flows,
          flowAction: (flow, action) => flowAction(flow, action),
          filer: createIssueFiler({ host: issueHost, tickets, database, clock, accountOf }),
          followUp: createFollowUps({ records: createFollowUpRecords(database), tickets, credentials, accountOf, fetch: options.forgeFetch ?? fetch, base: options.gitHubBase }),
          chains: chains.arranger,
          ...(chains.batches ? { batches: chains.batches } : {}),
          defaults,
          runners,
          verification,
          loop: failures,
          ...(work === undefined ? {} : { work }),
        },
      }),
      tickets,
      files,
      attachments,
      memories,
      settings,
      ...(tickTickSync === undefined ? {} : { tickTickSync }),
      admin,
      repositories,
      localProjects,
      adoptions: adoptionService,
      refreshRepositories: repositoryDiscovery.refresh,
      flowProjects,
      peerFlows,
      flows,
      flowRuns,
      flowProposals: proposals,
      modules,
      flowAction,
      legacyProposal: (proposal) => {
        const row = database.connection.prepare("SELECT flow FROM schedule_proposal_flows WHERE proposal = ?").get(proposal) as { flow?: unknown } | undefined;
        return typeof row?.flow === "string" ? row.flow : undefined;
      },
      projectRepositories,
      ...(work === undefined ? {} : { work }),
      chains: chains.starter,
      ...(chains.batches ? { batches: chains.batches } : {}),
      loop: failures,
      reviews,
      defaults,
      brainToken,
      runners,
      ...(config.version === undefined ? {} : { version: config.version }),
      ...(config.version === undefined || config.sourceRepository === undefined
        ? {}
        : {
            release: gitHubRelease({
              repository: config.sourceRepository,
              version: config.version,
              credentials,
              accountOf,
              fetch: options.forgeFetch ?? fetch,
              ...(options.gitHubBase === undefined ? {} : { base: options.gitHubBase }),
            }),
          }),
      ...(options.heartbeatMilliseconds === undefined ? {} : { heartbeatMilliseconds: options.heartbeatMilliseconds }),
      ...(push === undefined ? {} : { push }),
      ...(lock === undefined ? {} : { lock }),
      ...(config.pageDir === undefined ? {} : { page: pageFiles(config.pageDir) }),
    });
  } catch (error) {
    closePeer?.();
    topicTidy?.close();
    health?.close();
    allowances.close();
    runners.close();
    database.close();
    throw error;
  }
  let address: AddressInfo | undefined;
  let closeWorkRequests: (() => Promise<void>) | undefined;
  try {
    const failures = loop;
    if (failures === undefined) {
      throw new Error("The failure loop was not created");
    }
    work?.resume();
    address = await server.listen(config.port, host);
    if (config.outboundPeer !== undefined) closePeer = connectToPeer(config.outboundPeer, address, undefined, peerExchange);
    let workRequestAddress: AddressInfo | undefined;
    if (config.workRequests !== undefined) {
      const { port, directory } = config.workRequests;
      const scheduled = schedules;
      const refused = createRefusalNotices({ database, clock, flows, conversations });
      const workRequests = createWorkRequestServer(directory, {
        requestWork: (source, key, body) => {
          const result = scheduled.requestWork(source, key, body);
          if ("error" in result && result.error === "no_active_schedule") refused(source);
          return result;
        },
      }, options.report ?? ((line) => process.stderr.write(`${line}\n`)));
      workRequestAddress = await workRequests.listen(port, host);
      closeWorkRequests = workRequests.close;
    }
    chains.resume();
    verification.resume();
    taskTickets.resume();
    peerUpdates?.resume();
    peerHandoffs?.resume();
    schedules.resume();
    triggers.resume();
    if (push !== undefined) todoReminders = createTodoReminders({
      database, clock, push, settings: settings.todoReminders, ticker: options.todoReminderTicker,
      report: options.report ?? ((line) => process.stderr.write(`${line}\n`)),
    });
    topicTidy = createTopicTidy({ database, clock, conversations, time: config.topicTidyTime, enabled: config.topicTidyEnabled,
      ticker: options.topicTidyTicker, report: options.report ?? ((line) => process.stderr.write(`${line}\n`)) });
    const runningTurn = database.connection.prepare("SELECT 1 FROM turns WHERE state = 'running' LIMIT 1");
    storage = createStorageUpkeep({
      database, clock, ticker: options.storageTicker,
      idle: () => !commands.hasRunning() && runningTurn.get() === undefined,
      report: options.report ?? ((line) => process.stderr.write(`${line}\n`)),
    });
    const warn = () => {
      try {
        admin.warnExpiring();
      } catch (error) {
        (options.report ?? ((line: string) => process.stderr.write(`${line}
`)))(`Checking the machines' access tokens failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    };
    warn();
    const accessCheck = setInterval(warn, accessCheckMilliseconds);
    accessCheck.unref();
    const sweepRepositories = () => {
      if (repositories.sweepInactive() > 0) settingsChanged();
    };
    sweepRepositories();
    const repositorySweep = setInterval(sweepRepositories, 15 * 60_000);
    repositorySweep.unref();
    void repositoryDiscovery.refresh();
    const repositoryRefresh = setInterval(() => void repositoryDiscovery.refresh(), repositoryRefreshMilliseconds);
    repositoryRefresh.unref();
    mailTriage?.start();
    appGateway?.start(() => {
      settingsChanged();
      tickTickSync?.poll();
      void mailIntake?.poll().catch(() => options.report?.("Mail intake: storage failure"));
    });
    mailIntake?.start();
    const stopBackups = config.backupDir === undefined ? undefined : scheduleBackups(
      { data: config.dataDir, attachments: config.attachmentsDir ?? attachmentsFolder(config.dataDir), destination: config.backupDir },
      () => clock.now(),
      options.report ?? ((line) => process.stderr.write(`${line}\n`)),
      () => {
        const message = text("notice.backupFailed");
        const result = conversations.writeHealthNotice(message);
        conversations.publishHealthNotice(result);
        if (result.topics[0] !== undefined) push?.health(message, result.topics[0], "backup", result.entries[0]);
      },
    );
    return {
      database,
      commands,
      conversations,
      lock,
      waiting,
      push,
      machines,
      runners,
      tickets,
      chains,
      defaults,
      work,
      verification,
      loop: failures,
      reviews,
      taskTickets,
      schedules,
      memories,
      todos,
      admin,
      repositories,
      flowProjects,
      flows,
      flowRuns,
      flowProposals: proposals,
      modules,
      flowTriggers: triggers,
      flowAction,
      projectRepositories,
      localProjects,
      settings,
      attachments,
      address,
      server: server.server,
      ...(workRequestAddress === undefined ? {} : { workRequestAddress }),
      close: async () => {
        const pendingBackup = stopBackups?.();
        peerHandoffs?.close();
        taskTickets.close();
        const pendingCommands = commands.close();
        const pendingSync = tickTickSync?.close();
        const pendingReminders = todoReminders?.close();
        const pendingStorage = storage?.close();
        topicTidy?.close();
        mailIntake?.close();
        mailTriage?.close();
        health?.close();
        clearInterval(accessCheck);
        clearInterval(repositoryRefresh);
        clearInterval(repositorySweep);
        schedules.close();
        triggers.close();
        repositoryDiscovery.close();
        settings.close();
        allowances.close();
        try {
          await appGateway?.close();
          await pendingSync;
          await mailIntake?.idle();
          runners.close();
          closePeer?.();
          await Promise.all([server.close(), closeWorkRequests?.()]);
        } finally {
          peerUpdates?.close();
          await pendingCommands;
          await peerHandoffs?.idle();
          await taskTickets.idle();
          failures.close();
          verification.close();
          await verification.idle();
          work?.close();
          chains.close();
          await chains.idle();
          waiting.close();
          await pendingReminders;
          await pendingStorage;
          await pendingBackup;
          await push?.close();
          conversations.close();
          database.close();
        }
      },
    };
  } catch (error) {
    peerHandoffs?.close();
    taskTickets.close();
    const pendingCommands = commands.close();
    const pendingSync = tickTickSync?.close();
    const pendingReminders = todoReminders?.close();
    const pendingStorage = storage?.close();
    closePeer?.();
    topicTidy?.close();
    mailIntake?.close();
    mailTriage?.close();
    health?.close();
    allowances.close();
    runners.close();
    schedules?.close();
    await appGateway?.close();
    await pendingSync;
    await mailIntake?.idle();
    await Promise.allSettled([address === undefined ? undefined : server.close(), closeWorkRequests?.()]);
    peerUpdates?.close();
    await pendingCommands;
    await peerHandoffs?.idle();
    await taskTickets.idle();
    verification.close();
    await verification.idle();
    work?.close();
    chains.close();
    waiting.close();
    await pendingReminders;
    await pendingStorage;
    await push?.close();
    conversations.close();
    database.close();
    throw error;
  }
}
