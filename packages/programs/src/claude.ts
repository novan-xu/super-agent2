import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { conversationHeader, isNativeImage, providerImageBytes, turnHeader } from "@super-agent2/protocol";
import { z } from "zod";
import { backgroundJobs } from "./background.js";
import type { OpenOptions, ProgramAdapter, ProgramEvent, ProgramHandle, ProgramListener, PromptImage, SteerResult } from "./program.js";
import { exitReason, invocationOf, type LineProcess, spawnLines } from "./process.js";
import { extraMcpVariable, type ProgramSettings, toolTokenVariable } from "./settings.js";
import { boundaryEnvironment, guardedTools, writeGuardScript } from "./write-guard.js";

const keptVariables = new Set(["CLAUDE_CONFIG_DIR", "CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY"]);

export const claudeTokenVariable = "BRAIN_CLAUDE_OAUTH_TOKEN";

export function claudeEnvironment(environment: Readonly<Record<string, string | undefined>>, token: string | null): Record<string, string | undefined> {
  const result: Record<string, string | undefined> = {};
  for (const [name, value] of Object.entries(environment)) {
    if (/^(CLAUDE|ANTHROPIC|MCP_)/.test(name) && !keptVariables.has(name)) {
      continue;
    }
    result[name] = value;
  }
  const oauth = environment[claudeTokenVariable];
  if (oauth !== undefined && oauth !== "") {
    result["CLAUDE_CODE_OAUTH_TOKEN"] = oauth;
  }
  delete result[claudeTokenVariable];
  if (token !== null) {
    result[toolTokenVariable] = token;
  }
  if (process.platform !== "win32" && process.getuid?.() === 0) {
    result["IS_SANDBOX"] = "1";
  }
  return result;
}

export function claudeToolConfig(url: string, conversation: string, turn: string): string {
  return JSON.stringify({
    mcpServers: {
      hub: {
        type: "http",
        url,
        headers: { Authorization: `Bearer \${${toolTokenVariable}}`, [conversationHeader]: conversation, [turnHeader]: turn },
        alwaysLoad: true,
      },
    },
  });
}

export function claudeExtraConfig(options: OpenOptions, local: Record<string, unknown> = {}): string {
  const hub = options.tools === null ? {} : JSON.parse(claudeToolConfig(options.tools.url, options.tools.conversation, options.tools.turn)).mcpServers;
  const extra = Object.fromEntries((options.extraMcp ?? []).map((server, index) => [server.name, { type: "http", url: server.url, headers: { Authorization: `Bearer \${${extraMcpVariable(index)}}` } }]));
  return JSON.stringify({ mcpServers: { ...local, ...hub, ...extra } });
}

const UserMcpConfig = z.object({ mcpServers: z.record(z.string(), z.unknown()) });
const StdioServer = z.looseObject({
  type: z.literal("stdio").optional(),
  command: z.string().refine((command) => command.trim() !== ""),
  args: z.array(z.string()).optional(),
  env: z.record(z.string(), z.string()).optional(),
});

function claudeUserServers(environment: ProgramSettings["environment"], options: OpenOptions): Record<string, unknown> {
  if (options.toolset !== undefined && options.toolset !== "worker") {
    return {};
  }
  const home = environment.CLAUDE_CONFIG_DIR || (process.platform === "win32" ? environment.USERPROFILE || environment.HOME : environment.HOME);
  if (!home) {
    return {};
  }
  let config: unknown;
  try {
    config = JSON.parse(readFileSync(resolve(options.workspace, home, ".claude.json"), "utf8"));
  } catch {
    return {};
  }
  const user = UserMcpConfig.safeParse(config);
  if (!user.success) {
    return {};
  }
  const boundary = options.boundary === undefined ? undefined : boundaryEnvironment(options.boundary);
  const servers: [string, unknown][] = [];
  for (const [name, entry] of Object.entries(user.data.mcpServers)) {
    const server = StdioServer.safeParse(entry);
    if (server.success) {
      servers.push([name, boundary === undefined ? server.data : { ...server.data, env: { ...server.data.env, ...boundary } }]);
    }
  }
  return Object.fromEntries(servers);
}

function claudeSessionMcp(environment: ProgramSettings["environment"], options: OpenOptions): { readonly argument: string; readonly close?: () => void } {
  const local = claudeUserServers(environment, options);
  const config = claudeExtraConfig(options, local);
  if (Object.keys(local).length === 0) {
    return { argument: config };
  }
  const directory = mkdtempSync(join(tmpdir(), "superagent2-claude-mcp-"));
  const close = () => rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
  try {
    const file = join(directory, "mcp.json");
    writeFileSync(file, config, { mode: 0o600 });
    return { argument: file, close };
  } catch (error) {
    close();
    throw error;
  }
}

