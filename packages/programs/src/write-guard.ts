import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { posix, win32 } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { z } from "zod";

export const writeRootsVariable = "SUPERAGENT2_WRITE_ROOTS";
export const projectRootVariable = "SUPERAGENT2_PROJECT_ROOT";
export const workstreamRootVariable = "SUPERAGENT2_WORKSTREAM_ROOT";
export const writeGuardScript: string = fileURLToPath(import.meta.url);
export const guardedTools = ["Write", "Edit", "MultiEdit", "NotebookEdit", "Bash", "PowerShell"] as const;

export type WriteEnforcement = "sandbox" | "hook" | "check";

export interface WriteBoundary {
  readonly projectRoot: string;
  readonly workstreamRoot?: string;
  readonly writeRoots: readonly string[];
  readonly enforcement: WriteEnforcement;
}

export interface GuardContext {
  readonly roots: readonly string[];
  readonly cwd: string;
  readonly platform: NodeJS.Platform;
  readonly home: string;
  readonly temp: string;
  readonly real?: (path: string) => string;
}

export type GuardDecision = { readonly allow: true } | { readonly allow: false; readonly reason: string };

function pathsFor(platform: NodeJS.Platform): typeof posix {
  return platform === "win32" ? win32 : posix;
}

function separatorFor(platform: NodeJS.Platform): string {
  return platform === "win32" ? ";" : ":";
}

export function writeRootsValue(roots: readonly string[], platform: NodeJS.Platform = process.platform): string {
  return roots.join(separatorFor(platform));
}

export function parseWriteRoots(value: string | undefined, platform: NodeJS.Platform = process.platform): string[] {
  if (value === undefined) {
    return [];
  }
  const paths = pathsFor(platform);
  return value.split(separatorFor(platform)).map((root) => root.trim()).filter((root) => root !== "" && paths.isAbsolute(root)).map((root) => paths.resolve(root));
}

export function boundaryEnvironment(boundary: Pick<WriteBoundary, "projectRoot" | "writeRoots" | "workstreamRoot">, platform: NodeJS.Platform = process.platform): Record<string, string> {
  return {
    [writeRootsVariable]: writeRootsValue(boundary.writeRoots, platform),
    [projectRootVariable]: boundary.projectRoot,
    ...(boundary.workstreamRoot === undefined ? {} : { [workstreamRootVariable]: boundary.workstreamRoot }),
  };
}

function foldCase(platform: NodeJS.Platform): boolean {
  return platform === "win32" || platform === "darwin";
}

export function insideRoots(target: string, roots: readonly string[], platform: NodeJS.Platform = process.platform): boolean {
  const paths = pathsFor(platform);
  const fold = (path: string) => (foldCase(platform) ? path.toLowerCase() : path);
  const wanted = fold(paths.resolve(target));
  return roots.some((root) => {
    const base = fold(paths.resolve(root));
    if (wanted === base) {
      return true;
    }
    const prefix = base.endsWith(paths.sep) ? base : `${base}${paths.sep}`;
    return wanted.startsWith(prefix);
  });
}

export function canonicalPath(path: string): string {
  let existing = path;
  const rest: string[] = [];
  for (;;) {
    if (existsSync(existing)) {
      break;
    }
    const parent = pathsFor(process.platform).dirname(existing);
    if (parent === existing) {
      return path;
    }
    rest.unshift(pathsFor(process.platform).basename(existing));
    existing = parent;
  }
  try {
    return pathsFor(process.platform).join(realpathSync.native(existing), ...rest);
  } catch {
    return path;
  }
}

