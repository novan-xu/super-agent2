import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, statSync } from "node:fs";
import { delimiter, join } from "node:path";
import type { ProgramId, ProgramModel, ProgramReport } from "@super-agent2/protocol";
import { z } from "zod";


export interface CaptureOptions {
  readonly input?: string;
  readonly until?: (line: string) => boolean;
  readonly stderr?: boolean;
  readonly limitMilliseconds?: number;
  readonly failureOutput?: boolean;
}

export interface Prober {
  find(executable: string): string | undefined;
  capture(path: string, args: readonly string[], options?: CaptureOptions): Promise<string>;
  settled?(path: string): Promise<void>;
}

export interface ProgramDefinition {
  readonly id: ProgramId;
  readonly executable: string;
  readonly versionArgs: readonly string[];
  readonly version: (output: string) => string | null;
  readonly models?: (prober: Prober, path: string) => Promise<ProgramModel[]>;
  readonly configured?: readonly ProgramModel[];
}

export type SignIn = { readonly signedIn: boolean } | { readonly signedIn: null; readonly reason: string };

export type CheckSignIn = (id: ProgramId, path: string, version: string | null) => Promise<SignIn | undefined>;

export interface ProgramProbe {
  readonly report: ProgramReport;
  readonly doubt: string | null;
  readonly milliseconds: number;
}

export class CaptureError extends Error {
  constructor(message: string, readonly kind: "timeout" | "exit" | "spawn", readonly output: string) {
    super(message);
    this.name = "CaptureError";
  }
}

const effortLevels = ["off", "none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"];

function firstLine(output: string): string | null {
  const line = output.split(/\r?\n/).find((item) => item.trim() !== "");
  return line === undefined ? null : line.trim();
}

const CodexCatalog = z.object({
  models: z.array(
    z.looseObject({
      slug: z.string().min(1),
      visibility: z.string().optional(),
      supported_reasoning_levels: z.array(z.looseObject({ effort: z.string().min(1) })).optional(),
    }),
  ),
});

export function codexModels(output: string): ProgramModel[] {
  const start = output.indexOf("{");
  const catalog = CodexCatalog.parse(JSON.parse(output.slice(start)));
  return catalog.models
    .filter((model) => model.visibility === undefined || model.visibility === "list")
    .map((model) => ({ id: model.slug, efforts: (model.supported_reasoning_levels ?? []).map((level) => level.effort) }));
}

const ClaudeInitialize = z.looseObject({
  type: z.literal("control_response"),
  response: z.looseObject({
    subtype: z.literal("success"),
    request_id: z.string(),
    response: z.looseObject({
      models: z.array(
        z.looseObject({
          value: z.string().min(1),
          resolvedModel: z.string().min(1).optional(),
          supportsEffort: z.boolean().optional(),
          supportedEffortLevels: z.array(z.string().min(1)).optional(),
        }),
      ),
    }),
  }),
});

export const claudeInitializeRequest = { type: "control_request", request_id: "superagent2-models", request: { subtype: "initialize" } };

export function claudeModels(output: string): ProgramModel[] {
  for (const line of output.split(/\r?\n/)) {
    if (!line.includes("control_response")) {
      continue;
    }
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      continue;
    }
    const parsed = ClaudeInitialize.safeParse(value);
    if (!parsed.success || parsed.data.response.request_id !== claudeInitializeRequest.request_id) {
      continue;
    }
    const models = new Map<string, ProgramModel>();
    for (const model of parsed.data.response.response.models) {
      const id = model.resolvedModel ?? model.value;
      if (!models.has(id)) {
        models.set(id, { id, efforts: model.supportsEffort === false ? [] : (model.supportedEffortLevels ?? []) });
      }
    }
    return [...models.values()];
  }
  throw new Error("Claude Code did not answer the initialize request with its models");
}

export function antigravityEfforts(help: string): string[] {
  const line = help.split(/\r?\n/).find((item) => /^\s*--effort\b/.test(item));
  const match = line === undefined ? null : /\(([a-z|]+)\)/.exec(line);
  return match?.[1] === undefined ? [] : match[1].split("|").filter((effort) => effort !== "");
}

