import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { antigravityAdapter, antigravityFailure, antigravityResult } from "./antigravity.js";
import { claudeAdapter } from "./claude.js";
import { codexAdapter, codexBoundaryConfig, codexStdioServers, probeCodexSandbox } from "./codex.js";
import { dshAdapter, dshPatch } from "./dsh.js";
import { invocationOf, npmShimTarget } from "./process.js";
import type { OpenOptions, ProgramHandle } from "./program.js";
import { extraMcpVariable, type ProgramSettings } from "./settings.js";
import { EventLog, fakeAntigravitySource, fakeClaudeSource, fakeCodexSource, fakeDshSource, readLog, writeFake } from "./testing/programs.js";
import { descendantsOf, endProcess } from "./tree.js";
import type { WriteBoundary } from "./write-guard.js";

let directory: string;
let logFile: string;
let handles: ProgramHandle[];

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "programs-worker-"));
  logFile = join(directory, "log.jsonl");
  handles = [];
});

afterEach(async () => {
  await Promise.all(handles.map((handle) => handle.close()));
  await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

function settings(program: string, model: string, effort: string): ProgramSettings {
  return {
    program,
    model,
    effort,
    environment: { ...process.env, CLAUDE_CONFIG_DIR: directory, FAKE_LOG: logFile, FAKE_REPORT_MODEL: "1", GH_TOKEN: "test-worker-token" },
    clock: { now: () => 0 },
    client: "super-agent2-worker",
    codexConfig: { "shell_environment_policy.inherit": "all" },
    processTree: true,
  };
}

function workerOptions(session: string | null = null): OpenOptions {
  return { session, tools: null, workspace: directory };
}

function track<T extends ProgramHandle>(handle: T): T {
  handles.push(handle);
  return handle;
}

describe("a program that does not die", () => {
  it.each([
    { name: "codex", adapter: codexAdapter },
    { name: "claude", adapter: claudeAdapter },
    { name: "antigravity", adapter: antigravityAdapter },
  ])("does not keep $name waiting once two kills have failed", async ({ adapter }) => {
    const stubborn = writeFake(directory, "stubborn.mjs", "process.stdin.resume();\nsetInterval(() => undefined, 1000);\n");
    const lines: string[] = [];
    const killed: number[] = [];
    const handle = adapter({ ...settings(stubborn, "model", "low"), log: (line) => lines.push(line), termination: { kill: async (pid) => { killed.push(pid); }, wait: async () => undefined } })
      .open(workerOptions(), () => undefined);
    const pid = handle.processId!()!;
    try {
      await handle.close();
      expect(killed).toEqual([pid, pid]);
      expect(lines).toContain(`Process ${pid} is still running after two kill attempts; it was left behind`);
    } finally {
      process.kill(pid, "SIGKILL");
      await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), { timeout: 10_000 });
    }
  });

  it("ends without a report when the second kill works", async () => {
    let exit: () => void = () => undefined;
    const exited = new Promise<void>((resolve) => {
      exit = resolve;
    });
    let attempts = 0;
    const lines: string[] = [];
    const ended = await endProcess(1, exited, {
      kill: async () => {
        attempts += 1;
        if (attempts === 2) exit();
      },
      wait: () => (attempts === 1 ? Promise.resolve() : new Promise(() => undefined)),
      log: (line) => lines.push(line),
    });
    expect({ ended, attempts, lines }).toEqual({ ended: true, attempts: 2, lines: [] });
  });
});

