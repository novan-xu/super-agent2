import type { ProgramId } from "@super-agent2/protocol";
import { z } from "zod";
import { allowanceSources, hasAntigravityAccount, readDshAt, supportsAntigravityUsage } from "./allowance.js";
import { CaptureError, type Prober, type SignIn } from "./programs.js";

type Environment = Readonly<Record<string, string | undefined>>;
const ClaudeStatus = z.object({ loggedIn: z.boolean() });

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function answerOf(capture: Promise<string>): Promise<{ text: string; failure: string | null }> {
  try {
    return { text: await capture, failure: null };
  } catch (error) {
    if (error instanceof CaptureError && error.kind === "exit") return { text: error.output, failure: error.message };
    throw error;
  }
}

function claudeStatus(text: string): boolean | undefined {
  const start = text.indexOf("{");
  if (start < 0) return undefined;
  try {
    return ClaudeStatus.safeParse(JSON.parse(text.slice(start))).data?.loggedIn;
  } catch {
    return undefined;
  }
}

function unknown(reason: string): SignIn {
  return { signedIn: null, reason };
}

export async function programSignedIn(id: ProgramId, path: string, version: string | null, environment: Environment, prober: Prober): Promise<SignIn> {
  try {
    if (id === "codex") {
      const answer = await answerOf(prober.capture(path, ["login", "status"], { stderr: true, failureOutput: true, limitMilliseconds: 8_000 }));
      if (/^Logged in\b/im.test(answer.text)) return { signedIn: true };
      if (/\bnot logged in\b/i.test(answer.text)) return { signedIn: false };
      return unknown(answer.failure ?? "codex login status gave no recognisable answer");
    }
    if (id === "claude") {
      if (environment.ANTHROPIC_API_KEY?.trim() || environment.CLAUDE_CODE_OAUTH_TOKEN?.trim()) return { signedIn: true };
      const answer = await answerOf(prober.capture(path, ["auth", "status", "--json"], { failureOutput: true, limitMilliseconds: 8_000 }));
      const loggedIn = claudeStatus(answer.text);
      return loggedIn === undefined ? unknown(answer.failure ?? "claude auth status gave no recognisable answer") : { signedIn: loggedIn };
    }
    if (id === "dsh") {
      const answer = await readDshAt(prober, path, Date.now);
      if (answer.program !== "dsh") return unknown("dsh answered with another program's reading");
      return answer.available === null ? unknown(answer.problem ?? "dsh could not read the account") : { signedIn: answer.available };
    }
    const source = allowanceSources.find(({ program }) => program === id);
    if (source === undefined || !supportsAntigravityUsage(version)) return { signedIn: false };
    return { signedIn: hasAntigravityAccount(await prober.capture(path, source.args, source.options)) };
  } catch (error) {
    return unknown(messageOf(error));
  }
}
