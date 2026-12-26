import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ProgramEvent } from "../program.js";

export const fakeCodexSource = `
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
const log = process.env.FAKE_LOG;
const released = (then) => {
  const timer = setInterval(() => {
    if (!existsSync(log + ".release")) return;
    clearInterval(timer);
    then();
  }, 10);
};
const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const record = (entry) => appendFileSync(log, JSON.stringify(entry) + "\\n");
record({ env: { token: process.env.SUPER_AGENT_HUB_TOKEN ?? null } });
let turn = 0;
let active;
let threadId;
const notify = (method, params) => send({ method, params: { threadId, ...params } });
const finish = (status, error = null) => {
  notify("turn/completed", { turn: { id: active, status, error } });
  active = undefined;
};
createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  record(message);
  const { id, method, params } = message;
  if (method === "initialize") return send({ id, result: { userAgent: "fake" } });
  if (method === "command/exec") {
    const files = params.command.slice(3);
    for (const file of process.env.FAKE_SANDBOX === "leaky" ? files : files.filter((file) => params.sandboxPolicy.writableRoots.some((root) => file.startsWith(root)))) writeFileSync(file, "probe");
    return send({ id, result: { exitCode: 0, stdout: "", stderr: "" } });
  }
  if (method === "thread/start") {
    threadId = "thread-new";
    const reported = process.env.FAKE_REPORT_MODEL ? { model: params.model, reasoningEffort: params.config.model_reasoning_effort } : {};
    return send({ id, result: { thread: { id: threadId }, ...reported } });
  }
  if (method === "thread/resume") {
    if (params.threadId === "missing") return send({ id, error: { code: -32600, message: "no rollout found for thread id missing" } });
    threadId = params.threadId;
    return send({ id, result: { thread: { id: threadId } } });
  }
  if (method === "turn/start") {
    turn += 1;
    active = "turn-" + turn;
    send({ id, result: { turn: { id: active, status: "inProgress" } } });
    const text = params.input[0].text;
    const turnId = active;
    notify("turn/started", { turn: { id: turnId } });
    if (text === "limit") {
      notify("account/rateLimits/updated", { rateLimits: { primary: { usedPercent: 100, resetsAt: 1800000000 }, secondary: { usedPercent: 40, resetsAt: 1800500000 }, rateLimitReachedType: "rate_limit_reached" } });
      return finish("failed", { message: "You've hit your usage limit.", codexErrorInfo: "usageLimitExceeded" });
    }
    if (text === "weekly limit") {
      notify("account/rateLimits/updated", { rateLimits: { primary: { usedPercent: 40, resetsAt: 1800000000 }, secondary: { usedPercent: 100, resetsAt: 1800500000 }, rateLimitReachedType: "rate_limit_reached" } });
      notify("account/rateLimits/updated", { rateLimits: { primary: { usedPercent: 41, resetsAt: 1800000000 }, secondary: null, rateLimitReachedType: null } });
      return finish("failed", { message: "You've hit your usage limit.", codexErrorInfo: "usageLimitExceeded" });
    }
    if (text === "drop") return finish("failed", { message: "stream disconnected before completion", codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: null } } });
    if (text === "wait") return;
    if (text === "background") {
      const item = { type: "commandExecution", id: "exec-bg", command: "pnpm test" };
      notify("item/started", { turnId, item: { ...item, status: "inProgress" } });
      released(() => notify("item/completed", { turnId, item: { ...item, status: "completed", aggregatedOutput: "passed", exitCode: 0 } }));
      return finish("completed");
    }
    if (text === "move file") {
      notify("item/started", { turnId, item: { type: "fileChange", id: "patch", changes: [], status: "inProgress" } });
      notify("item/completed", { turnId, item: { type: "fileChange", id: "patch", changes: [{ path: "a.txt", kind: { type: "update", move_path: "b.txt" } }], status: "completed" } });
      return finish("completed");
    }
    if (text === "report capacity") {
      notify("thread/tokenUsage/updated", { threadId, turnId, tokenUsage: { modelContextWindow: 272000 } });
      return finish("completed");
    }
    notify("item/started", { turnId, item: { type: "commandExecution", id: "exec-1", command: "gh pr list", status: "inProgress" } });
    notify("item/commandExecution/outputDelta", { turnId, itemId: "exec-1", delta: "#29 " });
    notify("item/completed", { turnId, item: { type: "commandExecution", id: "exec-1", command: "gh pr list", status: "completed", aggregatedOutput: "#29 open\\n", exitCode: 0 } });
    notify("item/started", { turnId, item: { type: "mcpToolCall", id: "mcp-1", server: "hub", tool: "run_command", arguments: { target: "hub" }, status: "inProgress" } });
    notify("item/completed", { turnId, item: { type: "mcpToolCall", id: "mcp-1", server: "hub", tool: "run_command", arguments: { target: "hub" }, status: "completed", result: { content: [{ type: "text", text: "exited" }] } } });
    notify("item/started", { turnId, item: { type: "agentMessage", id: "msg-1", text: "" } });
    notify("item/agentMessage/delta", { turnId, itemId: "msg-1", delta: "有 " });
    notify("item/agentMessage/delta", { turnId, itemId: "msg-1", delta: "#29" });
    notify("item/completed", { turnId, item: { type: "agentMessage", id: "msg-1", text: "有 #29" } });
    return finish("completed");
  }
  if (method === "turn/steer") {
    if (params.expectedTurnId !== active) return send({ id, error: { code: -32600, message: "no active turn to steer" } });
    send({ id, result: { turnId: active } });
    notify("item/completed", { turnId: active, item: { type: "agentMessage", id: "msg-steer", text: "steered: " + params.input[0].text } });
    return finish("completed");
  }
  if (method === "turn/interrupt") {
    send({ id, result: {} });
    finish("interrupted");
    return notify("item/completed", { turnId: params.turnId, item: { type: "agentMessage", id: "late", text: "late" } });
  }
});
`;