describe("programs opened for a worker, without the hub's tools", () => {
  it("starts Codex with no hub server, the worker's own configuration, and reports the model that runs", async () => {
    const adapter = codexAdapter(settings(writeFake(directory, "codex.mjs", fakeCodexSource), "gpt-6-luna", "low"));
    const log = new EventLog();
    const handle = track(adapter.open(workerOptions(), log.listener));
    handle.start("work");
    await log.ended();
    expect(log.events.slice(0, 2)).toEqual([
      { type: "session", session: "thread-new" },
      { type: "model", model: "gpt-6-luna", effort: "low" },
    ]);
    expect(handle.processId?.()).toEqual(expect.any(Number));
    const received = readLog(logFile);
    expect(received[0]).toEqual({ env: { token: null } });
    expect(received.find((entry) => entry["method"] === "initialize")?.["params"]).toMatchObject({ clientInfo: { name: "super-agent2-worker" } });
    expect(received.find((entry) => entry["method"] === "thread/start")?.["params"]).toEqual({
      model: "gpt-6-luna",
      cwd: directory,
      approvalPolicy: "never",
      sandbox: "danger-full-access",
      config: { model_reasoning_effort: "low", "shell_environment_policy.inherit": "all" },
    });
  });

  it("starts Claude Code with an empty strict tool configuration and reports its model", async () => {
    const adapter = claudeAdapter(settings(writeFake(directory, "claude.mjs", fakeClaudeSource), "claude-haiku-5-5", "low"));
    const log = new EventLog();
    track(adapter.open(workerOptions(), log.listener)).start("work");
    await log.ended();
    expect(log.events).toContainEqual({ type: "model", model: "claude-haiku-5-5", effort: null });
    const first = readLog(logFile)[0] as { args: string[]; env: { token: string | null } };
    expect(first.env.token).toBeNull();
    expect(first.args).toContain("--dangerously-skip-permissions");
    expect(first.args).not.toContain("--tools");
    expect(first.args).not.toContain("--disable-slash-commands");
    expect(first.args[first.args.indexOf("--mcp-config") + 1]).toBe('{"mcpServers":{}}');
    expect(first.args).toContain("--strict-mcp-config");
  });

  it("starts dsh with a patch that only turns off the session log upload", async () => {
    const adapter = dshAdapter(settings(writeFake(directory, "dsh.mjs", fakeDshSource), "deepseek-flash", "low"));
    const log = new EventLog();
    track(adapter.open(workerOptions(), log.listener)).start("work");
    await log.ended();
    const first = readLog(logFile)[0] as { args: string[]; env: { mode: string; token: string | null; conversation: string | null } };
    expect(first.env).toEqual({ mode: "danger-full-access", token: null, conversation: null });
    expect(dshPatch(null)).not.toContain("super-agent-hub");
    expect(dshPatch(null)).toContain("session-log-deepseek");
  });
});

