import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

const LocalHolder = z.object({ root: z.string().min(1), holder: z.number().int().positive() });
export type LocalHolder = z.infer<typeof LocalHolder>;

const Salvaged = z.object({
  folder: z.number().int().positive().nullable().catch(null),
  local: z.object({ root: z.string().min(1) }).nullable().catch(null),
});

export interface DamagedWork {
  readonly folder: string;
  readonly local: LocalHolder | undefined;
  readonly unfinishedAdoption: boolean;
}

const localRunFile = "local-run.json";

export function rememberLocalRun(folder: string, local: LocalHolder): void {
  writeFileSync(join(folder, localRunFile), JSON.stringify(local));
}

function readJson<T>(schema: z.ZodType<T>, path: string): T | undefined {
  try {
    return schema.parse(JSON.parse(readFileSync(path, "utf8")));
  } catch {
    return undefined;
  }
}

export function readDamagedWork(folder: string, ticket: number): DamagedWork {
  const salvaged = readJson(Salvaged, join(folder, "work.json"));
  const local = readJson(LocalHolder, join(folder, localRunFile))
    ?? (salvaged?.local == null ? undefined : { root: salvaged.local.root, holder: salvaged.folder ?? ticket });
  return { folder, local, unfinishedAdoption: existsSync(join(folder, "adoption", "moves.json")) };
}

export function describeDamage(error: unknown): string {
  if (error instanceof SyntaxError) return "it is not valid JSON";
  if (error instanceof z.ZodError) return `it does not have the expected shape at ${error.issues.slice(0, 10).map((issue) => issue.path.join(".") || "(record)").join(", ")}`;
  return error instanceof Error ? `${(error as NodeJS.ErrnoException).code ?? error.name}: it could not be loaded` : "it could not be loaded";
}