export const fakeDshSource = `
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
const log = process.env.FAKE_LOG;
const released = (then) => {
  const timer = setInterval(() => {
    if (!existsSync(log + ".release")) return;
    clearInterval(timer);
    then();
  }, 10);
};
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\\n");
const record = (entry) => appendFileSync(log, JSON.stringify(entry) + "\\n");
const args = process.argv.slice(2);
record({ args, env: { mode: process.env.DSH_PERMISSION_MODE, token: process.env.SUPER_AGENT_HUB_TOKEN ?? null, conversation: process.env.SUPER_AGENT_CONVERSATION ?? null } });
const listeners = [];
const agents = new Map();
const event = (sessionId, type, data) => {
  send({ method: "session.event", params: { sessionId, event: { type, data } } });
  for (const listener of listeners) listener({ id: sessionId }, { type, data });
};
const status = (sid, value) => {
  agents.get(sid).status = value;
  send({ method: "session.status", params: { sessionId: sid, status: value } });
};
const agentFor = (sid) => {
  if (!agents.has(sid)) {
    agents.set(sid, {
      status: "idle",
      steer: (message) => {
        record({ steered: message.content[0].text, role: message.role, source: message.source.kind });
        event(sid, "assistant/message", { message: { id: "s", content: [{ type: "text", text: "也做了：" + message.content[0].text }] } });
        event(sid, "turn/end", { reason: { kind: "completed" } });
        status(sid, "idle");
      },
      cancel: (cause) => {
        record({ cancelled: cause.kind });
        if (agents.get(sid).turn) event(sid, "turn/end", { reason: { kind: "aborted", reason: cause } });
        status(sid, "idle");
      },
    });
  }
  return agents.get(sid);
};
const patch = readFileSync(args[args.indexOf("--patch") + 1], "utf8");
const control = /id: super-agent2-control\\n +name: (".*")\\n +config:\\n +path: (".*")/.exec(patch);
if (control && !process.env.FAKE_NO_CONTROL) {
  const plugin = await import(pathToFileURL(JSON.parse(control[1])).href);
  await plugin.apply({ agents: { get: (sid) => agents.get(sid) }, on: (name, listener) => { listeners.push(listener); return () => undefined; }, effect: (run) => run() }, { path: JSON.parse(control[2]) });
}
createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  record(message);
  const { id, method, params } = message;
  if (method === "initialize") return send({ id, result: { serverInfo: { name: "fake" } } });
  if (method === "session/resume") {
    if (params.sessionId === "missing") return send({ id, error: { code: -32603, message: "session \\"missing\\" not found" } });
    return send({ id, result: {} });
  }
  if (method === "session/prompt") {
    const text = params.contentBlocks[0].text;
    const sid = params.sessionId;
    const agent = agentFor(sid);
    agent.turn = text !== "early";
    status(sid, "running");
    send({ id, result: { messageId: "m" } });
    if (text === "early") return event(sid, "assistant/message", { message: { id: "e", content: [{ type: "text", text: "preparing" }] } });
    event(sid, "turn/start", { turn: 1 });
    if (text === "report capacity") event(sid, "request/context", { contextWindow: 1000000 });
    if (text === "wait") return event(sid, "assistant/message", { message: { id: "w", content: [{ type: "text", text: "waiting" }] } });
    if (text === "background") {
      event(sid, "job/registered", { jobId: "job-1" });
      event(sid, "turn/end", { reason: { kind: "completed" } });
      status(sid, "idle");
      return released(() => {
        event(sid, "job/settled", { jobId: "job-1" });
        status(sid, "running");
        event(sid, "turn/start", { turn: 2 });
        event(sid, "assistant/message", { message: { id: "own", content: [{ type: "text", text: "job done" }] } });
        event(sid, "turn/end", { reason: { kind: "completed" } });
        status(sid, "idle");
      });
    }
    if (text === "quota") {
      event(sid, "turn/end", { reason: { kind: "error", error: { code: "ACCOUNT_QUOTA", message: "quota exhausted" } } });
      return status(sid, "idle");
    }
    event(sid, "assistant/message", { message: { id: "a1", content: [{ type: "reasoning", text: "" }, { type: "tool-call", id: "call-1", name: "bash" }] } });
    event(sid, "tool/call", { callId: "call-1", name: "bash", arguments: "{\\"command\\":\\"echo hi\\"}" });
    event(sid, "tool/result", { message: { toolCallId: "call-1", content: [{ type: "text", text: "hi\\n" }], isError: false } });
    event(sid, "assistant/message", { message: { id: "a2", content: [{ type: "text", text: "回答：" + text }] } });
    event(sid, "turn/end", { reason: { kind: "completed" } });
    return status(sid, "idle");
  }
});
`;

