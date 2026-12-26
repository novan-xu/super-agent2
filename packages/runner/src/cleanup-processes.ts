import type { Target } from "./cleanup-targets.js";

export interface WindowsProcess {
  id: number;
  name: string;
  path?: string;
  command?: string;
}

export interface Program {
  executable: RegExp;
  script?: RegExp;
  except?: RegExp;
}

const interpreter = /^(?:node|bun|deno|dotnet|javaw?|py|pythonw?[\d.]*)\.exe$/i;

const windowsPath = (value: string) => value.toLowerCase().replaceAll("/", "\\").replace(/\\{2,}/g, "\\").replaceAll("\\.bin\\..\\", "\\");

const label = ({ name, id }: WindowsProcess) => `${name} (PID ${id})`;

export function runningProgram({ tools, program }: Target, processes: string | readonly WindowsProcess[]): string | undefined {
  if (typeof processes === "string") {
    const word = tools?.exec(processes)?.[0];
    return word && `a process matching "${word}"`;
  }
  if (!program) return undefined;
  for (const entry of processes) {
    if (program.executable.test(entry.name) && !program.except?.test(windowsPath(entry.path ?? ""))) return label(entry);
    if (!program.script || !interpreter.test(entry.name)) continue;
    const script = program.script.exec(windowsPath(entry.command ?? ""))?.[0];
    if (script) return `${entry.name} (PID ${entry.id}, ${script.replace(/["']/g, "").replace(/^[\\\s]+|[\\\s]+$/g, "")})`;
  }
  return undefined;
}

export function runningFrom(folder: string, processes: string | readonly WindowsProcess[]): string | undefined {
  if (typeof processes === "string") return undefined;
  const root = windowsPath(folder);
  const mentioned = new RegExp(`${root.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=[\\\\"'\\s;]|$)`);
  const found = processes.find((entry) => windowsPath(entry.path ?? "").startsWith(`${root}\\`)
    || (interpreter.test(entry.name) && mentioned.test(windowsPath(entry.command ?? ""))));
  return found && label(found);
}
