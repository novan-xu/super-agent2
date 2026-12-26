import { PeerRelay, type PeerRelayOptions } from "./peer-relay.js";
import { peerSocketPath, peerWatchInterval, remotePageAsset, watchPeer } from "./peer-wire.js";
import { renderHtml } from "./html-render.js";
import { Previews, previewFile } from "./previews.js";
import { join } from "node:path";
import { sendFile } from "./file-response.js";
import { createTopicListRevisions, revised } from "./revisions.js";
import { serveTransfer } from "./transfer.js";
import { hasTransfer, type HubFeature } from "@super-agent2/protocol";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { type Duplex, Readable } from "node:stream";
import {
  peerLinkPath,
  remotePath,
  pageBuild,
  remotePeerRoute,
  remotePeerPrefix,
  allowancePrograms,
  BrainMessage,
  brainLinkPath,
  ChainStart,
  brainToolsPath,
  ClientMessage,
  conversationHeader,
  turnHeader,
  ConversationId,
  StreamPreviewRequest,
  streamLargestPage,
  streamPageSize,
  streamPath,
  streamPreviewPath,
  summarizeTool,
  topicInScope,
  TopicScope,
  HoldDecision,
  type Identity,
  type ServerMessage,
  attachmentsPath,
  historyLargestPage,
  historyPageSize,
  historyQueryLength,
  largestMessageBytes,
  MemoryText,
  MemoryScope,
  positionOfCursor,
  protocolVersion,
  releaseVersionHeader,
  ProjectName,
  runnerInstallPath,
  runnerLinkPath,
  runnerReleasePath,
  RunnerToHub,
  runnerTokenHeader,
  type FlowTriggerAction,
} from "@super-agent2/protocol";
import { WebSocketServer, type WebSocket } from "ws";
import { z } from "zod";
import { type AccessVerifier, type Admission, type OwnerProof, assertionHeader } from "./access.js";
import { admitsLoopback, loopbackHost, loopbackOwnerProof } from "./loopback.js";
import type { BrainTokenCheck } from "./brain-token.js";
import { createBoard } from "./board.js";
import type { Batches } from "./batches.js";
import type { ChainStarter } from "./chains.js";
import type { StartDefaults } from "./defaults.js";
import type { CommandService } from "./commands.js";
import type { ConversationService } from "./conversations.js";
import type { HubDatabase } from "./database.js";
import type { FailureLoop } from "./failure-loop.js";
import type { DecisionReviews } from "./reviews.js";
import type { TicketFiles } from "./files.js";
import type { AttachmentStore } from "./attachments.js";
import { serveAttachments } from "./attachments-api.js";
import type { AnswerError, ConfirmationLock, OwnerAnswer } from "./lock.js";
import { type PageFiles, pageSecurityHeaders } from "./page.js";
import type { PushService } from "./push-service.js";
import type { Machine } from "./machines.js";
import type { MemoryService, OwnerMemoryError } from "./memories.js";
import { ScheduleAction, ScheduleId } from "@super-agent2/protocol";
import type { Schedules } from "./schedules.js";
import { TodoId, todosPath } from "@super-agent2/protocol";
import type { Todos } from "./todos.js";
import type { TickTickSync } from "./ticktick-sync.js";
import type { ReleaseSource } from "./release.js";
import type { Runners } from "./runners.js";
import type { TicketService } from "./tickets.js";
import { workPageEvents, type WorkService } from "./work.js";
import type { ToolServer } from "./tools.js";
import type { Approvals } from "./approvals.js";
import type { Waiting } from "./waiting.js";
import type { MachineAdmin } from "./machine-admin.js";
import type { RepositoryAccounts } from "./repositories.js";
import type { FlowProjects } from "./flow-projects.js";
import type { PeerFlows } from "./peer-flows.js";
import type { Flows } from "./flows.js";
import type { FlowProposals } from "./flow-proposals.js";
import type { ModuleLibrary } from "./module-library.js";
import type { FlowRuns } from "./flow-runs.js";
import type { ProjectRepositories } from "./project-repositories.js";
import { declaredOn, type LocalProjects } from "./local-projects.js";
import type { LocalProjectAdoptions } from "./local-project-adoptions.js";
import type { Settings } from "./settings.js";
import { InboxMessage, type Inbox } from "./inbox.js";
import { serveInboxMcp } from "./inbox-mcp.js";
import { isJson, parseJson, readBody } from "./http-json.js";

import { createOwnerActions } from "./owner-actions.js";

export const healthPath = "/health";

export const sessionPath = "/api/session";
export const socketPath = peerSocketPath;
export const commandsPath = "/api/commands";
export const holdsPath = "/api/holds";
export const conversationsPath = "/api/conversations";
export const waitingPath = "/api/waiting";
export const pushPath = "/api/push";
export const pushSubscriptionPath = "/api/push/subscription";
export const machinesPath = "/api/machines";
export const ticketsPath = "/api/tickets";
export const chainStartPath = "/api/chains/start";
export const chainChoicePath = "/api/chains/choice";
export const engineTablePath = "/api/engine-table";
export const allowancePath = "/api/allowance";
export const memoriesPath = "/api/memories";
export const settingsPath = "/api/settings";
export const brainOrderPath = "/api/brain/order";
export const workerOrderPath = "/api/workers/order";
export const repositoryAccountPath = "/api/repositories/account";
export const repositoryOrderPath = "/api/repositories/order";
export const repositoryPinPath = "/api/repositories/pin";
export const repositoryAliasPath = "/api/repositories/alias";
export const repositoryRefreshPath = "/api/repositories/refresh";
export const repositoryProjectsPath = "/api/repositories";
export const flowPinPath = "/api/flows/pin";
export const flowOrderPath = "/api/flows/order";
export const flowsPath = "/api/flows";
export const modulesPath = "/api/modules";
const flowRoute = /^\/api\/flows\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\/revisions\/([1-9][0-9]{0,8})(?:\/(export))?|\/(runs|proposals))?$/;
const legacyProposalRoute = /^\/api\/flows\/schedule-proposals\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
export const localProjectsPath = "/api/local-projects";
const localProjectRoute = /^\/api\/local-projects\/(local:[a-z0-9-]{1,63})(\/deactivate|\/scaffold|\/workstreams|\/sources|\/declaration)?$/;

const memoryRoute = /^\/api\/memories\/([1-9][0-9]{0,15})$/;

const suggestionRoute = /^\/api\/memories\/suggestions\/([1-9][0-9]{0,15})\/(confirm|decline)$/;

const memoryStatus: Readonly<Record<OwnerMemoryError, number>> = {
  not_found: 404,
  bad_request: 400,
};

const ticketRoute = /^\/api\/tickets\/([1-9][0-9]{0,15})$/;

const ticketReassignRoute = /^\/api\/tickets\/([1-9][0-9]{0,15})\/reassign$/;
const ticketFileRoute = /^\/api\/tickets\/([1-9][0-9]{0,15})\/files\/([^/]{1,400})$/;

const approvalImageRoute = /^\/api\/tickets\/([1-9][0-9]{0,15})\/approvals\/([0-9a-f-]{36})\/images\/([0-9])$/;

const ticketWorkRoute = /^\/api\/tickets\/([1-9][0-9]{0,15})\/work$/;

const maximumWorkEvents = 5_000;

export { ownerStopReason } from "./owner-actions.js";

const commandRoute = /^\/api\/commands\/([0-9A-Za-z-]+)(\/output|\/stop|\/release|\/refuse)?$/;

const conversationRoute = /^\/api\/conversations\/([0-9A-Za-z-]+)$/;

const defaultListLimit = 50;
const maximumListLimit = 500;