export const fakeClaudeSource = `
import { appendFileSync, existsSync } from "node:fs";
import { createInterface } from "node:readline";
const log = process.env.FAKE_LOG;
const released = (then) => {
  const timer = setInterval(() => {
    if (!existsSync(log + ".release")) return;
    clearInterval(timer);
    then();
  }, 10);
};
const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const record = (entry) => appendFileSync(log, JSON.stringify(entry) + "\\n");
const args = process.argv.slice(2);
record({ args, env: { token: process.env.SUPER_AGENT_HUB_TOKEN ?? null, host: process.env.CLAUDECODE ?? null, oauth: process.env.CLAUDE_CODE_OAUTH_TOKEN ?? null, brainOauth: process.env.BRAIN_CLAUDE_OAUTH_TOKEN ?? null } });
const resumeAt = args.indexOf("--resume");
const session = resumeAt >= 0 ? args[resumeAt + 1] : args[args.indexOf("--session-id") + 1];
if (session === "missing") {
  send({ type: "result", subtype: "error_during_execution", is_error: true, errors: ["No conversation found with session ID: missing"] });
  process.exit(1);
}
let pending = [];
let mode = "";
const delta = (id, text) => send({ type: "stream_event", parent_tool_use_id: null, api_message_id: id, event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } } });
const result = (uuids, extra = {}) => send({ type: "result", subtype: "success", is_error: false, user_message_uuids: uuids, ...extra });
const jobs = (tasks) => send({ type: "system", subtype: "background_tasks_changed", tasks });
const ownResult = () => send({ type: "result", subtype: "success", is_error: false, origin: { kind: "task-notification" } });
createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  record(message);
  if (message.type === "control_request") {
    if (process.env.FAKE_IGNORE_INTERRUPT) return;
    const reply = (id, cancelled) => send({ type: "control_response", response: { subtype: "success", request_id: id, response: { still_queued: [], cancelled } } });
    if (mode === "queued") {
      reply(message.request_id, pending);
    } else {
      reply("stale-interrupt", pending);
      reply(message.request_id, pending.slice(1));
      send({ type: "result", subtype: "error_during_execution", is_error: true, terminal_reason: "aborted_tools", errors: ["interrupted"] });
    }
    pending = [];
    mode = "";
    return;
  }
  const text = message.message.content;
  if (mode === "own turn") {
    mode = "";
    ownResult();
    send({ type: "system", subtype: "init", session_id: session });
    delta("msg-after", "answer: " + text);
    return result([message.uuid]);
  }
  if (text === "background" || text === "background held") {
    send({ type: "system", subtype: "init", session_id: session });
    jobs([{ task_id: "job-1", task_type: "local_bash" }]);
    result([message.uuid]);
    return released(() => {
      jobs([]);
      send({ type: "system", subtype: "init", session_id: session });
      delta("msg-own", "job done");
      if (text === "background held") mode = "own turn";
      else ownResult();
    });
  }
  if (process.env.FAKE_QUEUE_INPUTS || text === "queued" || mode === "queued") {
    mode = "queued";
    pending.push(message.uuid);
    return;
  }
  if (mode === "wait" && text === "queue while running") {
    pending.push(message.uuid);
    return;
  }
  if (mode === "wait") {
    mode = "";
    delta("msg-steer", "也做了：" + text);
    return result([...pending, message.uuid]);
  }
  if (mode === "split") {
    mode = "";
    result(pending);
    send({ type: "system", subtype: "init", session_id: session });
    delta("msg-next", "接着：" + text);
    return result([message.uuid]);
  }
  send({ type: "system", subtype: "init", session_id: session, ...(process.env.FAKE_REPORT_MODEL ? { model: args[args.indexOf("--model") + 1] } : {}) });
  pending = [message.uuid];
  if (text === "wait" || text === "split") {
    mode = text;
    return delta("msg-wait", "working");
  }
  if (text === "limit") {
    send({ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: 1800000000 } });
    send({ type: "assistant", error: "rate_limit", message: { id: "x", content: [{ type: "text", text: "You've hit your limit" }] } });
    return send({ type: "result", subtype: "success", is_error: true, result: "You've hit your limit", terminal_reason: "api_error" });
  }
  delta("msg-1", "我来");
  delta("msg-1", "查。");
  send({ type: "assistant", parent_tool_use_id: null, message: { id: "msg-1", content: [{ type: "text", text: "我来查。" }] } });
  send({ type: "assistant", parent_tool_use_id: null, message: { id: "msg-2", content: [{ type: "tool_use", id: "toolu-1", name: "mcp__hub__run_command", input: { target: "hub" } }] } });
  send({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu-1", content: [{ type: "text", text: "exited" }], is_error: false }] } });
  send({ type: "assistant", parent_tool_use_id: null, message: { id: "msg-3", content: [{ type: "text", text: "结果是 exited。" }] } });
  return result([message.uuid], text === "report capacity" ? { modelUsage: { "claude-opus-5-5": { contextWindow: 200000 } } } : {});
});
`;

