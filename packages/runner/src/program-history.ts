import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { ProgramId, ProgramUpdateChange, ProgramUpdated, ProgramUpdateKind } from "@super-agent2/protocol";
import { z } from "zod";

const ProgramHistory = z.object({
  at: z.number().int().nonnegative().nullable(),
  changes: z.array(ProgramUpdateChange).max(16),
  updated: z.array(ProgramUpdated.extend({ kind: ProgramUpdateKind, program: ProgramId })).max(16),
});
export type ProgramHistory = z.infer<typeof ProgramHistory>;

export interface ProgramHistoryStore {
  read(): ProgramHistory | undefined;
  write(history: ProgramHistory): void;
}

export function programHistoryFile(path: string, log: (line: string) => void): ProgramHistoryStore {
  return {
    read: () => {
      try {
        return ProgramHistory.parse(JSON.parse(readFileSync(path, "utf8")));
      } catch {
        return undefined;
      }
    },
    write: (history) => {
      try {
        writeFileSync(`${path}.tmp`, JSON.stringify(history));
        renameSync(`${path}.tmp`, path);
      } catch (error) {
        log(`Could not save the program update history: ${String(error)}`);
      }
    },
  };
}