export interface HubServerOptions {
  readonly features?: readonly HubFeature[];
  readonly report?: (line: string) => void;
  readonly database: HubDatabase;
  readonly converterUrl?: string;
  readonly commands: CommandService;
  readonly verify: AccessVerifier;
  readonly loopback?: boolean;
  readonly verifyRunner?: AccessVerifier;
  readonly verifyInbox?: AccessVerifier;
  readonly verifyMcp?: AccessVerifier;
  readonly peer?: PeerRelayOptions;
  readonly inbox?: Inbox;
  readonly admit: Admission;
  readonly lock?: ConfirmationLock;
  readonly conversations?: ConversationService;
  readonly tools?: ToolServer;
  readonly brainToken?: BrainTokenCheck;
  readonly page?: PageFiles;
  readonly waiting?: Waiting;
  readonly approvals?: Approvals;
  readonly push?: PushService;
  readonly runners?: Runners;
  readonly tickets?: TicketService;
  readonly files?: TicketFiles;
  readonly attachments?: AttachmentStore;
  readonly work?: WorkService;
  readonly batches?: Batches;
  readonly chains?: ChainStarter;
  readonly loop?: FailureLoop;
  readonly reviews?: DecisionReviews;
  readonly defaults?: StartDefaults;
  readonly heartbeatMilliseconds?: number;
  readonly version?: string;
  readonly release?: ReleaseSource;
  readonly memories?: MemoryService;
  readonly schedules?: Schedules;
  readonly todos?: Todos;
  readonly tickTickSync?: TickTickSync;
  readonly settings?: Settings;
  readonly admin?: MachineAdmin;
  readonly repositories?: RepositoryAccounts;
  readonly localProjects?: LocalProjects;
  readonly adoptions?: LocalProjectAdoptions;
  readonly refreshRepositories?: () => Promise<void>;
  readonly flowProjects?: FlowProjects;
  readonly flows?: Flows;
  readonly peerFlows?: PeerFlows;
  readonly flowRuns?: FlowRuns;
  readonly flowProposals?: FlowProposals;
  readonly modules?: ModuleLibrary;
  readonly flowAction?: (flow: string, action: FlowTriggerAction) => boolean;
  readonly legacyProposal?: (proposal: string) => string | undefined;
  readonly projectRepositories?: ProjectRepositories;
}

export interface HubServer {
  readonly server: Server;
  transferChanged(): void;
  listen(port: number, host: string): Promise<AddressInfo>;
  close(): Promise<void>;
}

function headerValue(request: IncomingMessage): string | undefined {
  const value = request.headers[assertionHeader];
  return Array.isArray(value) ? undefined : value;
}

function pathOf(request: IncomingMessage): string {
  return new URL(request.url ?? "/", "http://hub").pathname;
}

function sendJson(response: ServerResponse, status: number, body: object, headOnly = false): void {
  const text = JSON.stringify(body);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(text),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  response.end(headOnly ? undefined : text);
}

function integerParameter(url: URL, name: string, fallback: number, maximum: number): number | undefined {
  const text = url.searchParams.get(name);
  if (text === null) {
    return fallback;
  }
  if (!/^\d+$/.test(text)) {
    return undefined;
  }
  return Math.min(Number(text), maximum);
}

function withoutDefaultPort(host: string): string {
  return host.toLowerCase().replace(/:(?:80|443)$/, "");
}

function isSameOrigin(request: IncomingMessage): boolean {
  const origin = request.headers.origin;
  const host = request.headers.host;
  const site = request.headers["sec-fetch-site"];
  if (typeof origin !== "string" || host === undefined || (site !== undefined && site !== "same-origin")) {
    return false;
  }
  try {
    return withoutDefaultPort(new URL(origin).host) === withoutDefaultPort(host);
  } catch {
    return false;
  }
}

function declaresTooLarge(request: IncomingMessage): boolean {
  const declared = Number(request.headers["content-length"] ?? "0");
  return Number.isFinite(declared) && declared > largestMessageBytes;
}

function refuseTooLarge(request: IncomingMessage, response: ServerResponse): void {
  request.resume();
  response.setHeader("connection", "close");
  sendJson(response, 413, { error: "too_large" });
}

function parseDecision(text: string | undefined): HoldDecision | undefined {
  if (text === undefined) {
    return undefined;
  }
  try {
    const parsed = HoldDecision.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

const answerStatus: Readonly<Record<AnswerError, 403 | 404 | 409>> = { forbidden: 403, not_found: 404, conflict: 409 };

function sendRaw(response: ServerResponse, status: number, body?: Readonly<Record<string, unknown>>): void {
  if (body === undefined) {
    response.writeHead(status, { "content-length": 0, "cache-control": "no-store" });
    response.end();
    return;
  }
  const text = JSON.stringify(body);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(text),
    "cache-control": "no-store",
  });
  response.end(text);
}

function brainAuthorization(request: IncomingMessage): string | undefined {
  const value = request.headers.authorization;
  return typeof value === "string" ? value : undefined;
}

function isBrainPath(path: string): boolean {
  return path.startsWith("/brain/");
}

function isRunnerPath(path: string): boolean {
  return path.startsWith("/runner/");
}

function runnerToken(request: IncomingMessage): string | undefined {
  const value = request.headers[runnerTokenHeader];
  return typeof value === "string" ? value : undefined;
}