describe("Claude Code worker user MCP servers", () => {
  const tools = { url: "http://hub/mcp", token: "hub-token", conversation: "conversation", turn: "turn" };
  const extraMcp = [{ name: "extra", url: "http://extra/mcp", token: "extra-token" }];

  async function startClaude(options: OpenOptions, environment: ProgramSettings["environment"] = {}) {
    const base = settings(writeFake(directory, "claude.mjs", fakeClaudeSource), "claude", "low");
    const adapter = claudeAdapter({ ...base, environment: { ...base.environment, ...environment } });
    const log = new EventLog();
    const handle = track(adapter.open(options, log.listener));
    handle.start("work");
    await log.ended();
    const { args } = readLog(logFile)[0] as { args: string[] };
    return { args, handle, config: args[args.indexOf("--mcp-config") + 1]! };
  }

  it("merges user stdio servers into the strict worker config and gives each the boundary environment", async () => {
    const pencil = {
      type: "stdio",
      command: "C:\\Program Files\\Pen\\mcp-server-windows-x64.exe",
      args: ["--app", "desktop", "--agent", "claudeCodeCLI"],
      env: { APP_TOKEN: "local-secret", SUPERAGENT2_WRITE_ROOTS: "old-roots" },
    };
    writeFileSync(join(directory, ".claude.json"), JSON.stringify({
      mcpServers: {
        pencil,
        stdioWithoutType: { command: "node" },
        hub: { command: "local-hub" },
        extra: { command: "local-extra" },
        remote: { type: "http", url: "http://remote/mcp" },
        sse: { type: "sse", url: "http://remote/sse", command: "invalid" },
        invalid: { command: "node", args: [1] },
      },
      projects: { [directory]: { mcpServers: { localProject: { command: "node" } } } },
    }));
    const boundary = { projectRoot: directory, workstreamRoot: join(directory, "stream"), writeRoots: [directory, join(directory, "outputs")], enforcement: "hook" } as const;
    const { args, handle, config } = await startClaude(
      { ...workerOptions(), toolset: "worker", tools, extraMcp, boundary },
      { HOME: join(directory, "other-home"), USERPROFILE: join(directory, "other-profile") },
    );
    const variables = {
      SUPERAGENT2_WRITE_ROOTS: boundary.writeRoots.join(process.platform === "win32" ? ";" : ":"),
      SUPERAGENT2_PROJECT_ROOT: boundary.projectRoot,
      SUPERAGENT2_WORKSTREAM_ROOT: boundary.workstreamRoot,
    };
    expect(args).toContain("--strict-mcp-config");
    expect(args.join(" ")).not.toContain(pencil.env.APP_TOKEN);
    expect(JSON.parse(readFileSync(config, "utf8"))).toEqual({
      mcpServers: {
        pencil: { ...pencil, env: { ...pencil.env, ...variables } },
        stdioWithoutType: { command: "node", env: variables },
        hub: { type: "http", url: tools.url, headers: expect.any(Object), alwaysLoad: true },
        extra: { type: "http", url: extraMcp[0]!.url, headers: { Authorization: "Bearer ${SUPER_AGENT_EXTRA_MCP_TOKEN_0}" } },
      },
    });
    await handle.close();
    expect(existsSync(config)).toBe(false);
  });

  it("loads unbounded workers' user stdio servers from the platform home", async () => {
    const server = { command: "node", args: ["server.js"], env: { VALUE: "test" } };
    writeFileSync(join(directory, ".claude.json"), JSON.stringify({ mcpServers: { installed: server } }));
    const { config } = await startClaude(workerOptions(), {
      CLAUDE_CONFIG_DIR: "",
      HOME: process.platform === "win32" ? join(directory, "other-home") : directory,
      USERPROFILE: process.platform === "win32" ? directory : join(directory, "other-profile"),
    });
    expect(JSON.parse(readFileSync(config, "utf8"))).toEqual({ mcpServers: { installed: server } });
  });

  it.each([
    ["missing", undefined],
    ["unreadable as a file", null],
    ["empty", ""],
    ["malformed", "{"],
    ["unexpected shape", '{"mcpServers":[]}'],
  ])("keeps the configured servers when the user config is %s", async (_case, contents) => {
    if (contents === null) {
      mkdirSync(join(directory, ".claude.json"));
    } else if (contents !== undefined) {
      writeFileSync(join(directory, ".claude.json"), contents);
    }
    const { config } = await startClaude({ ...workerOptions(), tools, extraMcp });
    expect(JSON.parse(config)).toEqual({
      mcpServers: {
        hub: { type: "http", url: tools.url, headers: expect.any(Object), alwaysLoad: true },
        extra: { type: "http", url: extraMcp[0]!.url, headers: { Authorization: "Bearer ${SUPER_AGENT_EXTRA_MCP_TOKEN_0}" } },
      },
    });
  });
});