export function antigravityModels(listing: string, efforts: readonly string[]): ProgramModel[] {
  const models = new Map<string, string[]>();
  for (const raw of listing.split(/\r?\n/)) {
    const id = raw.split("\t")[0]?.trim() ?? "";
    if (id === "" || /\s/.test(id) || !raw.includes("\t")) {
      continue;
    }
    const suffix = /^(.+)-([a-z]+)$/.exec(id);
    const level = suffix?.[2];
    if (suffix?.[1] !== undefined && level !== undefined && effortLevels.includes(level)) {
      const levels = models.get(suffix[1]) ?? [];
      levels.push(level);
      models.set(suffix[1], levels);
      continue;
    }
    models.set(id, [...efforts]);
  }
  return [...models.entries()].map(([id, levels]) => ({
    id,
    efforts: [...levels].sort((a, b) => effortLevels.indexOf(a) - effortLevels.indexOf(b)),
  }));
}

export const defaultDshModels: readonly ProgramModel[] = [{ id: "deepseek-flash", efforts: ["off", "low", "high", "max"] }];

export function programDefinitions(configured: Readonly<Partial<Record<ProgramId, readonly ProgramModel[]>>>): ProgramDefinition[] {
  const withConfiguration = (definition: ProgramDefinition): ProgramDefinition => {
    const models = configured[definition.id];
    if (models === undefined) {
      return definition;
    }
    const { models: _ignored, ...rest } = definition;
    return { ...rest, configured: models };
  };
  return [
    withConfiguration({
      id: "codex",
      executable: "codex",
      versionArgs: ["--version"],
      version: (output) => firstLine(output)?.replace(/^codex-cli\s+/, "") ?? null,
      models: async (prober, path) => codexModels(await prober.capture(path, ["debug", "models"])),
    }),
    withConfiguration({
      id: "claude",
      executable: "claude",
      versionArgs: ["--version"],
      version: (output) => firstLine(output)?.split(/\s+/)[0] ?? null,
      models: async (prober, path) =>
        claudeModels(
          await prober.capture(path, ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"], {
            input: `${JSON.stringify(claudeInitializeRequest)}\n`,
            until: (line) => line.includes(claudeInitializeRequest.request_id),
          }),
        ),
    }),
    withConfiguration({
      id: "dsh",
      executable: "dsh",
      versionArgs: ["--version"],
      version: firstLine,
      configured: defaultDshModels,
    }),
    withConfiguration({
      id: "antigravity",
      executable: "agy",
      versionArgs: ["--version"],
      version: firstLine,
      models: async (prober, path) => {
        const efforts = antigravityEfforts(await prober.capture(path, ["--help"], { stderr: true }));
        return antigravityModels(await prober.capture(path, ["models"]), efforts);
      },
    }),
  ];
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function inspect(definition: ProgramDefinition, prober: Prober, checkSignIn?: CheckSignIn): Promise<{ report: ProgramReport; doubt: string | null }> {
  const path = prober.find(definition.executable);
  if (path === undefined) {
    return { report: { id: definition.id, installed: false, path: null, version: null, models: [], source: "none", problem: null }, doubt: null };
  }
  let version: string | null = null;
  const problems: string[] = [];
  try {
    version = definition.version(await prober.capture(path, definition.versionArgs));
  } catch (error) {
    problems.push(`version: ${messageOf(error)}`);
  }
  const signIn = checkSignIn === undefined ? undefined : await checkSignIn(definition.id, path, version);
  if (signIn !== undefined && signIn.signedIn !== true) {
    const doubt = signIn.signedIn === null ? `sign-in check: ${signIn.reason}` : null;
    if (doubt !== null) problems.push(doubt);
    return { report: { id: definition.id, installed: true, signedIn: false, path, version, models: [], source: "none", problem: problems.length > 0 ? problems.join("; ") : null }, doubt };
  }
  const account = signIn === undefined ? {} : { signedIn: true };
  if (definition.models === undefined) {
    return {
      report: { id: definition.id, installed: true, ...account, path, version, models: [...(definition.configured ?? [])], source: "configuration", problem: problems.length > 0 ? problems.join("; ") : null },
      doubt: null,
    };
  }
  try {
    const models = await definition.models(prober, path);
    return { report: { id: definition.id, installed: true, ...account, path, version, models, source: "program", problem: problems.length > 0 ? problems.join("; ") : null }, doubt: null };
  } catch (error) {
    const doubt = `models: ${messageOf(error)}`;
    problems.push(doubt);
    return { report: { id: definition.id, installed: true, ...account, path, version, models: [], source: "none", problem: problems.join("; ") }, doubt };
  }
}