export function claudeGuardSettings(script: string = writeGuardScript, node: string = process.execPath): string {
  return JSON.stringify({
    hooks: {
      PreToolUse: [{ matcher: guardedTools.join("|"), hooks: [{ type: "command", command: node, args: [script], onFailure: "block" }] }],
    },
  });
}

export function claudeArguments(settings: ProgramSettings, options: OpenOptions, session: { readonly id: string; readonly resume: boolean }, mcpConfig = claudeExtraConfig(options)): string[] {
  return [
    "-p",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--verbose",
    "--include-partial-messages",
    "--model",
    settings.model,
    ...(settings.effort ? ["--effort", settings.effort] : []),
    "--setting-sources",
    "project",
    "--dangerously-skip-permissions",
    ...(options.boundary?.enforcement === "hook" ? ["--settings", claudeGuardSettings()] : []),
    "--mcp-config",
    mcpConfig,
    "--strict-mcp-config",
    ...(options.toolset === "brain" || options.toolset === "classification" ? ["--tools", "Read,Glob,Grep,WebSearch,WebFetch,ToolSearch", "--disable-slash-commands"] : []),
    ...(options.toolset === "mail" ? ["--tools", "", "--disable-slash-commands", "--no-session-persistence"] : []),
    session.resume ? "--resume" : "--session-id",
    session.id,
  ];
}

const Block = z.looseObject({
  type: z.string(),
  text: z.string().optional(),
  id: z.string().optional(),
  name: z.string().optional(),
  input: z.unknown().optional(),
  tool_use_id: z.string().optional(),
  content: z.unknown().optional(),
  is_error: z.boolean().optional(),
});

const CancelResponse = z.object({
  subtype: z.literal("success"),
  request_id: z.string(),
  response: z.object({ cancelled: z.array(z.string()) }),
});

const Output = z.looseObject({
  type: z.string(),
  subtype: z.string().optional(),
  session_id: z.string().optional(),
  model: z.string().optional(),
  parent_tool_use_id: z.string().nullable().optional(),
  api_message_id: z.string().optional(),
  event: z
    .looseObject({
      type: z.string(),
      index: z.number().optional(),
      delta: z.looseObject({ type: z.string(), text: z.string().optional() }).optional(),
    })
    .optional(),
  message: z.looseObject({ id: z.string().optional(), content: z.union([z.string(), z.array(Block)]).optional() }).optional(),
  error: z.string().optional(),
  is_api_error_message: z.boolean().optional(),
  is_error: z.boolean().optional(),
  result: z.string().optional(),
  usage: z.looseObject({ input_tokens: z.number().int().nonnegative().optional(), cache_read_input_tokens: z.number().int().nonnegative().optional(), cache_creation_input_tokens: z.number().int().nonnegative().optional(), output_tokens: z.number().int().nonnegative().optional() }).optional().catch(undefined),
  total_cost_usd: z.number().nonnegative().optional().catch(undefined),
  modelUsage: z.record(z.string(), z.looseObject({ contextWindow: z.number().int().positive().optional() })).optional().catch(undefined),
  errors: z.array(z.string()).optional(),
  terminal_reason: z.string().optional(),
  tasks: z.array(z.looseObject({ task_id: z.string() })).optional().catch(undefined),
  origin: z.looseObject({ kind: z.string() }).optional().catch(undefined),
  user_message_uuid: z.string().optional(),
  user_message_uuids: z.array(z.string()).optional(),
  rate_limit_info: z.looseObject({ status: z.string().optional(), resetsAt: z.number().optional() }).optional(),
});
type Output = z.infer<typeof Output>;

const limitErrors = new Set(["rate_limit", "billing_error", "usage_limit_reached", "model_requires_usage_credits"]);

const unavailableErrors = new Set([
  "authentication_failed",
  "oauth_org_not_allowed",
  "account_on_hold",
  "verification_required",
  "overloaded",
  "server_error",
  "cloud_credential_error",
  "connection_failed",
]);

export function claudeFailure(result: Output, lastError: string | undefined, limitUntil: number | null): ProgramEvent {
  const reason = result.result !== undefined && result.result !== "" ? result.result : (result.errors ?? []).join("; ") || "Claude Code reported an error";
  if ((result.errors ?? []).some((error) => error.includes("No conversation found"))) {
    return { type: "failed", reason, lostSession: true };
  }
  if (lastError !== undefined && limitErrors.has(lastError)) {
    return { type: "unavailable", reason, until: limitUntil, category: "limit" };
  }
  if (limitUntil !== null) {
    return { type: "unavailable", reason, until: limitUntil, category: "limit" };
  }
  if (lastError !== undefined && unavailableErrors.has(lastError)) {
    return { type: "unavailable", reason, until: null, category: lastError === "overloaded" || lastError === "server_error" ? "overload" : "problem" };
  }
  return { type: "failed", reason, lostSession: false };
}