export function writeFake(directory: string, name: string, source: string): string {
  const path = join(directory, name);
  writeFileSync(path, source);
  return path;
}

export function readLog(path: string): Record<string, unknown>[] {
  try {
    return readFileSync(path, "utf8")
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  } catch {
    return [];
  }
}

export class EventLog {
  readonly events: ProgramEvent[] = [];
  private waiters: { readonly check: (events: readonly ProgramEvent[]) => boolean; readonly resolve: () => void }[] = [];

  readonly listener = (event: ProgramEvent): void => {
    this.events.push(event);
    this.waiters = this.waiters.filter((waiter) => {
      if (waiter.check(this.events)) {
        waiter.resolve();
        return false;
      }
      return true;
    });
  };

  until(check: (events: readonly ProgramEvent[]) => boolean): Promise<void> {
    return new Promise((resolve) => {
      if (check(this.events)) {
        resolve();
        return;
      }
      this.waiters.push({ check, resolve });
    });
  }

  ended(count = 1): Promise<void> {
    return this.until(
      (events) => events.filter((event) => event.type === "turn.finished" || event.type === "failed" || event.type === "unavailable").length >= count,
    );
  }
}

export const fakeAntigravitySource = `
import { appendFileSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
const log = process.env.FAKE_LOG;
const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const record = (entry) => appendFileSync(log, JSON.stringify(entry) + "\\n");
const args = process.argv.slice(2);
record({ args, cwd: process.cwd() });
const resumeAt = args.indexOf("--conversation");
const requested = resumeAt >= 0 ? args[resumeAt + 1] : undefined;
const conversation = requested === undefined || requested === "missing" ? "conv-" + process.pid : requested;
send({ event: "init", conversation_id: conversation, init: { model: args[args.indexOf("--model") + 1], cwd: process.cwd(), tools: [] } });
let index = 0;
const step = (update) => send({ event: "step_update", step_update: { conversation_id: conversation, step_index: index, ...update } });
createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  record(message);
  const text = message.message.content;
  const result = (extra) => send({ event: "result", result: { conversation_id: conversation, ...extra } });
  step({ state: "DONE", step_type: "user_input" });
  index += 1;
  const exit = (error) => process.stderr.write(error + "\\n", () => process.exit(1));
  const startup = /^(result|exit) without a conversation (\\d+) times$/.exec(text);
  const sent = () => readFileSync(log, "utf8").split("\\n").filter((entry) => entry.includes(JSON.stringify(text))).length;
  if (startup && sent() <= Number(startup[2])) {
    const error = "backend returned an empty conversation id";
    return startup[1] === "exit" ? exit("Error: " + error) : result({ status: "ERROR", error, finished_reason: "error" });
  }
  if (text === "quota at exit") return exit("Error: RESOURCE_EXHAUSTED (code 429): weekly quota reached");
  if (text === "panic at exit") return exit("panic: runtime error: slice bounds out of range with capacity 3");
  if (text === "wait") return step({ state: "ACTIVE", step_type: "agent_response", text_delta: "working" });
  if (text === "quota") return result({ status: "ERROR", error: "resource exhausted: weekly quota reached", finished_reason: "error" });
  if (text === "broken") return result({ status: "ERROR", error: "the model request failed", finished_reason: "error" });
  step({ state: "ACTIVE", step_type: "tool", tool_name: "write_file", tool_info: { name: "write_file", parameters: { Path: "out.txt" } } });
  step({ state: "DONE", step_type: "tool", tool_name: "write_file", tool_info: { name: "write_file", parameters: { Path: "out.txt" }, output: "1 lines" } });
  index += 1;
  step({ state: "ACTIVE", step_type: "agent_response", text_delta: "译文：" });
  step({ state: "DONE", step_type: "agent_response", text_delta: text + "\\n" });
  index += 1;
  return result({ status: "SUCCESS", response: "译文：" + text + "\\n" });
});
`;
