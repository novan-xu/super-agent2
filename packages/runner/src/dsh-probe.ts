import { randomUUID } from "node:crypto";
import { writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Prober } from "./programs.js";

export async function probeDsh(prober: Prober, path: string, query: "sign-in" | "balance"): Promise<string> {
  const extension = import.meta.url.endsWith(".ts") ? "ts" : "js";
  const plugin = fileURLToPath(new URL(`./dsh-${query}.${extension}`, import.meta.url));
  const patch = join(tmpdir(), `super-agent2-dsh-${randomUUID()}.yml`);
  const marker = `"superagent2-${query}"`;
  try {
    writeFileSync(patch, `- insert:\n    - id: super-agent2-${query}\n      name: ${JSON.stringify(plugin.replaceAll("\\", "/"))}\n`);
    return await prober.capture(path, ["--profile", "sdk", "--patch", patch], { input: "", until: (line) => line.includes(marker), limitMilliseconds: 12_000 });
  } finally {
    rmSync(patch, { force: true });
  }
}