export const claudeImageBytes = providerImageBytes;

export function claudeContent(text: string, images: readonly PromptImage[]): string | Record<string, unknown>[] {
  const blocks: Record<string, unknown>[] = [];
  for (const image of images) {
    if (!isNativeImage(image.mediaType) || image.size > claudeImageBytes) {
      continue;
    }
    try {
      blocks.push({ type: "image", source: { type: "base64", media_type: image.mediaType.toLowerCase(), data: readFileSync(image.path).toString("base64") } });
    } catch {
      continue;
    }
  }
  return blocks.length === 0 ? text : [{ type: "text", text }, ...blocks];
}

function resultText(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .map((part: unknown) => (typeof part === "object" && part !== null && "text" in part && typeof part.text === "string" ? part.text : ""))
      .join("");
  }
  return "";
}

export function claudeAdapter(settings: ProgramSettings): ProgramAdapter {
  return {
    provider: "claude",
    model: settings.model,
    effort: settings.effort,
    open: (options, listener) => openClaude({ ...settings, ...options.selection }, options, listener),
  };
}

function openClaude(settings: ProgramSettings, options: OpenOptions, listener: ProgramListener): ProgramHandle {
  const session = options.session ?? randomUUID();
  const fresh = options.session === null;
  let announced = false;
  let running = false;
  let interruptId: string | undefined;
  let closed = false;
  let lastError: string | undefined;
  let limitUntil: number | null = null;
  const outstanding = new Set<string>();
  const streamed = new Set<string>();
  let blocks = 0;
  let reportedModel: string | undefined;
  const jobs = backgroundJobs();

  const reportUsage = (output: Output) => {
    if (output.usage !== undefined || output.total_cost_usd !== undefined) {
      listener({ type: "usage", input: output.usage?.input_tokens ?? null, cacheRead: output.usage?.cache_read_input_tokens ?? null, cacheWrite: output.usage?.cache_creation_input_tokens ?? null, output: output.usage?.output_tokens ?? null, reasoning: null, costUsd: output.total_cost_usd ?? null });
    }
  };

  const finish = (event: ProgramEvent) => {
    running = false;
    interruptId = undefined;
    outstanding.clear();
    listener(event);
  };

  const onOutput = (raw: unknown) => {
    const parsed = Output.safeParse(raw);
    if (!parsed.success) {
      return;
    }
    const output = parsed.data;
    if (output.type === "system" && output.subtype === "init") {
      if (fresh && !announced) {
        announced = true;
        listener({ type: "session", session });
      }
      if (output.model !== undefined && output.model !== reportedModel) {
        reportedModel = output.model;
        listener({ type: "model", model: output.model, effort: null });
      }
      if (!running && !closed) {
        jobs.beginOwnTurn();
      }
      return;
    }
    if (output.type === "system" && output.subtype === "background_tasks_changed") {
      if (output.tasks === undefined) {
        return;
      }
      const listed = new Set(output.tasks.map((task) => task.task_id));
      const gone = jobs.ids().filter((id) => !listed.has(id));
      for (const id of listed) {
        jobs.add(id);
      }
      if (gone.length > 0 && !running) {
        jobs.expectOwnTurn();
      }
      for (const id of gone) {
        jobs.remove(id);
      }
      return;
    }
    if (output.type === "rate_limit_event") {
      const info = output.rate_limit_info;
      limitUntil = info?.status === "rejected" && info.resetsAt !== undefined ? info.resetsAt * 1000 : null;
      return;
    }
    if (!running && !jobs.ownTurn) {
      return;
    }
    if (output.type === "control_response" && interruptId !== undefined) {
      const reply = CancelResponse.safeParse(output["response"]);
      if (reply.success && reply.data.request_id === interruptId) {
        const cancelled = new Set(reply.data.response.cancelled);
        if (outstanding.size > 0 && [...outstanding].every((id) => cancelled.has(id))) {
          finish({ type: "turn.finished", outcome: "interrupted", applied: false });
        }
      }
      return;
    }
    if (output.type === "stream_event") {
      const event = output.event;
      if (output.parent_tool_use_id === null || output.parent_tool_use_id === undefined) {
        if (event?.type === "content_block_delta" && event.delta?.type === "text_delta" && event.delta.text !== undefined) {
          const message = output.api_message_id ?? "message";
          streamed.add(message);
          listener({ type: "text", block: `${message}:${event.index ?? 0}`, delta: event.delta.text });
        }
      }
      return;
    }
    if (output.type === "assistant") {
      if (output.error !== undefined || output.is_api_error_message === true) {
        lastError = output.error ?? "unknown";
        return;
      }
      const content = output.message?.content;
      if (!Array.isArray(content)) {
        return;
      }
      const message = output.message?.id ?? "message";
      for (const block of content) {
        if (block.type === "tool_use" && block.id !== undefined) {
          listener({ type: "tool.started", call: block.id, name: block.name ?? "tool", input: JSON.stringify(block.input ?? {}) });
        } else if (block.type === "text" && block.text !== undefined && block.text !== "" && !streamed.has(message) && output.parent_tool_use_id == null) {
          blocks += 1;
          listener({ type: "text", block: `${message}:whole:${blocks}`, delta: block.text });
        }
      }
      return;
    }
    if (output.type === "user") {
      const content = output.message?.content;
      if (!Array.isArray(content)) {
        return;
      }
      for (const block of content) {
        if (block.type === "tool_result" && block.tool_use_id !== undefined) {
          listener({ type: "tool.finished", call: block.tool_use_id, output: resultText(block.content), ok: block.is_error !== true });
        }
      }
      return;
    }
    if (output.type === "result") {
      reportUsage(output);
      const selfStarted = output.origin?.kind === "task-notification" && output.user_message_uuids === undefined && output.user_message_uuid === undefined;
      if (selfStarted || !running) {
        jobs.endOwnTurn();
        if (!running || (interruptId === undefined && output.is_error !== true)) {
          return;
        }
      }
      if (interruptId !== undefined) {
        finish({ type: "turn.finished", outcome: "interrupted" });
        return;
      }
      if (output.is_error === true) {
        const failure = claudeFailure(output, lastError, limitUntil);
        lastError = undefined;
        finish(failure);
        return;
      }
      const tokens = (output.modelUsage?.[reportedModel ?? settings.model] ?? output.modelUsage?.[settings.model])?.contextWindow;
      if (tokens !== undefined && options.tools !== null) {
        listener({ type: "capacity", tokens });
      }
      const covered = output.user_message_uuids ?? (output.user_message_uuid === undefined ? [...outstanding] : [output.user_message_uuid]);
      for (const id of covered) {
        outstanding.delete(id);
      }
      if (outstanding.size === 0) {
        finish({ type: "turn.finished", outcome: "completed" });
      }
    }
  };

  const mcp = claudeSessionMcp(settings.environment, options);
  const child: LineProcess = spawnLines(invocationOf(settings.program, claudeArguments(settings, options, { id: session, resume: !fresh }, mcp.argument)), {
    cwd: options.workspace,
    env: { ...claudeEnvironment(settings.environment, options.tools?.token ?? null), ...Object.fromEntries((options.extraMcp ?? []).map((server, index) => [extraMcpVariable(index), server.token])) },
    onMessage: onOutput,
    tree: settings.processTree === true,
    termination: settings.termination,
    log: settings.log,
  });

  void child.exited.then((exit) => {
    mcp.close?.();
    jobs.clear();
    if (closed || !running) {
      running = false;
      return;
    }
    if (interruptId !== undefined) {
      finish({ type: "turn.finished", outcome: "interrupted", applied: false });
    } else {
      finish({ type: "failed", reason: exitReason("claude", exit, child.stderr()), lostSession: /No conversation found/.test(child.stderr()) });
    }
  });

  const send = (text: string, images: readonly PromptImage[]): string => {
    const uuid = randomUUID();
    outstanding.add(uuid);
    child.write({ type: "user", message: { role: "user", content: claudeContent(text, images) }, parent_tool_use_id: null, uuid });
    return uuid;
  };

  return {
    start: (prompt, images = []) => {
      if (!child.alive()) {
        throw new Error(exitReason("claude", { code: null, signal: null }, child.stderr()));
      }
      running = true;
      lastError = undefined;
      send(prompt, images);
    },
    steer: (text, images = []): Promise<SteerResult> => {
      if (!running || interruptId !== undefined || !child.alive()) {
        return Promise.resolve("queued");
      }
      send(text, images);
      return Promise.resolve("steered");
    },
    interrupt: () => {
      if (!running || interruptId !== undefined) {
        return;
      }
      interruptId = randomUUID();
      child.write({ type: "control_request", request_id: interruptId, request: { subtype: "interrupt", cancel_queued: true } });
    },
    close: async () => {
      closed = true;
      jobs.clear();
      child.end();
      child.kill();
      await child.exited;
    },
    processId: () => child.pid,
    background: () => jobs.current(),
  };
}