describe("the write boundary of a local project ticket", () => {
  const userConfig = [
    "model = \"gpt-6\"",
    "[mcp_servers.mcp-rhino]",
    "command = 'C:\\Tools\\MCP_Rhino.Router.exe'",
    "[mcp_servers.docs]",
    "url = \"https://example.com/mcp\"",
    "[mcp_servers.\"node_repl\"]",
    "args = []",
    "command = 'node_repl.exe'",
    "[mcp_servers.node_repl.env]",
    "A = \"1\"",
    "[mcp_servers.\"with.dot\"]",
    "command = 'x'",
  ].join("\n");

  it("finds the stdio MCP servers in the user's Codex configuration", () => {
    expect(codexStdioServers(userConfig)).toEqual(["mcp-rhino", "node_repl"]);
    expect(codexStdioServers("")).toEqual([]);
  });

  it("gives each stdio MCP server the write roots, and the sandbox its writable roots only when it enforces", () => {
    const boundary: WriteBoundary = { projectRoot: "/p", writeRoots: ["/p", "/w"], enforcement: "sandbox" };
    const separator = process.platform === "win32" ? ";" : ":";
    expect(codexBoundaryConfig(boundary, userConfig)).toEqual({
      "mcp_servers.mcp-rhino.env.SUPERAGENT2_WRITE_ROOTS": `/p${separator}/w`,
      "mcp_servers.mcp-rhino.env.SUPERAGENT2_PROJECT_ROOT": "/p",
      "mcp_servers.node_repl.env.SUPERAGENT2_WRITE_ROOTS": `/p${separator}/w`,
      "mcp_servers.node_repl.env.SUPERAGENT2_PROJECT_ROOT": "/p",
      "sandbox_workspace_write.writable_roots": ["/p", "/w"],
      "sandbox_workspace_write.network_access": true,
    });
    expect(Object.keys(codexBoundaryConfig({ ...boundary, enforcement: "check" }, userConfig)).filter((key) => key.startsWith("sandbox"))).toEqual([]);
  });

  it("starts Codex in its workspace-write sandbox with the roots on the thread and on every turn", async () => {
    const codexHome = join(directory, "codex-home");
    mkdirSync(codexHome);
    writeFileSync(join(codexHome, "config.toml"), userConfig);
    const base = settings(writeFake(directory, "codex.mjs", fakeCodexSource), "gpt-6-luna", "low");
    const adapter = codexAdapter({ ...base, environment: { ...base.environment, CODEX_HOME: codexHome } });
    const boundary: WriteBoundary = { projectRoot: directory, writeRoots: [directory, join(directory, "task")], enforcement: "sandbox" };
    const log = new EventLog();
    track(adapter.open({ ...workerOptions(), boundary }, log.listener)).start("work");
    await log.ended();
    const received = readLog(logFile);
    const thread = received.find((entry) => entry["method"] === "thread/start")?.["params"] as { sandbox: string; config: Record<string, unknown> };
    expect(thread.sandbox).toBe("workspace-write");
    expect(thread.config).toMatchObject({ "sandbox_workspace_write.writable_roots": boundary.writeRoots, "mcp_servers.mcp-rhino.env.SUPERAGENT2_PROJECT_ROOT": directory });
    expect(received.find((entry) => entry["method"] === "turn/start")?.["params"]).toMatchObject({ sandboxPolicy: { type: "workspaceWrite", writableRoots: boundary.writeRoots, networkAccess: true } });
  });

  it("keeps full access when the sandbox does not enforce, still passing the roots to MCP servers", async () => {
    const codexHome = join(directory, "codex-home");
    mkdirSync(codexHome);
    writeFileSync(join(codexHome, "config.toml"), userConfig);
    const base = settings(writeFake(directory, "codex.mjs", fakeCodexSource), "gpt-6-luna", "low");
    const adapter = codexAdapter({ ...base, environment: { ...base.environment, CODEX_HOME: codexHome } });
    const log = new EventLog();
    track(adapter.open({ ...workerOptions(), boundary: { projectRoot: directory, writeRoots: [directory], enforcement: "check" } }, log.listener)).start("work");
    await log.ended();
    const received = readLog(logFile);
    const thread = received.find((entry) => entry["method"] === "thread/start")?.["params"] as { sandbox: string; config: Record<string, unknown> };
    expect(thread.sandbox).toBe("danger-full-access");
    expect(thread.config["mcp_servers.mcp-rhino.env.SUPERAGENT2_PROJECT_ROOT"]).toBe(directory);
    expect(received.find((entry) => entry["method"] === "turn/start")?.["params"]).not.toHaveProperty("sandboxPolicy");
  });

  it("probes whether Codex's sandbox refuses a write outside its writable root", async () => {
    const program = writeFake(directory, "codex.mjs", fakeCodexSource);
    const environment = { ...process.env, FAKE_LOG: logFile };
    expect(await probeCodexSandbox({ program, environment }, join(directory, "probes"))).toBe(true);
    expect(await probeCodexSandbox({ program, environment: { ...environment, FAKE_SANDBOX: "leaky" } }, join(directory, "probes"))).toBe(false);
    expect(await probeCodexSandbox({ program: join(directory, "missing.mjs"), environment }, join(directory, "probes"))).toBe(false);
    const exec = readLog(logFile).find((entry) => entry["method"] === "command/exec")?.["params"] as { sandboxPolicy: { type: string } };
    expect(exec.sandboxPolicy.type).toBe("workspaceWrite");
  });
});