const unresolvable = /[$%`]/;
const globChars = /[*?[]/;
const discarded = new Set(["nul", "$null", "/dev/null", "con", "prn"]);

export function resolveTarget(raw: string, context: Pick<GuardContext, "cwd" | "platform" | "home" | "temp">): string | undefined {
  const text = raw.trim();
  if (text === "" || text.startsWith("&") || discarded.has(text.toLowerCase()) || text.startsWith("/dev/")) {
    return undefined;
  }
  if (unresolvable.test(text)) {
    return undefined;
  }
  const paths = pathsFor(context.platform);
  let path = text;
  if (path === "~" || path.startsWith("~/") || path.startsWith("~\\")) {
    path = paths.join(context.home, path.slice(1));
  } else if (context.platform === "win32") {
    const drive = /^\/([A-Za-z])(\/.*)?$/.exec(path);
    if (drive !== null) {
      path = `${drive[1]?.toUpperCase()}:${drive[2] ?? "\\"}`;
    } else if (path === "/tmp" || path.startsWith("/tmp/")) {
      path = paths.join(context.temp, path.slice(4));
    }
  }
  const segments = path.split(/[\\/]/);
  const glob = segments.findIndex((segment) => globChars.test(segment));
  if (glob >= 0) {
    path = segments.slice(0, glob).join(paths.sep) || (glob > 0 ? paths.sep : ".");
    if (/^[A-Za-z]:$/.test(path)) {
      path = `${path}\\`;
    }
  }
  return paths.resolve(context.cwd, path);
}

type Piece = { readonly kind: "word"; readonly text: string } | { readonly kind: "redirect" } | { readonly kind: "break" };

function scan(command: string): Piece[] {
  const pieces: Piece[] = [];
  let word = "";
  let started = false;
  let quote: string | null = null;
  const flush = () => {
    if (started) {
      pieces.push({ kind: "word", text: word });
    }
    word = "";
    started = false;
  };
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index] ?? "";
    if (quote !== null) {
      if (char === quote) {
        quote = null;
      } else {
        word += char;
      }
      continue;
    }
    if (char === "'" || char === "\"") {
      quote = char;
      started = true;
      continue;
    }
    if (char === " " || char === "\t") {
      flush();
      continue;
    }
    if (char === "\n" || char === "\r" || char === ";" || char === "|" || char === "&") {
      if (char === "&" && command[index + 1] === ">") {
        flush();
        continue;
      }
      if (char === "&" && !started && (pieces.length === 0 || pieces[pieces.length - 1]?.kind === "break")) {
        continue;
      }
      flush();
      pieces.push({ kind: "break" });
      continue;
    }
    if (char === ">") {
      if (started && /^[0-9*]+$/.test(word)) {
        word = "";
        started = false;
      }
      flush();
      while (command[index + 1] === ">" || command[index + 1] === "|") {
        index += 1;
      }
      if (command[index + 1] === "&") {
        index += 1;
        while (/[0-9-]/.test(command[index + 1] ?? "")) {
          index += 1;
        }
        continue;
      }
      pieces.push({ kind: "redirect" });
      continue;
    }
    if (char === "<") {
      flush();
      continue;
    }
    word += char;
    started = true;
  }
  flush();
  return pieces;
}

const everyArgument = new Set([
  "rm", "del", "erase", "rd", "rmdir", "remove-item", "ri", "unlink", "touch", "mkdir", "md", "new-item", "ni", "tee", "tee-object",
  "set-content", "sc", "add-content", "ac", "out-file", "clear-content", "clc", "rename-item", "rni", "ren", "rename", "truncate",
  "mv", "move", "move-item", "mi",
]);
const lastArgument = new Set(["cp", "copy"]);
const secondArgument = new Set(["copy-item", "cpi", "xcopy", "robocopy"]);
const destinationParameters = new Set(["-destination", "-dest", "-d"]);
const pathParameters = new Set(["-path", "-literalpath", "-filepath", "-lp", "-pspath"]);
const valueParameters = new Set(["-value", "-encoding", "-itemtype", "-type", "-filter", "-include", "-exclude", "-newname", "-inputobject", "-width", "-stream"]);
const cmdStyle = new Set(["copy", "move", "del", "erase", "rd", "rmdir", "md", "mkdir", "ren", "rename", "xcopy", "robocopy"]);
const wrappers = new Set(["sudo", "command", "builtin", "exec", "nohup", "time", "env", "call"]);

function commandName(word: string): string {
  const base = word.replace(/^.*[\\/]/, "").toLowerCase();
  return base.replace(/\.(exe|cmd|bat|com)$/, "");
}

function isOption(word: string, name: string): boolean {
  if (word.startsWith("-") && word.length > 1) {
    return true;
  }
  return cmdStyle.has(name) && /^\/[A-Za-z?]{1,4}(:.*)?$/.test(word);
}

function nested(name: string, words: readonly string[]): string | undefined {
  if (name === "cmd") {
    const at = words.findIndex((word) => /^\/[ck]$/i.test(word));
    return at < 0 ? undefined : words.slice(at + 1).join(" ");
  }
  if (name === "powershell" || name === "pwsh") {
    const at = words.findIndex((word) => /^-(c|command)$/i.test(word));
    return at < 0 ? undefined : words.slice(at + 1).join(" ");
  }
  if (name === "bash" || name === "sh" || name === "zsh") {
    const at = words.findIndex((word) => word === "-c" || /^-[a-z]*c$/.test(word));
    return at < 0 ? undefined : words[at + 1];
  }
  return undefined;
}

function segmentTargets(words: readonly string[], depth: number): string[] {
  let start = 0;
  while (start < words.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[start] ?? "") || wrappers.has(commandName(words[start] ?? "")))) {
    start += 1;
  }
  const head = words[start];
  if (head === undefined) {
    return [];
  }
  const name = commandName(head);
  const rest = words.slice(start + 1);
  const inner = nested(name, rest);
  if (inner !== undefined) {
    return depth < 4 ? shellTargets(inner, depth + 1) : [];
  }
  const positional: string[] = [];
  const destinations: string[] = [];
  const sources: string[] = [];
  for (let index = 0; index < rest.length; index += 1) {
    const word = rest[index] ?? "";
    const lower = word.toLowerCase();
    const split = /^(-[A-Za-z]+):(.+)$/.exec(word);
    const parameter = split === null ? lower : (split[1] ?? "").toLowerCase();
    const value = split === null ? rest[index + 1] : split[2];
    const takes = split === null ? 1 : 0;
    if (destinationParameters.has(parameter) || ((name === "cp" || name === "mv") && (parameter === "-t" || parameter === "--target-directory"))) {
      if (value !== undefined) destinations.push(value);
      index += takes;
      continue;
    }
    if (pathParameters.has(parameter)) {
      if (value !== undefined) sources.push(value);
      index += takes;
      continue;
    }
    if (valueParameters.has(parameter)) {
      index += takes;
      continue;
    }
    if (lower.startsWith("--target-directory=")) {
      destinations.push(word.slice("--target-directory=".length));
      continue;
    }
    if (isOption(word, name)) {
      continue;
    }
    positional.push(word);
  }
  if (everyArgument.has(name)) {
    return [...destinations, ...sources, ...positional];
  }
  if (lastArgument.has(name)) {
    return destinations.length > 0 ? destinations : positional.length >= 2 ? positional.slice(-1) : [];
  }
  if (secondArgument.has(name)) {
    return destinations.length > 0 ? destinations : positional.slice(sources.length > 0 ? 0 : 1, sources.length > 0 ? 1 : 2);
  }
  return [];
}

export function shellTargets(command: string, depth = 0): string[] {
  const targets: string[] = [];
  let words: string[] = [];
  let redirect = false;
  const close = () => {
    targets.push(...segmentTargets(words, depth));
    words = [];
  };
  for (const piece of scan(command)) {
    if (piece.kind === "break") {
      redirect = false;
      close();
    } else if (piece.kind === "redirect") {
      redirect = true;
    } else if (redirect) {
      targets.push(piece.text);
      redirect = false;
    } else {
      words.push(piece.text);
    }
  }
  close();
  return targets;
}

const HookInput = z.looseObject({
  tool_name: z.string(),
  tool_input: z.looseObject({}).optional(),
  cwd: z.string().optional(),
});

export function toolTargets(tool: string, input: Readonly<Record<string, unknown>>): string[] | undefined {
  const text = (key: string) => (typeof input[key] === "string" ? [input[key]] : []);
  switch (tool) {
    case "Write":
    case "Edit":
    case "MultiEdit":
      return text("file_path");
    case "NotebookEdit":
      return text("notebook_path");
    case "Bash":
    case "PowerShell":
      return typeof input["command"] === "string" ? shellTargets(input["command"]) : [];
    default:
      return undefined;
  }
}

function refusal(target: string, roots: readonly string[]): string {
  return [
    `Refused: ${target} is outside the folders this local project task may change.`,
    `Writable folders: ${roots.join(", ")}.`,
    "Read files outside freely; to change one, copy it into the project folder and change the copy.",
  ].join("\n");
}

export function guardDecision(raw: unknown, context: GuardContext): GuardDecision {
  const parsed = HookInput.safeParse(raw);
  if (!parsed.success) {
    return { allow: false, reason: "Refused: the write guard could not read the tool call." };
  }
  const targets = toolTargets(parsed.data.tool_name, parsed.data.tool_input ?? {});
  if (targets === undefined || targets.length === 0) {
    return { allow: true };
  }
  if (context.roots.length === 0) {
    return { allow: false, reason: `Refused: ${writeRootsVariable} names no folder, so the write guard allows no change.` };
  }
  const real = context.real ?? ((path: string) => path);
  const roots = context.roots.map(real);
  const cwd = parsed.data.cwd ?? context.cwd;
  for (const target of targets) {
    const resolved = resolveTarget(target, { ...context, cwd });
    if (resolved !== undefined && !insideRoots(real(resolved), roots, context.platform)) {
      return { allow: false, reason: refusal(resolved, context.roots) };
    }
  }
  return { allow: true };
}

function main(): void {
  let decision: GuardDecision;
  try {
    const input: unknown = JSON.parse(readFileSync(0, "utf8"));
    decision = guardDecision(input, {
      roots: parseWriteRoots(process.env[writeRootsVariable]),
      cwd: process.cwd(),
      platform: process.platform,
      home: homedir(),
      temp: tmpdir(),
      real: canonicalPath,
    });
  } catch {
    decision = { allow: false, reason: "Refused: the write guard could not read the tool call." };
  }
  if (!decision.allow) {
    process.stderr.write(`${decision.reason}\n`);
    process.exitCode = 2;
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