function refuseSocket(socket: Duplex, status: 403 | 404): void {
  const reason = status === 403 ? "Forbidden" : "Not Found";
  socket.end(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

export function createHubServer(options: HubServerOptions): HubServer {
  const deviceTransfer = options.features?.includes("deviceTransfer") ?? true;
  const transfer = options.features === undefined || hasTransfer(options.features);
  const ownerProof = (request: IncomingMessage): OwnerProof => options.loopback && admitsLoopback(request) && !isBrain(request)
    ? loopbackOwnerProof
    : headerValue(request);
  const previews = options.converterUrl === undefined ? undefined : new Previews(join(options.database.dataDir, "previews"), options.converterUrl);
  const sockets = new WebSocketServer({ noServer: true });
  const topicListSince = createTopicListRevisions();
  const ownerSockets = new Set<WebSocket>();
  const board = options.tickets && createBoard(options.database, options.tickets);
  let boardTimer: NodeJS.Timeout | undefined;
  const activity = new Set<number>();
  let rebuild = false;
  const refreshBoard = (id?: number) => {
    if (!board || !ownerSockets.size) return;
    if (id === undefined) rebuild = true;
    else activity.add(id);
    if (boardTimer) return;
    boardTimer = setTimeout(() => {
      boardTimer = undefined;
      const update = rebuild ? board.snapshot() : board.activity(activity);
      rebuild = false;
      activity.clear();
      if (update.type === "board.activity" && !update.changes.length) return;
      const message = JSON.stringify(update);
      for (const client of ownerSockets) if (client.readyState === client.OPEN) client.send(message);
    }, 350);
  };
  const stopBoard = options.tickets?.subscribe(() => refreshBoard());
  const stopBatch = options.batches?.subscribe(refreshBoard);
  const stopText = options.work?.subscribe(({ ticket, event }) => {
    if (event.kind === "text" || event.kind === "question" || event.kind === "message") refreshBoard(ticket);
  });
  let sharingMemories = options.memories?.sharing();
  const peerRelay = options.peer === undefined ? undefined : new PeerRelay(options.peer, (peers) => {
    const message = JSON.stringify({ type: "peers", peers });
    for (const client of ownerSockets) if (client.readyState === client.OPEN) client.send(message);
    const memories = options.memories;
    if (memories !== undefined && sharingMemories !== memories.sharing()) {
      sharingMemories = memories.sharing();
      const update = JSON.stringify({ type: "memories", ...memories.snapshot() });
      for (const client of ownerSockets) if (client.readyState === client.OPEN) client.send(update);
    }
  });
  const transferChanged = () => {
    if (!transfer) return;
    for (const client of ownerSockets) if (client.readyState === client.OPEN) client.send(JSON.stringify({ type: "transfer.changed" }));
  };

  const ownerActions = createOwnerActions(options, transferChanged, { transfer, deviceTransfer });

  const authenticate = async (request: IncomingMessage, verify = options.verify): Promise<Identity | undefined> => {
    try {
      const result = await verify(ownerProof(request));
      if (!result.ok || !options.admit(result.identity)) {
        return undefined;
      }
      return result.identity;
    } catch {
      return undefined;
    }
  };

  const isBrain = (request: IncomingMessage): boolean => options.brainToken?.(brainAuthorization(request)) ?? false;

  const runnerMachine = async (request: IncomingMessage): Promise<Machine | undefined> => {
    const runners = options.runners;
    if (runners === undefined) {
      return undefined;
    }
    try {
      if (options.loopback) return runners.admitLocal(runnerToken(request));
      const result = await (options.verifyRunner ?? options.verify)(headerValue(request));
      return result.ok ? runners.admit(result.identity, runnerToken(request)) : undefined;
    } catch {
      return undefined;
    }
  };

  const serveTools = async (request: IncomingMessage, response: ServerResponse, method: string): Promise<void> => {
    const tools = options.tools;
    if (tools === undefined) {
      request.resume();
      sendJson(response, 404, { error: "not_found" });
      return;
    }
    if (method !== "POST") {
      request.resume();
      response.writeHead(405, { allow: "POST", "content-length": 0 });
      response.end();
      return;
    }
    if (!isJson(request)) {
      request.resume();
      sendJson(response, 415, { error: "unsupported_media_type" });
      return;
    }
    if (declaresTooLarge(request)) {
      refuseTooLarge(request, response);
      return;
    }
    const body = await readBody(request);
    if (body === undefined) {
      sendJson(response, 400, { error: "bad_request" });
      return;
    }
    const header = request.headers[conversationHeader];
    const conversation = typeof header === "string" && ConversationId.safeParse(header).success ? header : undefined;
    const turnId = request.headers[turnHeader];
    const turn = typeof turnId === "string" && turnId !== "" ? turnId : undefined;
    const aborted = new AbortController();
    response.on("close", () => {
      if (!response.writableFinished) {
        aborted.abort();
      }
    });
    const reply = await tools.handle({
      body, conversation, turn, aborted: aborted.signal,
      ownerActions: {
        definitions: ownerActions.definitions,
        call(name, args, scope) {
          const session = options.conversations?.ownerSession(scope.conversation, scope.id);
          return ownerActions.call(name, args, { source: "brain", turn: scope, owner: session?.subject ?? "", origin: session?.origin ?? "" });
        },
      },
    });
    if (aborted.signal.aborted) {
      return;
    }
    sendRaw(response, reply.status, reply.status === 202 ? undefined : reply.body);
  };

  const serveRelease = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    request.resume();
    const machine = await runnerMachine(request);
    if (machine === undefined) {
      sendJson(response, 403, { error: "forbidden" });
      return;
    }
    const release = options.release;
    if (release === undefined) {
      sendJson(response, 404, { error: "not_found" });
      return;
    }
    const download = await release.open();
    if (!download.ok) {
      sendJson(response, 503, { error: "unavailable" });
      return;
    }
    response.writeHead(200, { "content-type": "application/gzip", "cache-control": "no-store", [releaseVersionHeader]: release.version });
    const body = Readable.fromWeb(download.body as Parameters<typeof Readable.fromWeb>[0]);
    body.on("error", () => response.destroy());
    response.on("close", () => body.destroy());
    body.pipe(response);
  };

  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const path = pathOf(request);
    const method = request.method ?? "GET";
    if (path === healthPath && (method === "GET" || method === "HEAD")) {
      const healthy = options.database.healthy();
      sendJson(response, healthy ? 200 : 503, { status: healthy ? "ok" : "unavailable", ...(options.version === undefined ? {} : { version: options.version }) }, method === "HEAD");
      return;
    }
    if (options.loopback && !admitsLoopback(request)) {
      request.resume(); sendJson(response, 403, { error: "forbidden" }); return;
    }
    if (path === "/work-requests" || path.startsWith("/work-requests/")) {
      request.resume(); sendJson(response, 404, { error: "not_found" }); return;
    }
    if (options.loopback && (path === runnerInstallPath || path === runnerReleasePath)) {
      request.resume(); sendJson(response, 404, { error: "not_found" }); return;
    }
    if (path === "/mcp") {
      const { inbox, verifyMcp } = options;
      if (inbox === undefined || verifyMcp === undefined) {
        request.resume(); sendJson(response, 404, { error: "not_found" }); return;
      }
      if (await authenticate(request, verifyMcp) === undefined) {
        request.resume(); sendJson(response, 403, { error: "forbidden" }); return;
      }
      await serveInboxMcp({ request, response, inbox, source: () => inbox.oauthSource,
        allowedOrigin: request.headers.origin === undefined || isSameOrigin(request), changed: transferChanged, push: options.push });
      return;
    }
    if (path === "/inbox" || path.startsWith("/inbox/")) {
      if (options.verifyInbox === undefined || options.inbox === undefined) {
        request.resume(); sendJson(response, 404, { error: "not_found" }); return;
      }
      const verified = await options.verifyInbox(headerValue(request)).catch(() => undefined);
      if (verified === undefined || !verified.ok || verified.identity.kind !== "service") {
        request.resume(); sendJson(response, 403, { error: "forbidden" }); return;
      }
      if (path === "/inbox/mcp") {
        const { inbox } = options;
        const { clientId } = verified.identity;
        await serveInboxMcp({ request, response, inbox, source: () => inbox.sourceFor(clientId), addTodo: inbox.addTodo,
          allowedOrigin: request.headers.origin === undefined || isSameOrigin(request), changed: transferChanged, push: options.push });
        return;
      }
      if (path !== "/inbox/message" || method !== "POST") {
        request.resume(); sendJson(response, 404, { error: "not_found" }); return;
      }
      if (declaresTooLarge(request)) { refuseTooLarge(request, response); return; }
      const raw = await readBody(request, 100000);
      const body = parseJson(raw, InboxMessage);
      const key = request.headers["idempotency-key"];
      if (body === undefined || (key !== undefined && (typeof key !== "string" || key.length === 0 || key.length > 256))) {
        sendJson(response, 400, { error: "bad_request" }); return;
      }
      const result = options.inbox.receive(verified.identity.clientId, body, key);
      if ("error" in result) {
        sendJson(response, result.error === "forbidden" ? 403 : result.error === "conflict" ? 409 : 429, result); return;
      }
      sendJson(response, 202, { id: result.entry }); return;
    }
    if (isBrainPath(path)) {
      if (!isBrain(request)) {
        request.resume();
        sendJson(response, 403, { error: "forbidden" });
        return;
      }
      if (path === brainToolsPath) {
        await serveTools(request, response, method);
        return;
      }
      request.resume();
      sendJson(response, 404, { error: "not_found" });
      return;
    }
    if (path === runnerInstallPath && method === "GET") {
      await serveInstall(request, response);
      return;
    }
    if (path === runnerReleasePath && method === "GET") {
      await serveRelease(request, response);
      return;
    }
    if (isRunnerPath(path)) {
      request.resume();
      sendJson(response, 403, { error: "forbidden" });
      return;
    }
    const identity = await authenticate(request);
    if (identity === undefined) {
      sendJson(response, 403, { error: "forbidden" });
      return;
    }
    if (declaresTooLarge(request)) {
      refuseTooLarge(request, response);
      return;
    }
    const remote = remotePeerRoute(path);
    if (request.url?.startsWith(`${remotePath}/`) && path !== `${remotePath}/` && remote === undefined) {
      request.resume();
      sendJson(response, 404, { error: "not_found" });
      return;
    }
    if (remote !== undefined) {
      if (peerRelay === undefined) {
        request.resume();
        sendJson(response, 404, { error: "not_found" });
      } else if (!["GET", "HEAD"].includes(method) && !isSameOrigin(request)) {
        request.resume();
        sendJson(response, 403, { error: "forbidden" });
      } else if (["GET", "HEAD"].includes(method) && remotePageAsset(remote.path)) {
        request.resume();
        const availability = peerRelay.availability(remote.name);
        const headOnly = method === "HEAD";
        if (availability !== 200) sendJson(response, availability, { error: availability === 404 ? "not_found" : "unavailable" }, headOnly);
        else if (!(await servePage(response, remote.path, headOnly, remotePeerPrefix(remote.name)))) {
          sendJson(response, 404, { error: "not_found" }, headOnly);
        }
      } else {
        const { search } = new URL(request.url ?? "/", "http://hub");
        peerRelay.http(remote.name, remote.path + search, request, response);
      }
      return;
    }
    if ((path === remotePath || path === `${remotePath}/`) && !peerRelay?.status().length) {
      request.resume();
      sendJson(response, 404, { error: "not_found" });
      return;
    }
    const ownerRoute = ownerActions.match({ method, pathname: path });
    if (ownerRoute !== undefined && ownerRoute.route.adapter !== "gate" && identity.kind === "person") {
      const { route, target } = ownerRoute;
      const sameOrigin = isSameOrigin(request);
      const read = () => readBody(request, route.limit);
      if (!route.enabled()) {
        request.resume();
        sendJson(response, 404, { error: "not_found" });
        return;
      }
      if (route.adapter === "transfer" || route.adapter === "attachment") {
        const handled = route.adapter === "transfer"
          ? await serveTransfer({ request, response, path, method, database: options.database, sameOrigin, readBody: read })
          : await serveAttachments({ request, response, path, method, store: options.attachments!, sameOrigin, readBody: read });
        if (!handled) sendJson(response, 404, { error: "not_found" });
        return;
      }
      if ((route.access === "origin" || route.access === "origin-json") && !sameOrigin) {
        request.resume();
        sendJson(response, 403, { error: "forbidden" });
        return;
      }
      if ((route.access === "json" || route.access === "origin-json") && !isJson(request)) {
        request.resume();
        sendJson(response, 415, { error: "unsupported_media_type" });
        return;
      }
      let input: unknown = {};
      if (route.ignoreBody) request.resume();
      else {
        const body = await read();
        try { input = route.emptyBody && body === "" ? {} : JSON.parse(body ?? ""); }
        catch { input = undefined; }
      }
      const host = request.headers.host;
      const origin = sameOrigin ? new URL(String(request.headers.origin)).origin
        : host === undefined ? "" : `${options.loopback ? "http" : "https"}://${host}`;
      const result = await route.run(target, input, { source: "page", proof: ownerProof(request), owner: identity.subject, origin });
      sendJson(response, result.status, result.body);
      return;
    }
    if (path === sessionPath && method === "GET") {
      const build = pageBuild((await options.page?.("/"))?.body.toString("utf8") ?? "");
      sendJson(response, 200, { protocol: protocolVersion, identity, ...(build === undefined ? {} : { build }) });
      return;
    }
    if (path === "/api/inbox/sources" || /^\/api\/inbox\/sources\/[0-9a-f-]+\/revoke$/.test(path)) {
      request.resume();
      if (options.inbox === undefined || options.verifyInbox === undefined) sendJson(response, 503, { error: "unavailable" });
      else if (method === "GET" && path === "/api/inbox/sources") sendJson(response, 200, { sources: options.inbox.list() });
      else sendJson(response, 405, { error: "method_not_allowed" });
      return;
    }
    if (path.startsWith("/api/") && method !== "GET" && method !== "HEAD" && ownerRoute?.route.adapter !== "gate"
      && !(method === "POST" && path === streamPreviewPath)) {
      request.resume();
      sendJson(response, 404, { error: "not_found" });
      return;
    }
    if (path === holdsPath && method === "GET" && options.lock !== undefined) {
      const holds = options.lock.waiting().flatMap((hold) => {
        const command = options.commands.get(hold.command);
        return command === undefined ? [] : [{ command, hold }];
      });
      sendJson(response, 200, { holds });
      return;
    }
    if (path === "/api/brain/usage" && method === "GET") {
      const db = options.database.connection;
      const daily = db.prepare(`SELECT date(at / 1000, 'unixepoch') AS day, provider, sum(input) AS input, sum(cache_read) AS cacheRead, sum(cache_write) AS cacheWrite, sum(output) AS output, sum(reasoning) AS reasoning, sum(cost_usd) AS costUsd, count(*) AS attempts FROM brain_usage WHERE at >= unixepoch('now', 'start of day', '-6 days') * 1000 AND at < unixepoch('now', 'start of day', '+1 day') * 1000 GROUP BY day, provider ORDER BY day DESC, provider`).all();
      const topics = db.prepare(`SELECT u.topic, c.title, sum(coalesce(u.input, 0) + coalesce(u.cache_read, 0) + coalesce(u.cache_write, 0) + coalesce(u.output, 0)) AS tokens FROM brain_usage u JOIN conversations c ON c.id = u.topic WHERE u.at >= unixepoch('now', 'start of day', '-6 days') * 1000 AND u.at < unixepoch('now', 'start of day', '+1 day') * 1000 AND (u.input IS NOT NULL OR u.cache_read IS NOT NULL OR u.cache_write IS NOT NULL OR u.output IS NOT NULL) GROUP BY u.topic ORDER BY tokens DESC LIMIT 10`).all();
      const seeds = db.prepare(`SELECT u.turn, u.at, u.provider, c.title, u.seed FROM brain_usage u JOIN conversations c ON c.id = u.topic WHERE u.seed IS NOT NULL ORDER BY u.at DESC LIMIT 20`).all().map((row) => ({ ...row, seed: JSON.parse(String(row["seed"])) as unknown }));
      sendJson(response, 200, { daily, topics, seeds });
      return;
    }
    if (path === settingsPath && method === "GET" && options.settings !== undefined) {
      sendJson(response, 200, options.settings.snapshot());
      return;
    }
    if (path === machinesPath && method === "GET" && options.runners !== undefined) {
      sendJson(response, 200, { machines: options.runners.statuses() });
      return;
    }
    if (path === waitingPath && method === "GET" && options.waiting !== undefined) {
      sendJson(response, 200, { cards: options.waiting.cards() });
      return;
    }
    if ((path === localProjectsPath || localProjectRoute.test(path)) && options.localProjects !== undefined
      && serveLocalProjects(response, path, method, options.localProjects)) return;
    if (path.startsWith("/api/schedules") && options.schedules !== undefined
      && serveSchedules(response, path, method, options.schedules)) return;
    if ((path === flowsPath || path.startsWith(`${flowsPath}/`)) && options.flows !== undefined
      && await serveFlows(request, response, path, method, options.flows)) return;
    if ((path === modulesPath || path.startsWith(`${modulesPath}/`)) && options.modules !== undefined
      && await serveModules(request, response, path, method, options.modules)) return;
    if (path.startsWith(todosPath) && options.todos !== undefined
      && await serveTodos(request, response, path, method, options.todos)) return;
    if (path.startsWith("/api/transfer") && options.database !== undefined) {
      const read = method === "GET" || method === "HEAD";
      const download = read && /^\/api\/transfer\/files\/[0-9a-f]{32}(?:\/render)?$/.test(path);
      const inboxView = transfer && path === "/api/transfer" && read;
      if (!deviceTransfer && !download && !inboxView) {
        request.resume(); sendJson(response, 404, { error: "not_found" }); return;
      }
      const handled = await serveTransfer({ request, response, path, method, database: options.database, sameOrigin: isSameOrigin(request), readBody: () => readBody(request) });
      if (handled) return;
    }
    if (path.startsWith(pushPath) && (servePush(response, path, method))) {
      return;
    }
    if (path.startsWith(commandsPath) && (await serveCommands(request, response, path, method))) {
      return;
    }
    if ((path === streamPath || path === streamPreviewPath || path.startsWith(conversationsPath)) && (await serveConversations(request, response, path, method))) {
      return;
    }
    if (method === "GET" && path.endsWith("/render")) {
      const ticket = /^\/api\/tickets\/([1-9][0-9]{0,15})\/files\/([^/]{1,400})\/render$/.exec(path);
      if (ticket?.[1] && ticket[2]) {
        let file;
        try { file = options.files?.get(Number(ticket[1]), decodeURIComponent(ticket[2])); } catch { file = undefined; }
        if (!file || !(await renderHtml(request, response, file))) sendJson(response, 404, { error: "not_found" });
        return;
      }
    }
    if (method === "GET" && path.endsWith("/preview")) {
      const attachment = /^\/api\/attachments\/([0-9a-f]{32})\/preview$/.exec(path);
      const ticket = /^\/api\/tickets\/([1-9][0-9]{0,15})\/files\/([^/]{1,400})\/preview$/.exec(path);
      let file;
      if (attachment?.[1] && options.attachments?.complete(attachment[1])) {
        const id = attachment[1]; const item = options.attachments.get(id);
        if (item) file = { ...item, open: () => options.attachments!.open(id)! };
      } else if (ticket?.[1] && ticket[2]) {
        try { file = options.files?.get(Number(ticket[1]), decodeURIComponent(ticket[2])); } catch { file = undefined; }
      }
      if (attachment || ticket) {
        if (!file || previews === undefined) { sendJson(response, 404, { error: "not_found" }); return; }
        try { const pdf = previewFile(await previews.pdf(file)); sendFile(request, response, pdf, 'attachment; filename="preview.pdf"', "private, no-store"); }
        catch (error) { response.writeHead(503, { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" }); response.end(JSON.stringify({ message: error instanceof Error && error.name === "TimeoutError" ? "The conversion took too long." : error instanceof Error ? error.message : "The converter is unavailable." })); }
        return;
      }
    }
    if (
      path.startsWith(attachmentsPath) &&
      options.attachments !== undefined &&
      (await serveAttachments({ request, response, path, method, store: options.attachments, sameOrigin: isSameOrigin(request), readBody: () => readBody(request) }))
    ) {
      return;
    }
    if (path.startsWith(ticketsPath) && serveTickets(request, response, path, method)) {
      return;
    }
    if (path.startsWith(ticketsPath) && (await serveTicketWork(request, response, path, method))) {
      return;
    }
    if (path.startsWith(memoriesPath) && options.memories !== undefined && (await serveMemories(request, response, path, method, options.memories))) {
      return;
    }
    if (path === chainStartPath && method === "POST") {
      await startChains(request, response);
      return;
    }
    if ((path === engineTablePath || path === allowancePath) && options.defaults !== undefined && (serveDefaults(response, path, method, options.defaults))) {
      return;
    }
    if ((method === "GET" || method === "HEAD") && (await servePage(response, path, method === "HEAD"))) {
      return;
    }
    sendJson(response, 404, { error: "not_found" });
  };

  const serveInstall = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    request.resume();
    const machine = await runnerMachine(request);
    if (machine === undefined) {
      sendJson(response, 403, { error: "forbidden" });
      return;
    }
    const outcome = options.admin?.install(machine) ?? { ok: false as const, error: "not_found" as const };
    if (!outcome.ok) {
      sendJson(response, outcome.error === "not_found" ? 404 : 503, { error: outcome.error });
      return;
    }
    response.writeHead(200, {
      "content-type": "text/plain; charset=utf-8",
      "content-length": Buffer.byteLength(outcome.script),
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    });
    response.end(outcome.script);
  };

  const servePage = async (response: ServerResponse, path: string, headOnly: boolean, prefix?: string): Promise<boolean> => {
    const file = await options.page?.(path);
    if (file === undefined) {
      return false;
    }
    const body = prefix !== undefined && file.type.startsWith("text/html")
      ? Buffer.from(file.body.toString().replace(/<link rel="manifest"[^>]*>/, "").replace(/(href|src)="\/(?!\/)/g, `$1="${prefix}/`))
      : file.body;
    response.writeHead(200, {
      ...pageSecurityHeaders,
      "content-type": file.type,
      "content-length": body.length,
      ...(prefix === undefined
        ? { "cache-control": file.immutable ? "public, max-age=31536000, immutable" : "no-cache" }
        : { "cache-control": "private, no-store", "cdn-cache-control": "no-store" }),
    });
    response.end(headOnly ? undefined : body);
    return true;
  };

  const answer = async (request: IncomingMessage, response: ServerResponse, id: string, verdict: "release" | "refuse"): Promise<void> => {
    const lock = options.lock;
    if (lock === undefined) {
      request.resume();
      sendJson(response, 404, { error: "not_found" });
      return;
    }
    if (!isSameOrigin(request)) {
      request.resume();
      sendJson(response, 403, { error: "forbidden" });
      return;
    }
    if (!isJson(request)) {
      request.resume();
      sendJson(response, 415, { error: "unsupported_media_type" });
      return;
    }
    const decision = parseDecision(await readBody(request));
    if (decision === undefined) {
      sendJson(response, 400, { error: "bad_request" });
      return;
    }
    const given: OwnerAnswer = { assertion: ownerProof(request), fingerprint: decision.fingerprint };
    const outcome = verdict === "release" ? await lock.release(id, given) : await lock.refuse(id, given);
    if (!outcome.ok) {
      sendJson(response, answerStatus[outcome.error], { error: outcome.error });
      return;
    }
    options.waiting?.refresh();
    const command = options.commands.get(id);
    if (command === undefined) {
      sendJson(response, 404, { error: "not_found" });
      return;
    }
    sendJson(response, 202, { command });
  };

  const startChains = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const chains = options.chains;
    if (chains === undefined) {
      request.resume();
      sendJson(response, 404, { error: "not_found" });
      return;
    }
    if (!isSameOrigin(request)) {
      request.resume();
      sendJson(response, 403, { error: "forbidden" });
      return;
    }
    if (!isJson(request)) {
      request.resume();
      sendJson(response, 415, { error: "unsupported_media_type" });
      return;
    }
    const start = parseJson(await readBody(request), ChainStart);
    if (start === undefined) {
      sendJson(response, 400, { error: "bad_request" });
      return;
    }
    const outcome = await chains.start({ assertion: ownerProof(request), chains: start.chains });
    if (!outcome.ok) {
      sendJson(response, outcome.error === "forbidden" ? 403 : 409, { error: outcome.error });
      return;
    }
    options.waiting?.refresh();
    sendJson(response, 202, { tickets: [...outcome.tickets] });
  };

  const ownerAction = (request: IncomingMessage, response: ServerResponse): boolean => {
    if (!isSameOrigin(request)) {
      request.resume();
      sendJson(response, 403, { error: "forbidden" });
      return false;
    }
    if (!isJson(request)) {
      request.resume();
      sendJson(response, 415, { error: "unsupported_media_type" });
      return false;
    }
    return true;
  };

  const allowanceSnapshot = (defaults: StartDefaults) => {
    const subscriptions = defaults.subscriptions();
    const balance = defaults.balance();
    const unavailable = defaults.unavailable();
    const dsh = defaults.out().get("dsh");
    if (dsh !== undefined && !unavailable.some((mark) => mark.program === "dsh")) {
      unavailable.push({ program: "dsh", reason: dsh.reason, since: balance.readAt, until: dsh.until, given: dsh.given });
    }
    return { subscriptions: allowancePrograms.map((program) => subscriptions[program]), balance, unavailable };
  };

  const serveDefaults = (response: ServerResponse, path: string, method: string, defaults: StartDefaults): boolean => {
    if (method !== "GET") return false;
    sendJson(response, 200, path === allowancePath ? allowanceSnapshot(defaults) : { table: defaults.table() });
    return true;
  };

  const serveMemories = async (request: IncomingMessage, response: ServerResponse, path: string, method: string, memories: MemoryService): Promise<boolean> => {
    if (path === memoriesPath && method === "GET") {
      sendJson(response, 200, memories.snapshot());
      return true;
    }
    const id = memoryRoute.exec(path)?.[1];
    const suggestion = suggestionRoute.exec(path);
    const act =
      id !== undefined && method === "PUT"
          ? (body: string | undefined) => {
              const given = parseJson(body, MemoryText.strict());
              return given === undefined ? undefined : memories.edit(Number(id), given.text, given.scope);
            }
          : id !== undefined && method === "DELETE"
            ? (body: string | undefined) => (parseJson(body, z.object({}).strict()) === undefined ? undefined : memories.remove(Number(id)))
            : suggestion !== null && method === "POST"
              ? (body: string | undefined) => {
                  const given = parseJson(body, z.object({ scope: MemoryScope.optional() }).strict());
                  return given === undefined ? undefined : suggestion[2] === "confirm"
                    ? memories.confirm(Number(suggestion[1]), given.scope)
                    : memories.decline(Number(suggestion[1]));
                }
              : undefined;
    if (act === undefined) {
      return false;
    }
    if (!ownerAction(request, response)) {
      return true;
    }
    const outcome = act(await readBody(request));
    if (outcome === undefined) {
      sendJson(response, 400, { error: "bad_request" });
      return true;
    }
    if (!outcome.ok) {
      sendJson(response, memoryStatus[outcome.error], { error: outcome.error });
      return true;
    }
    sendJson(response, 200, outcome.list);
    return true;
  };

  const serveLocalProjects = (response: ServerResponse, path: string, method: string, projects: LocalProjects): boolean => {
    if (method !== "GET") return false;
    if (path === localProjectsPath) {
      sendJson(response, 200, { projects: projects.list(true) });
      return true;
    }
    const match = localProjectRoute.exec(path);
    if (match === null || match[2] !== undefined) return false;
    const project = projects.get(match[1]!);
    if (project === undefined) {
      sendJson(response, 404, { error: "not_found" });
      return true;
    }
    const declared = options.runners === undefined ? undefined : declaredOn(project, options.runners.statuses());
    sendJson(response, 200, { project, ...(declared === undefined ? {} : { declared }) });
    return true;
  };

  const serveFlows = async (request: IncomingMessage, response: ServerResponse, path: string, method: string, flows: Flows): Promise<boolean> => {
    if (path === `${flowsPath}/sync` && method === "GET") {
      sendJson(response, 200, { peers: options.peerFlows?.peers() ?? [] });
      return true;
    }
    if (path === flowsPath && method === "GET") {
      const project = new URL(request.url ?? "/", "http://hub").searchParams.get("project");
      sendJson(response, 200, { flows: flows.list(project ?? undefined), peers: options.peerFlows?.peers() });
      return true;
    }
    const legacy = legacyProposalRoute.exec(path);
    if (legacy !== null && method === "GET") {
      const flow = options.legacyProposal?.(legacy[1]!);
      if (flow === undefined) sendJson(response, 404, { error: "not_found" });
      else sendJson(response, 200, { flow });
      return true;
    }
    const match = flowRoute.exec(path);
    if (match === null) return false;
    const id = match[1]!;
    const revision = match[2] === undefined ? undefined : Number(match[2]);
    const action = match[3] ?? match[4];
    if (action === "proposals" && method === "GET" && options.flowProposals !== undefined) {
      if (flows.get(id) === undefined) sendJson(response, 404, { error: "not_found" });
      else sendJson(response, 200, { proposals: options.flowProposals.list(id) });
      return true;
    }
    if (action === "runs" && method === "GET" && options.flowRuns !== undefined) {
      if (flows.get(id) === undefined) sendJson(response, 404, { error: "not_found" });
      else sendJson(response, 200, { runs: options.flowRuns.list(id) });
      return true;
    }
    if (method === "GET" && match[2] === undefined && action === undefined) {
      const flow = flows.get(id);
      if (flow === undefined) sendJson(response, 404, { error: "not_found" });
      else sendJson(response, 200, { flow });
      return true;
    }
    if (method === "GET" && revision !== undefined && action === undefined) {
      const found = flows.revision(id, revision);
      if (found === undefined) sendJson(response, 404, { error: "not_found" });
      else sendJson(response, 200, { revision: found });
      return true;
    }
    if (method === "GET" && revision !== undefined && action === "export") {
      const file = flows.exportRevision(id, revision);
      if (file === undefined) { sendJson(response, 404, { error: "not_found" }); return true; }
      const text = `${JSON.stringify(file, null, 2)}
`;
      const name = `${file.flow.title.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "flow"}-r${revision}.flow.json`;
      response.writeHead(200, {
        "content-type": "application/json; charset=utf-8",
        "content-length": Buffer.byteLength(text),
        "content-disposition": `attachment; filename="${name}"`,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      });
      response.end(text);
      return true;
    }
    return false;
  };

  const serveModules = async (request: IncomingMessage, response: ServerResponse, path: string, method: string, modules: ModuleLibrary): Promise<boolean> => {
    if (path === modulesPath && method === "GET") {
      sendJson(response, 200, { library: modules.state() });
      return true;
    }
    if (path === `${modulesPath}/promotions` && method === "GET") {
      const flow = new URL(request.url ?? "/", "http://hub").searchParams.get("flow") ?? "";
      sendJson(response, 200, { promotions: modules.promotions(flow) });
      return true;
    }
    return false;
  };

  const serveSchedules = (response: ServerResponse, path: string, method: string, schedules: Schedules): boolean => {
    const parts = /^\/api\/schedules(?:\/([^/]+)(?:\/(pause|resume|delete))?)?$/.exec(path);
    if (parts === null) return false;
    const id = ScheduleId.safeParse(parts[1]);
    if (parts[1] !== undefined && !id.success) return false;
    const action = ScheduleAction.safeParse(parts[2]);
    if (method === "GET" && !action.success) {
      const result = id.success ? schedules.history(id.data) : schedules.list();
      if (result === undefined) sendJson(response, 404, { error: "not_found" });
      else sendJson(response, 200, result);
      return true;
    }
    return false;
  };

  const serveTodos = async (request: IncomingMessage, response: ServerResponse, path: string, method: string, todos: Todos): Promise<boolean> => {
    if (path === todosPath && method === "GET") {
      options.tickTickSync?.pageOpened();
      const selected = TodoId.safeParse(new URL(request.url ?? "/", "http://hub").searchParams.get("todo"));
      sendJson(response, 200, todos.snapshot(selected.success ? selected.data : undefined));
      return true;
    }
    return false;
  };

  const servePush = (response: ServerResponse, path: string, method: string): boolean => {
    if (path === pushPath && method === "GET") {
      sendJson(response, 200, { publicKey: options.push?.publicKey ?? null });
      return true;
    }
    return false;
  };

  const serveCommands = async (request: IncomingMessage, response: ServerResponse, path: string, method: string): Promise<boolean> => {
    const url = new URL(request.url ?? "/", "http://hub");
    if (path === commandsPath && method === "GET") {
      const limit = integerParameter(url, "limit", defaultListLimit, maximumListLimit);
      if (limit === undefined) {
        return false;
      }
      sendJson(response, 200, { commands: options.commands.list(limit) });
      return true;
    }
    const match = commandRoute.exec(path);
    const id = match?.[1];
    if (match === null || id === undefined) {
      return false;
    }
    const action = match[2];
    const command = options.commands.get(id);
    if (command === undefined) {
      return false;
    }
    if (action === undefined && method === "GET") {
      sendJson(response, 200, { command });
      return true;
    }
    if (action === "/output" && method === "GET") {
      const after = integerParameter(url, "after", 0, Number.MAX_SAFE_INTEGER);
      if (after === undefined) {
        return false;
      }
      sendJson(response, 200, { chunks: options.commands.output(id, after) });
      return true;
    }
    if ((action === "/release" || action === "/refuse") && method === "POST") {
      await answer(request, response, id, action === "/release" ? "release" : "refuse");
      return true;
    }
    return false;
  };

  const serveConversations = async (request: IncomingMessage, response: ServerResponse, path: string, method: string): Promise<boolean> => {
    const conversations = options.conversations;
    if (conversations === undefined) {
      return false;
    }
    const url = new URL(request.url ?? "/", "http://hub");
    if (path === streamPreviewPath && method === "POST") {
      if (!isJson(request)) {
        request.resume();
        sendJson(response, 415, { error: "unsupported_media_type" });
        return true;
      }
      const preview = parseJson(await readBody(request), StreamPreviewRequest);
      if (preview === undefined) {
        sendJson(response, 400, { error: "bad_request" });
        return true;
      }
      const gone = new AbortController();
      response.once("close", () => {
        if (!response.writableEnded) gone.abort();
      });
      try {
        sendJson(response, 200, await conversations.previewStream(preview, gone.signal));
      } catch (error) {
        if (!gone.signal.aborted) throw error;
        response.destroy();
      }
      return true;
    }
    if (path === streamPath && method === "GET") {
      const before = integerParameter(url, "before", Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER);
      const limit = integerParameter(url, "limit", streamPageSize, streamLargestPage);
      const filter = url.searchParams.get("repository");
      const repository = filter === null ? undefined : filter === "" ? null : filter;
      if (before === undefined || before === 0 || limit === undefined || limit === 0 || (typeof repository === "string" && !ProjectName.safeParse(repository).success)) {
        sendJson(response, 400, { error: "bad_request" });
      } else {
        sendJson(response, 200, conversations.stream(before, limit, repository));
      }
      return true;
    }
    if (path === conversationsPath && method === "GET") {
      const all = url.searchParams.get("all") === "1";
      const limit = all ? Number.MAX_SAFE_INTEGER : integerParameter(url, "limit", defaultListLimit, maximumListLimit);
      if (limit === undefined) {
        return false;
      }
      sendJson(response, 200, {
        brain: conversations.brainStatus(), ...(all ? topicListSince(conversations.list(limit), url.searchParams.get("since")) : { conversations: conversations.list(limit) }),
        ...(all ? { repositories: options.repositories?.conversationNames() ?? [] } : {}),
      });
      return true;
    }
    const id = conversationRoute.exec(path)?.[1];
    if (id !== undefined && method === "GET") {
      const before = integerParameter(url, "before", Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER);
      if (before === undefined || before === 0) {
        sendJson(response, 400, { error: "bad_request" });
        return true;
      }
      const answer = url.searchParams.has("before") ? conversations.topicPage(id, before) : conversations.detail(id);
      if (answer === undefined) {
        return false;
      }
      sendJson(response, 200, answer);
      return true;
    }
    return false;
  };

  const serveTicketFile = (request: IncomingMessage, response: ServerResponse, ticket: number, encoded: string): boolean => {
    let name: string;
    try {
      name = decodeURIComponent(encoded);
    } catch {
      return false;
    }
    const file = options.files?.get(ticket, name);
    if (file === undefined) {
      return false;
    }
    sendFile(request, response, file, `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`, "no-store");
    return true;
  };

  const serveApprovalImage = (request: IncomingMessage, response: ServerResponse, ticket: number, approval: string, index: number): boolean => {
    const image = options.approvals?.image(ticket, approval, index);
    if (image === undefined) return false;
    const { name, mediaType, data } = image;
    sendFile(request, response, { name, mediaType, size: data.length, open: (range) => Readable.from([range === undefined ? data : data.subarray(range.start, range.end + 1)]) },
      `attachment; filename*=UTF-8''${encodeURIComponent(name)}`, "private, max-age=86400, immutable");
    return true;
  };

  const serveHistory = (response: ServerResponse, url: URL, tickets: TicketService): boolean => {
    const limit = integerParameter(url, "limit", historyPageSize, historyLargestPage);
    const query = url.searchParams.get("q") ?? "";
    const given = url.searchParams.get("before");
    const before = given === null ? undefined : positionOfCursor(given);
    if (limit === undefined || limit < 1 || query.length > historyQueryLength || (given !== null && before === undefined)) {
      return false;
    }
    sendJson(response, 200, revised(tickets.history({ query, limit, ...(before === undefined ? {} : { before }) }), url.searchParams.get("revision")));
    return true;
  };

  const serveTickets = (request: IncomingMessage, response: ServerResponse, path: string, method: string): boolean => {
    const tickets = options.tickets;
    if (tickets === undefined || (method !== "GET" && method !== "HEAD")) {
      return false;
    }
    const url = new URL(request.url ?? "/", "http://hub");
    if (path === ticketsPath && method === "GET") {
      const scope = url.searchParams.get("scope") ?? "open";
      if (scope === "ended") {
        return serveHistory(response, url, tickets);
      }
      const limit = integerParameter(url, "limit", maximumListLimit, maximumListLimit);
      if (limit === undefined || (scope !== "open" && scope !== "all")) {
        return false;
      }
      sendJson(response, 200, { tickets: tickets.list({ open: scope === "open", limit }) });
      return true;
    }
    const fileRoute = ticketFileRoute.exec(path);
    if (fileRoute?.[1] !== undefined && fileRoute[2] !== undefined) {
      return serveTicketFile(request, response, Number(fileRoute[1]), fileRoute[2]);
    }
    const imageRoute = approvalImageRoute.exec(path);
    if (imageRoute?.[1] !== undefined && imageRoute[2] !== undefined) {
      return serveApprovalImage(request, response, Number(imageRoute[1]), imageRoute[2], Number(imageRoute[3]));
    }
    if (method !== "GET") return false;
    const reassigned = ticketReassignRoute.exec(path)?.[1];
    if (reassigned !== undefined) {
      const found = options.chains?.reassignOptions(Number(reassigned));
      if (found === undefined) {
        return false;
      }
      sendJson(response, 200, found);
      return true;
    }
    const id = ticketRoute.exec(path)?.[1];
    const detail = id === undefined ? undefined : tickets.detail(Number(id));
    if (detail === undefined) {
      return false;
    }
    sendJson(response, 200, revised(detail, url.searchParams.get("revision")));
    return true;
  };

  const serveTicketWork = async (request: IncomingMessage, response: ServerResponse, path: string, method: string): Promise<boolean> => {
    const tickets = options.tickets;
    const work = options.work;
    const route = ticketWorkRoute.exec(path);
    if (tickets === undefined || route?.[1] === undefined) {
      return false;
    }
    const id = Number(route[1]);
    if (tickets.get(id) === undefined) {
      return false;
    }
    if (method !== "GET" || work === undefined) return false;
    const url = new URL(request.url ?? "/", "http://hub");
    if (url.searchParams.get("order") === "newest") {
      const before = integerParameter(url, "before", Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER);
      const limit = integerParameter(url, "limit", workPageEvents, workPageEvents);
      const after = integerParameter(url, "after", 0, Number.MAX_SAFE_INTEGER);
      if (before === undefined || after === undefined || limit === undefined || limit === 0) return false;
      sendJson(response, 200, work.page(id, url.searchParams.has("before") ? before : undefined, limit, after));
      return true;
    }
    const after = integerParameter(url, "after", 0, Number.MAX_SAFE_INTEGER);
    const limit = integerParameter(url, "limit", maximumWorkEvents, maximumWorkEvents);
    if (after === undefined || limit === undefined) return false;
    sendJson(response, 200, { events: work.events(id, after, limit) });
    return true;
  };

  const serveBrain = (client: WebSocket): void => {
    const conversations = options.conversations;
    if (conversations === undefined) {
      client.close(1011, "unavailable");
      return;
    }
    const link = conversations.attach({
      send: (message) => {
        if (client.readyState === client.OPEN) {
          client.send(JSON.stringify(message));
        }
      },
      close: () => client.close(4000, "replaced"),
    });
    client.on("close", () => link.detach());
    client.on("message", (data, binary) => {
      let message: BrainMessage;
      try {
        message = BrainMessage.parse(binary ? undefined : JSON.parse(String(data)));
      } catch {
        client.close(1008, "invalid message");
        return;
      }
      link.receive(message);
    });
  };

  const serveRunner = (client: WebSocket, machine: Machine): void => {
    const runners = options.runners;
    if (runners === undefined) {
      client.close(1011, "unavailable");
      return;
    }
    const link = runners.attach(machine, {
      send: (message) => {
        if (client.readyState === client.OPEN) {
          client.send(JSON.stringify(message));
        }
      },
      close: (code, reason) => {
        if (client.readyState === client.OPEN || client.readyState === client.CONNECTING) {
          client.close(code, reason);
        }
      },
    });
    let alive = true;
    client.on("pong", () => {
      alive = true;
    });
    const timer = setInterval(() => {
      if (!alive) {
        client.terminate();
        return;
      }
      alive = false;
      client.ping();
    }, options.heartbeatMilliseconds ?? (machine.system === "android" ? 50_000 : 15_000));
    timer.unref();
    client.on("close", () => {
      clearInterval(timer);
      link.closed();
    });
    client.on("message", (data, binary) => {
      alive = true;
      let message: RunnerToHub;
      try {
        message = RunnerToHub.parse(binary ? undefined : JSON.parse(String(data)));
      } catch {
        client.close(1008, "invalid message");
        return;
      }
      link.receive(message);
    });
  };

  const serveSocket = (client: WebSocket, identity: Identity): void => {
    ownerSockets.add(client);
    watchPeer(client, undefined, (run, delay) => peerWatchInterval(run, options.heartbeatMilliseconds ?? delay));
    client.once("close", () => {
      ownerSockets.delete(client);
      options.defaults?.allowances?.presence(client, false);
    });
    const followed = new Set<string>();
    const watched = new Map<string, string | undefined>();
    const openedTools = new Set<string>();
    const watchedTickets = new Set<number>();
    let watchingStream: { scope?: TopicScope | undefined; subscription?: number | undefined } | undefined;
    const streamTag = () => ({ subscription: watchingStream?.subscription });
    const send = (message: ServerMessage) => {
      if (client.readyState === client.OPEN) {
        client.send(JSON.stringify(message));
      }
    };
    const sendTopic = (requested: string, from?: string) => {
      const detail = options.conversations?.detail(requested, from);
      watched.set(requested, detail?.entries[0]?.id);
      if (detail !== undefined) send({ type: "topic.detail", requested, ...detail });
    };
    const unsubscribe = options.commands.subscribe((event) => {
      if (event.type === "command" || followed.has(event.chunk.command)) {
        send(event);
      }
    });
    const unsubscribeConversations =
      options.conversations?.subscribe((event) => {
        if (event.type === "topic.history") {
          send(event);
          for (const [requested, oldest] of [...watched]) {
            if (event.topics.includes(requested)) sendTopic(requested, oldest);
          }
        } else if (event.type === "entry") {
          const entry = summarizeTool(event.entry);
          if (event.entry.kind === "tool" && openedTools.has(event.entry.id)) {
            send({ type: "tool", entry: event.entry });
          }
          if (watched.has(event.topic.id)) {
            send({ type: "entry", entry });
          }
          const moveNotice = event.entry.kind === "notice" && event.entry.destinationRepository !== undefined;
          if (watchingStream !== undefined && !options.conversations?.get(event.topic.id)?.machine && (!moveNotice || watchingStream.scope?.kind === "repository")
            && (watchingStream.scope === undefined || topicInScope(event.topic, watchingStream.scope))) {
            send({ ...event, entry, type: "stream.entry", ...streamTag() });
          }
        } else if (event.type === "delta" && event.field === "output") {
          if (openedTools.has(event.entry)) send(event);
        } else if (event.type !== "delta" || watched.has(event.conversation)) {
          send(event);
        } else if (watchingStream !== undefined) {
          const topic = watchingStream.scope === undefined ? undefined : options.conversations?.get(event.conversation);
          if (watchingStream.scope === undefined || (topic !== undefined && topicInScope(topic, watchingStream.scope))) {
            send(event);
          }
        }
      }) ?? (() => undefined);
    const unsubscribeWaiting =
      options.waiting?.subscribe((cards) => send({ type: "waiting", cards: [...cards] })) ?? (() => undefined);
    const unsubscribeTickets = options.tickets?.subscribe((ticket) => { send({ type: "ticket", ticket }); }) ?? (() => undefined);
    const unsubscribeMemories = options.memories?.subscribe((list) => send({ type: "memories", ...list })) ?? (() => undefined);
    const unsubscribeAllowance = options.defaults?.subscribe(() => send({ type: "allowance", allowance: allowanceSnapshot(options.defaults!) })) ?? (() => undefined);
    const unsubscribeSettings = options.settings?.subscribe((settings) => send({ type: "settings", settings })) ?? (() => undefined);
    const unsubscribeSchedules = options.schedules?.subscribe((pending) => send({ type: "schedules.changed", pending }));
    const unsubscribeTodos = options.todos?.subscribe(() => send({ type: "todos.changed" }));
    const unsubscribeFlows = options.flows?.subscribe((flow, project) => send({ type: "flows.changed", flow, project }));
    const unsubscribeWork =
      options.work?.subscribe((event) => {
        if (watchedTickets.has(event.ticket)) {
          send({ type: "work", event });
        }
      }) ?? (() => undefined);
    client.on("close", () => {
      unsubscribeWork();
      unsubscribe();
      unsubscribeConversations();
      unsubscribeWaiting();
      unsubscribeTickets();
      unsubscribeMemories();
      unsubscribeSettings();
      unsubscribeSchedules?.();
      unsubscribeTodos?.();
      unsubscribeFlows?.();
      unsubscribeAllowance();
    });
    client.on("message", (data, binary) => {
      let message: ClientMessage;
      try {
        message = ClientMessage.parse(binary ? undefined : JSON.parse(String(data)));
      } catch {
        client.close(1008, "invalid message");
        return;
      }
      if (message.type === "ping") {
        send({ type: "pong" });
        return;
      }
      if (message.type === "page.activity") {
        if (identity.kind === "person") options.defaults?.allowances?.presence(client, message.visible, message.idleMilliseconds);
        return;
      }
      if (message.type === "unfollow") {
        followed.delete(message.command);
        return;
      }
      if (message.type === "topic.read") {
        options.conversations?.markRead(message.conversation, message.through);
        return;
      }
      if (message.type === "unwatch") {
        watched.delete(message.conversation);
        return;
      }
      if (message.type === "watch.stream") {
        const conversations = options.conversations;
        if (conversations !== undefined) {
          watchingStream = { scope: message.scope, subscription: message.subscription };
          const revision = conversations.historyRevision();
          const reset = message.revision !== undefined && message.revision !== revision;
          if (message.after === undefined || reset) {
            send({ type: "stream.page", ...conversations.stream(undefined, undefined, message.scope), ...streamTag(),
              ...(message.scope === undefined ? {} : { revision }), ...(reset ? { reset: true } : {}) });
          } else if (message.scope !== undefined) {
            const changes = conversations.streamAfter(message.after, message.scope);
            if (message.bounded === true && changes.entries.length > streamPageSize) {
              send({ type: "stream.page", ...conversations.stream(undefined, undefined, message.scope), reset: true, revision, ...streamTag() });
            } else {
              send({ type: "stream.page", ...changes, resumed: true, revision, ...streamTag() });
            }
          } else {
            const { entries, turns } = conversations.streamAfter(message.after);
            for (const turn of turns) {
              send({ type: "turn", turn });
            }
            for (const item of entries) {
              send({ type: "stream.entry", ...item, ...streamTag() });
            }
          }
        }
        return;
      }
      if (message.type === "unwatch.stream") {
        watchingStream = undefined;
        return;
      }
      if (message.type === "read.stream") {
        if (watchingStream !== undefined && options.conversations !== undefined) {
          send({ type: "stream.page", ...options.conversations.stream(message.before, undefined, watchingStream.scope), ...streamTag() });
        }
        return;
      }
      if (message.type === "watch.ticket") {
        watchedTickets.add(message.ticket);
        for (const event of options.work?.events(message.ticket, message.after) ?? []) {
          send({ type: "work", event });
        }
        return;
      }
      if (message.type === "unwatch.ticket") {
        watchedTickets.delete(message.ticket);
        return;
      }
      if (message.type === "watch") {
        const resumed = message.resume === undefined ? undefined : options.conversations?.resume(message.conversation, message.resume);
        if (resumed === undefined) {
          sendTopic(message.conversation, message.from);
        } else {
          watched.set(message.conversation, message.resume?.start ?? resumed.entries[0]?.id);
          send({ type: "topic.resumed", ...resumed });
        }
        return;
      }
      if (message.type === "read.topic") {
        const page = options.conversations?.topicPage(message.conversation, message.before, message.from);
        if (page !== undefined && watched.has(message.conversation)) {
          if (page.entries[0] !== undefined) watched.set(message.conversation, page.entries[0].id);
          send({ type: "topic.page", conversation: message.conversation, through: message.before, ...page });
        }
        return;
      }
      if (message.type === "watch.tool") {
        const entry = options.conversations?.tool(message.conversation, message.entry);
        if (entry !== undefined) {
          openedTools.add(entry.id);
          send({ type: "tool", entry });
        }
        return;
      }
      if (message.type === "unwatch.tool") {
        openedTools.delete(message.entry);
        return;
      }
      followed.add(message.command);
      for (const chunk of options.commands.output(message.command, message.after)) {
        send({ type: "output", chunk });
      }
    });
    send({ type: "hello", protocol: protocolVersion, identity, answersPing: true });
    const peers = peerRelay?.status();
    if (peers?.length) send({ type: "peers", peers: [...peers] });
    if (options.conversations !== undefined) send({ type: "brain", brain: options.conversations.brainStatus() });
    if (options.defaults !== undefined) send({ type: "allowance", allowance: allowanceSnapshot(options.defaults) });
    if (options.waiting !== undefined) {
      send({ type: "waiting", cards: options.waiting.cards() });
    }
    if (options.tickets !== undefined) {
      if (board) send(board.snapshot());
      send({ type: "tickets", recent: options.tickets.history({ limit: 12 }).tickets, tickets: options.tickets.list({ open: true, limit: maximumListLimit }), reviews: options.tickets.reviews() });
    }
    if (options.memories !== undefined) {
      send({ type: "memories", ...options.memories.snapshot() });
    }
    if (options.settings !== undefined) {
      send({ type: "settings", settings: options.settings.snapshot() });
    }
    if (options.schedules !== undefined) send({ type: "schedules.changed", pending: options.schedules.pendingCount() });
  };

  const upgrade = async (request: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> => {
    if (options.loopback && !admitsLoopback(request)) {
      refuseSocket(socket, 403);
      return;
    }
    const path = pathOf(request);
    if (path === peerLinkPath && peerRelay !== undefined) {
      await peerRelay.accept(request, socket, head);
      return;
    }
    if (isBrainPath(path)) {
      if (!isBrain(request)) {
        refuseSocket(socket, 403);
        return;
      }
      if (path !== brainLinkPath) {
        refuseSocket(socket, 404);
        return;
      }
      sockets.handleUpgrade(request, socket, head, (client: WebSocket) => serveBrain(client));
      return;
    }
    if (isRunnerPath(path)) {
      const machine = await runnerMachine(request);
      if (machine === undefined) {
        refuseSocket(socket, 403);
        return;
      }
      if (path !== runnerLinkPath) {
        refuseSocket(socket, 404);
        return;
      }
      sockets.handleUpgrade(request, socket, head, (client: WebSocket) => serveRunner(client, machine));
      return;
    }
    const identity = await authenticate(request);
    if (identity === undefined) {
      refuseSocket(socket, 403);
      return;
    }
    const remote = remotePeerRoute(path);
    if (remote !== undefined && peerRelay !== undefined) {
      if (!isSameOrigin(request)) refuseSocket(socket, 403);
      else peerRelay.upgrade(remote.name, remote.path, request, socket, head);
      return;
    }
    if (path !== socketPath) {
      refuseSocket(socket, 404);
      return;
    }
    sockets.handleUpgrade(request, socket, head, (client: WebSocket) => serveSocket(client, identity));
  };

  const server = createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      const method = request.method ?? "GET";
      const path = URL.parse(request.url ?? "/", "http://hub")?.pathname ?? "<invalid path>";
      const detail = error instanceof Error ? error.stack ?? error.message : String(error);
      const report = options.report ?? ((line) => process.stderr.write(`${line}\n`));
      report(`HTTP ${method} ${path} failed: ${detail}`);
      if (!response.headersSent) {
        sendJson(response, 500, { error: "server_error" }, method === "HEAD");
      } else {
        response.destroy();
      }
    });
  });

  server.on("upgrade", (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on("error", () => socket.destroy());
    upgrade(request, socket, head).catch(() => socket.destroy());
  });

  return {
    server,
    transferChanged,
    listen: (port, host) =>
      new Promise((resolve, reject) => {
        const bind = options.loopback ? loopbackHost(host) : host;
        if (bind === undefined) {
          reject(new Error("The hub must bind to a loopback address when Access is not configured"));
          return;
        }
        const failed = (error: Error) => reject(error);
        server.once("error", failed);
        server.listen(port, bind, () => {
          server.off("error", failed);
          resolve(server.address() as AddressInfo);
        });
      }),
    close: () =>
      new Promise((resolve, reject) => {
        clearTimeout(boardTimer);
        stopBoard?.();
        stopBatch?.();
        stopText?.();
        peerRelay?.close();
        for (const client of sockets.clients) {
          client.terminate();
        }
        sockets.close();
        server.closeAllConnections();
        server.close((error) => (error === undefined ? resolve() : reject(error)));
      }),
  };
}