export async function inspectProgram(definition: ProgramDefinition, prober: Prober, checkSignIn?: CheckSignIn, now: () => number = Date.now): Promise<ProgramProbe> {
  const started = now();
  try {
    const { report, doubt } = await inspect(definition, prober, checkSignIn);
    return { report, doubt, milliseconds: now() - started };
  } catch (error) {
    const doubt = `probe: ${messageOf(error)}`;
    return { report: { id: definition.id, installed: false, path: null, version: null, models: [], source: "none", problem: doubt }, doubt, milliseconds: now() - started };
  }
}

export function inspectPrograms(definitions: readonly ProgramDefinition[], prober: Prober, checkSignIn?: CheckSignIn, now: () => number = Date.now): Promise<ProgramProbe[]> {
  return Promise.all(definitions.map((definition) => inspectProgram(definition, prober, checkSignIn, now)));
}

export async function probeProgram(definition: ProgramDefinition, prober: Prober, checkSignIn?: CheckSignIn): Promise<ProgramReport> {
  return (await inspectProgram(definition, prober, checkSignIn)).report;
}

export async function probePrograms(definitions: readonly ProgramDefinition[], prober: Prober, checkSignIn?: CheckSignIn): Promise<ProgramReport[]> {
  return (await inspectPrograms(definitions, prober, checkSignIn)).map((probe) => probe.report);
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

export interface SystemProberOptions {
  readonly environment: Readonly<Record<string, string | undefined>>;
  readonly platform?: NodeJS.Platform;
  readonly cwd: string;
  readonly limitMilliseconds?: number;
  readonly exitLimitMilliseconds?: number;
}

function quoted(value: string): string {
  return `"${value}"`;
}

export function findExecutable(executable: string, environment: Readonly<Record<string, string | undefined>>, platform: NodeJS.Platform): string | undefined {
  const pathText = Object.entries(environment).find(([name]) => name.toUpperCase() === "PATH")?.[1] ?? "";
  const extensions =
    platform === "win32"
      ? (Object.entries(environment).find(([name]) => name.toUpperCase() === "PATHEXT")?.[1] ?? ".COM;.EXE;.BAT;.CMD")
          .split(";")
          .filter((extension) => extension !== "")
      : [""];
  const folders = pathText.split(platform === "win32" ? ";" : delimiter);
  if (platform === "android") {
    for (const prefix of [environment.PREFIX, environment.npm_config_prefix, environment.NPM_CONFIG_PREFIX]) {
      if (prefix) folders.push(join(prefix, "bin"));
    }
    if (environment.HOME) folders.push(join(environment.HOME, ".npm-global", "bin"), join(environment.HOME, ".local", "bin"));
  }
  for (const folder of folders) {
    if (folder.trim() === "") {
      continue;
    }
    for (const extension of extensions) {
      const candidate = join(folder.trim().replace(/^"|"$/g, ""), `${executable}${extension.toLowerCase()}`);
      if (isFile(candidate)) {
        return candidate;
      }
    }
  }
  return undefined;
}

function failureDiagnostic(output: string): string {
  let text = output.trim();
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== "object" || parsed === null) return "";
    const record = parsed as Record<string, unknown>;
    text = typeof record.error === "string" ? record.error : typeof record.message === "string" ? record.message : "";
  } catch { }
  const safe = text.split(/\r?\n/).filter((line) => !/token|secret|password|credential|authorization|api.?key|bearer|cookie|https?:\/\//i.test(line) && !/[A-Za-z0-9_+/=-]{24,}/.test(line)).join(" ").trim().slice(-300);
  return safe === "" ? "" : `: ${safe}`;
}