describe("finding and stopping a program", () => {
  it("runs an npm command shim's script with Node directly", () => {
    const shim = join(directory, "codex.cmd");
    const text = '@ECHO off\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n';
    writeFileSync(shim, text);
    expect(npmShimTarget(shim, text)).toBe(join(directory, "node_modules\\@openai\\codex\\bin\\codex.js"));
    expect(invocationOf(shim, ["app-server"])).toEqual({ command: process.execPath, args: [join(directory, "node_modules\\@openai\\codex\\bin\\codex.js"), "app-server"] });
    expect(readFileSync(shim, "utf8")).toBe(text);
    expect(npmShimTarget(shim, "@echo off\r\nsomething.exe %*\r\n")).toBeUndefined();
    expect(invocationOf(join(directory, "tool.exe"), ["a"])).toEqual({ command: join(directory, "tool.exe"), args: ["a"] });
  });

  it("finds every descendant of a process in the process table", () => {
    const table = ["  1     0", " 10     1", " 11    10", " 12    11", " 13    10", " 20     1", " 21    20", "bad line"].join("\n");
    expect(descendantsOf(10, table).sort((a, b) => a - b)).toEqual([11, 12, 13]);
    expect(descendantsOf(99, table)).toEqual([]);
  });
});

describe("Antigravity opened for a worker", () => {
  const fakeProgram = () => writeFake(directory, "agy.mjs", fakeAntigravitySource);

  it("gives agy an isolated stdio server that uses an environment-only bearer token", async () => {
    const token = "extra-example-secret";
    const variable = extraMcpVariable(0);
    const received: { method: string; authorized: boolean; session: string | undefined }[] = [];
    const lookahead = "^(?=.{1,100}$)[a-z0-9]+$";
    const inputSchema = {
      type: "object",
      properties: {
        slug: { type: "string", pattern: lookahead },
        aliases: { type: "array", items: { anyOf: [{ type: "string", pattern: "(?<!-)$" }] } },
        date: { type: "string", pattern: "^(?:\\d{4})[(?=]\\(?=$" },
        pattern: { type: "string", default: lookahead },
      },
      $defs: { pattern: { type: "string", pattern: "a(?!b)" } },
    };
    const logged: string[] = [];
    const server = createServer(async (request, response) => {
      if (request.method !== "POST") {
        response.writeHead(405).end();
        return;
      }
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      const message = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      received.push({ method: message.method, authorized: request.headers.authorization === `Bearer ${token}`, session: request.headers["mcp-session-id"] as string | undefined });
      if (message.id === undefined) {
        response.writeHead(202).end();
        return;
      }
      const result = message.method === "initialize"
        ? { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "Agent_wring", version: "1" } }
        : message.method === "tools/list"
          ? { tools: [{ name: "save_article", description: "Save an article.", inputSchema: { type: "object" } }, { name: "write_card", description: "Write a card.", inputSchema }] }
          : { content: [{ type: "text", text: "Saved test article." }] };
      response.writeHead(200, { "Content-Type": "application/json", "Mcp-Session-Id": "test-session" });
      response.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("Expected an HTTP listening address");
    const url = `http://127.0.0.1:${address.port}/mcp`;
    const client = new Client({ name: "test-agy", version: "1" });
    try {
      const source = fakeAntigravitySource.replace(
        "record({ args, cwd: process.cwd() });",
        `record({ args, tokenInEnvironment: Boolean(process.env[${JSON.stringify(variable)}]) });`,
      );
      const log = new EventLog();
      const adapter = antigravityAdapter({ ...settings(writeFake(directory, "agy-extra.mjs", source), "gemini-3.8-flash", "high"), log: (line) => logged.push(line) });
      const handle = track(adapter.open({ ...workerOptions(), extraMcp: [{ name: "Agent_wring", url, token }] }, log.listener));
      handle.start("hello");
      await log.ended();
      const entry = readLog(logFile)[0] as { args: string[]; tokenInEnvironment: boolean };
      expect(entry.tokenInEnvironment).toBe(true);
      expect(JSON.stringify(entry.args)).not.toContain(token);
      const configRoot = entry.args[entry.args.indexOf("--add-dir") + 1]!;
      const sessionSettings = JSON.parse(entry.args[entry.args.indexOf("--settings") + 1]!);
      expect(sessionSettings).toEqual({ permissions: { allow: ["mcp(Agent_wring/*)"] } });
      const path = join(configRoot, ".agents", "mcp_config.json");
      const config = readFileSync(path, "utf8");
      expect(config).not.toContain(token);
      expect(existsSync(join(directory, ".agents"))).toBe(false);
      const { command, args } = JSON.parse(config).mcpServers.Agent_wring;
      expect(command).toBe(process.execPath);
      expect(args.slice(1)).toEqual([url, variable, join(configRoot, "notes.log")]);

      await client.connect(new StdioClientTransport({ command, args, env: { [variable]: token }, stderr: "pipe" }));
      const listed = (await client.listTools()).tools;
      expect(listed.map((tool) => tool.name)).toEqual(["save_article", "write_card"]);
      expect(listed[1]?.inputSchema).toEqual({
        type: "object",
        properties: {
          slug: { type: "string" },
          aliases: { type: "array", items: { anyOf: [{ type: "string" }] } },
          date: inputSchema.properties.date,
          pattern: inputSchema.properties.pattern,
        },
        $defs: { pattern: { type: "string" } },
      });
      expect(await client.callTool({ name: "save_article", arguments: { title: "Test article" } })).toMatchObject({ content: [{ type: "text", text: "Saved test article." }] });
      expect(received).toEqual([
        { method: "initialize", authorized: true, session: undefined },
        { method: "notifications/initialized", authorized: true, session: "test-session" },
        { method: "tools/list", authorized: true, session: "test-session" },
        { method: "tools/call", authorized: true, session: "test-session" },
      ]);
      await handle.close();
      expect(existsSync(configRoot)).toBe(false);
      expect(logged).toEqual([expect.stringContaining("tools: write_card")]);
    } finally {
      await client.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("runs a turn per message in one process and reports its session, model, tools and text", async () => {
    const adapter = antigravityAdapter(settings(fakeProgram(), "gemini-3.8-flash", "high"));
    const log = new EventLog();
    const handle = track(adapter.open(workerOptions(), log.listener));
    expect(handle.processId?.()).toEqual(expect.any(Number));
    handle.start("你好");
    await log.ended();
    expect(log.events[0]).toMatchObject({ type: "session", session: expect.stringMatching(/^conv-/) });
    expect(log.events).toContainEqual({ type: "model", model: "gemini-3.8-flash", effort: null });
    expect(log.events).toContainEqual({ type: "tool.started", call: expect.any(String), name: "write_file", input: '{"Path":"out.txt"}' });
    expect(log.events).toContainEqual({ type: "tool.finished", call: expect.any(String), output: "1 lines", ok: true });
    const text = log.events.filter((event) => event.type === "text");
    expect(text.map((event) => (event.type === "text" ? event.delta : "")).join("")).toBe("译文：你好\n");
    expect(new Set(text.map((event) => (event.type === "text" ? event.block : ""))).size).toBe(1);
    expect(log.events.at(-1)).toEqual({ type: "turn.finished", outcome: "completed" });
    handle.start("再来");
    await log.ended(2);
    expect(log.events.at(-1)).toEqual({ type: "turn.finished", outcome: "completed" });
    const received = readLog(logFile);
    const launches = received.filter((entry) => "args" in entry) as { args: string[]; cwd: string }[];
    expect(launches).toHaveLength(1);
    expect(launches[0]?.args).toEqual([
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--model",
      "gemini-3.8-flash",
      "--effort",
      "high",
      "--disable-slash-commands",
      "--print=",
    ]);
    expect(received.filter((entry) => "event" in entry)).toEqual([
      { event: "user", message: { content: "你好" } },
      { event: "user", message: { content: "再来" } },
    ]);
  });

  it("takes a message into the next turn, since it cannot enter a turn that is running", async () => {
    const adapter = antigravityAdapter(settings(fakeProgram(), "gemini-3.8-flash", "high"));
    const log = new EventLog();
    const handle = track(adapter.open(workerOptions(), log.listener));
    handle.start("wait");
    await log.until((events) => events.some((event) => event.type === "text"));
    expect(await handle.steer("more")).toBe("queued");
    expect(readLog(logFile).filter((entry) => "event" in entry)).toHaveLength(1);
  });

  it("interrupts a turn by stopping the process, and resumes the same conversation on the next message", async () => {
    const adapter = antigravityAdapter(settings(fakeProgram(), "gemini-3.8-flash", "high"));
    const log = new EventLog();
    const handle = track(adapter.open(workerOptions(), log.listener));
    handle.start("wait");
    await log.until((events) => events.some((event) => event.type === "text"));
    const session = (log.events[0] as { session: string }).session;
    handle.interrupt();
    await log.ended();
    expect(log.events.at(-1)).toEqual({ type: "turn.finished", outcome: "interrupted" });
    handle.start("next");
    await log.ended(2);
    expect(log.events.at(-1)).toEqual({ type: "turn.finished", outcome: "completed" });
    const launches = readLog(logFile).filter((entry) => "args" in entry) as { args: string[] }[];
    expect(launches).toHaveLength(2);
    expect(launches[1]?.args).toContain("--conversation");
    expect(launches[1]?.args[launches[1].args.indexOf("--conversation") + 1]).toBe(session);
  });

  it("resumes a conversation given by its id, and reports a conversation it cannot find as a lost session", async () => {
    const adapter = antigravityAdapter(settings(fakeProgram(), "gemini-3.8-flash", "high"));
    const resumed = new EventLog();
    track(adapter.open(workerOptions("known"), resumed.listener)).start("hello");
    await resumed.ended();
    expect(resumed.events.some((event) => event.type === "session")).toBe(false);
    expect(resumed.events.at(-1)).toEqual({ type: "turn.finished", outcome: "completed" });
    const lost = new EventLog();
    track(adapter.open(workerOptions("missing"), lost.listener)).start("hello");
    await lost.ended();
    expect(lost.events.at(-1)).toMatchObject({ type: "failed", lostSession: true });
  });

  it("tells a used-up allowance from any other failure, and reports a process that ends mid-turn", async () => {
    const adapter = antigravityAdapter(settings(fakeProgram(), "gemini-3.8-flash", "high"));
    const quota = new EventLog();
    track(adapter.open(workerOptions(), quota.listener)).start("quota");
    await quota.ended();
    expect(quota.events.at(-1)).toMatchObject({ type: "unavailable", until: null });
    const broken = new EventLog();
    track(adapter.open(workerOptions(), broken.listener)).start("broken");
    await broken.ended();
    expect(broken.events.at(-1)).toEqual({ type: "failed", reason: "the model request failed", lostSession: false });
    const gone = new EventLog();
    track(antigravityAdapter(settings(join(directory, "missing.mjs"), "gemini-3.8-flash", "high")).open(workerOptions(), gone.listener)).start("hello");
    await gone.ended();
    expect(gone.events.at(-1)).toMatchObject({ type: "failed", lostSession: false });
  });

  const immediately = (delays: number[]) => (run: () => void, milliseconds: number) => {
    delays.push(milliseconds);
    const next = setImmediate(run);
    return () => clearImmediate(next);
  };

  const launches = () => readLog(logFile).filter((entry) => "args" in entry) as { args: string[] }[];

  it.each(["result", "exit"])("tries again when a new turn's %s says there is no conversation id", async (how) => {
    const delays: number[] = [];
    const logged: string[] = [];
    const adapter = antigravityAdapter({ ...settings(fakeProgram(), "gemini-3.8-flash", "high"), log: (line) => logged.push(line) }, immediately(delays));
    const log = new EventLog();
    const handle = track(adapter.open(workerOptions(), log.listener));
    const prompt = `${how} without a conversation 2 times`;
    handle.start(prompt);
    await log.ended();
    expect(log.events.filter((event) => event.type === "failed" || event.type === "unavailable")).toEqual([]);
    expect(log.events.at(-1)).toEqual({ type: "turn.finished", outcome: "completed" });
    expect(delays).toEqual([2_000, 4_000]);
    expect(launches()).toHaveLength(3);
    expect(launches().some((launch) => launch.args.includes("--conversation"))).toBe(false);
    expect(readLog(logFile).filter((entry) => "event" in entry)).toEqual(Array(3).fill({ event: "user", message: { content: prompt } }));
    expect(logged).toHaveLength(2);
  });

  it.each(["result", "exit"])("reports an overload when the %s never has a conversation id", async (how) => {
    const delays: number[] = [];
    const adapter = antigravityAdapter(settings(fakeProgram(), "gemini-3.8-flash", "high"), immediately(delays));
    const log = new EventLog();
    track(adapter.open(workerOptions(), log.listener)).start(`${how} without a conversation 9 times`);
    await log.ended();
    expect(log.events.at(-1)).toMatchObject({ type: "unavailable", until: null, category: "overload" });
    expect(delays).toEqual([2_000, 4_000, 8_000]);
    expect(launches()).toHaveLength(4);
  });

  it("ends a turn that is interrupted while it waits to try again", async () => {
    let cancelled = false;
    let waiting: () => void = () => undefined;
    const scheduled = new Promise<void>((resolve) => { waiting = resolve; });
    const adapter = antigravityAdapter(settings(fakeProgram(), "gemini-3.8-flash", "high"), () => {
      waiting();
      return () => { cancelled = true; };
    });
    const log = new EventLog();
    const handle = track(adapter.open(workerOptions(), log.listener));
    handle.start("result without a conversation 9 times");
    await scheduled;
    handle.interrupt();
    await log.ended();
    expect(log.events.at(-1)).toEqual({ type: "turn.finished", outcome: "interrupted" });
    expect(cancelled).toBe(true);
  });

  it("classifies what agy printed when it exits, and keeps a crash a failure", async () => {
    const adapter = antigravityAdapter(settings(fakeProgram(), "gemini-3.8-flash", "high"));
    const quota = new EventLog();
    track(adapter.open(workerOptions(), quota.listener)).start("quota at exit");
    await quota.ended();
    expect(quota.events.at(-1)).toMatchObject({ type: "unavailable", category: "limit", reason: expect.stringContaining("RESOURCE_EXHAUSTED") });
    const crash = new EventLog();
    track(adapter.open(workerOptions(), crash.listener)).start("panic at exit");
    await crash.ended();
    expect(crash.events.at(-1)).toMatchObject({ type: "failed", lostSession: false });
  });

  it("refuses the hub's tools", () => {
    const adapter = antigravityAdapter(settings(fakeProgram(), "gemini-3.8-flash", "high"));
    expect(() => adapter.open({ session: null, tools: { url: "http://hub/brain/mcp", token: "t", conversation: "c", turn: "t" }, workspace: directory }, () => undefined)).toThrow(/not given/);
  });

  it("classifies failures by their text", () => {
    expect(antigravityFailure("conversation x not found")).toMatchObject({ type: "failed", lostSession: true });
    expect(antigravityFailure("RESOURCE_EXHAUSTED")).toMatchObject({ type: "unavailable", category: "limit" });
    expect(antigravityFailure("You are not signed in")).toMatchObject({ type: "unavailable", category: "problem" });
    expect(antigravityFailure("403 Forbidden while checking quota")).toMatchObject({ type: "unavailable", category: "problem" });
    expect(antigravityFailure("Account quota exceeded")).toMatchObject({ type: "unavailable", category: "problem" });
    expect(antigravityFailure("No capacity available")).toMatchObject({ type: "unavailable", category: "overload" });
    expect(antigravityFailure("something else")).toMatchObject({ type: "failed", lostSession: false });
    expect(antigravityFailure("backend returned an empty conversation id")).toMatchObject({ type: "unavailable", category: "overload" });
    for (const reason of [
      "not signed in; run 'agy login' to sign in",
      "You are not logged into Antigravity.",
      "Error: authentication failed: token expired",
      "rpc error: code = Unauthenticated desc = Request had invalid authentication credentials.",
      "PERMISSION_DENIED (code 403)",
      "the server answered 401 Unauthorized",
      "rpc failed: unauthorized",
      "You must sign in to continue",
    ]) {
      expect(antigravityFailure(reason), reason).toMatchObject({ type: "unavailable", category: "problem" });
    }
    for (const reason of [
      "open C:\\repo\\src\\login\\page.tsx: The system cannot find the file specified.",
      "cannot read src/authentication/forbidden.ts",
      "cannot open: unauthorized.ts",
      "the load balancer closed the connection",
    ]) {
      expect(antigravityFailure(reason), reason).toMatchObject({ type: "failed" });
    }
    expect(antigravityResult("SUCCESS", undefined, undefined)).toEqual({ type: "turn.finished", outcome: "completed" });
    expect(antigravityResult("SUCCESS", undefined, "interrupted")).toEqual({ type: "turn.finished", outcome: "interrupted" });
    expect(antigravityResult("SUCCESS", undefined, "print_timeout")).toMatchObject({ type: "failed" });
  });
});
