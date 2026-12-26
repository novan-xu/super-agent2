import { statSync } from "node:fs";
import { join } from "node:path";

export interface BuiltChunk {
  readonly type: "chunk";
  readonly name: string;
  readonly fileName: string;
  readonly isEntry: boolean;
  readonly imports: readonly string[];
}

export interface Budget {
  readonly entry: number;
  readonly firstLoad: number;
}

export const scriptBudget: Budget = { entry: 615_000, firstLoad: 1_050_000 };

export function firstLoadScripts(chunks: readonly BuiltChunk[], entry: BuiltChunk): readonly string[] {
  const found = new Set([entry.fileName]);
  for (const fileName of found) {
    for (const next of chunks.find((chunk) => chunk.fileName === fileName)?.imports ?? []) found.add(next);
  }
  return [...found];
}

export function checkScriptBudget(directory: string, chunks: readonly BuiltChunk[], budget: Budget): void {
  const entry = chunks.find((chunk) => chunk.isEntry && chunk.name === "index");
  if (entry === undefined) throw new Error("The build has no index entry to measure");
  const size = (fileName: string) => statSync(join(directory, fileName)).size;
  const entrySize = size(entry.fileName);
  if (entrySize > budget.entry) throw new Error(`${entry.fileName} is ${entrySize} bytes, over the ${budget.entry}-byte entry budget: load the new code with the view that needs it`);
  const scripts = firstLoadScripts(chunks, entry);
  const total = scripts.reduce((sum, fileName) => sum + size(fileName), 0);
  if (total > budget.firstLoad) throw new Error(`The first screen loads ${total} bytes of script, over the ${budget.firstLoad}-byte budget: ${scripts.map((fileName) => `${fileName} ${size(fileName)}`).join(", ")}`);
}