export function systemProber(options: SystemProberOptions): Prober {
  const platform = options.platform ?? process.platform;
  const limit = options.limitMilliseconds ?? 120000;
  const running = new Map<string, Set<Promise<void>>>();
  const track = (path: string, gone: Promise<void>) => {
    const processes = running.get(path) ?? new Set<Promise<void>>();
    running.set(path, processes.add(gone));
    void gone.then(() => {
      processes.delete(gone);
      if (processes.size === 0) running.delete(path);
    });
  };
  return {
    find: (executable) => findExecutable(executable, options.environment, platform),
    settled: async (path) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const overdue = new Promise<"overdue">((resolve) => { timer = setTimeout(() => resolve("overdue"), options.exitLimitMilliseconds ?? 30_000); });
      let processes = running.get(path);
      while (processes !== undefined && await Promise.race([Promise.all(processes), overdue]) !== "overdue") processes = running.get(path);
      clearTimeout(timer);
      if (running.has(path)) throw new Error("Still waiting for " + path + " to exit");
    },
    capture: (path, args, captureOptions = {}) =>
      new Promise((resolve, reject) => {
        mkdirSync(options.cwd, { recursive: true });
        const direct = platform === "android" || platform === "win32" && /\.exe$/i.test(path);
        const command = direct ? path : [quoted(path), ...args.map((arg) => platform === "win32" ? `"${arg.replaceAll('"', '""')}"` : `'${arg.replaceAll("'", "'\\''")}'`)].join(" ");
        const child = spawn(command, direct ? [...args] : [], {
          shell: !direct,
          cwd: options.cwd,
          env: { ...options.environment },
          detached: platform !== "win32",
          windowsHide: true,
          stdio: ["pipe", "pipe", "pipe"],
        });
        let killed = Promise.resolve();
        track(path, new Promise<void>((gone) => {
          child.once("close", () => gone());
          child.once("error", () => { if (child.pid === undefined) gone(); });
        }).then(() => killed));
        const chunks: Buffer[] = [];
        const errors: Buffer[] = [];
        let settled = false;
        let pending = "";
        const finish = (error: Error | undefined) => {
          if (settled) {
            return;
          }
          settled = true;
          clearTimeout(timer);
          const output = Buffer.concat(chunks).toString("utf8");
          if (child.exitCode === null && child.pid !== undefined) {
            killed = killTree(child.pid, platform);
          }
          if (error === undefined) {
            resolve(output);
          } else {
            reject(error);
          }
        };
        const allowed = Math.min(limit, captureOptions.limitMilliseconds ?? limit);
        const timer = setTimeout(() => finish(new CaptureError(`${path} ${args.join(" ")} did not finish within ${Math.round(allowed / 1000)} s`, "timeout", Buffer.concat(chunks).toString("utf8"))), allowed);
        child.stdout?.on("data", (data: Buffer) => {
          chunks.push(data);
          if (captureOptions.until !== undefined) {
            pending += data.toString("utf8");
            const lines = pending.split("\n");
            pending = lines.pop() ?? "";
            if (lines.some(captureOptions.until)) {
              finish(undefined);
            }
          }
        });
        child.stderr?.on("data", (data: Buffer) => {
          if (captureOptions.stderr === true) chunks.push(data);
          if (captureOptions.failureOutput === true) errors.push(data);
        });
        child.stdin?.on("error", () => undefined);
        if (captureOptions.input === undefined) {
          child.stdin?.end();
        } else {
          child.stdin?.write(captureOptions.input);
        }
        child.once("error", (error) => finish(new CaptureError(error.message, "spawn", "")));
        child.once("close", (code) => {
          const diagnostic = captureOptions.failureOutput === true ? failureDiagnostic(Buffer.concat(errors).toString("utf8") || Buffer.concat(chunks).toString("utf8")) : "";
          const output = Buffer.concat(chunks).toString("utf8");
          if (code === 0 || captureOptions.until === undefined) {
            finish(code === 0 ? undefined : new CaptureError(`${path} ${args.join(" ")} exited with ${String(code)}${diagnostic}`, "exit", output));
          } else {
            finish(new CaptureError(`${path} ${args.join(" ")} exited with ${String(code)} before answering${diagnostic}`, "exit", output));
          }
        });
      }),
  };
}

function exited(child: ChildProcess): Promise<void> {
  return new Promise((resolve) => {
    child.once("close", () => resolve());
    child.once("error", () => resolve());
  });
}

export function killTree(pid: number, platform: NodeJS.Platform = process.platform): Promise<void> {
  if (platform === "win32") {
    const killer = spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    return exited(killer);
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      return Promise.resolve();
    }
  }
  return Promise.resolve();
}
