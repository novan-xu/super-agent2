import { z } from "zod";
import { signInParameter } from "../worker/shell-contract.js";

const sessionPath = "/api/session";

const answerLimit = 10_000;

const SessionAnswer = z.object({ build: z.string().optional() });

export type SessionState = { readonly state: "signed-in"; readonly build?: string | undefined } | { readonly state: "signed-out" | "unreachable" };

type SessionRequest = (address: string, init: RequestInit) => Promise<Response>;

export async function sessionState(request: SessionRequest): Promise<SessionState> {
  try {
    const response = await request(sessionPath, {
      cache: "no-store", credentials: "same-origin", redirect: "manual", headers: { accept: "application/json" }, signal: AbortSignal.timeout(answerLimit),
    });
    if (response.type === "opaqueredirect" || response.redirected || response.status === 401 || response.status === 403) return { state: "signed-out" };
    if (!response.ok) return { state: "unreachable" };
    if (response.headers.get("content-type")?.startsWith("text/html") === true) return { state: "signed-out" };
    return { state: "signed-in", build: SessionAnswer.parse(await response.json()).build };
  } catch {
    return { state: "unreachable" };
  }
}

export function signInAddress(address: string): string {
  const url = new URL(address);
  url.searchParams.set(signInParameter, "1");
  return url.href;
}

export function arrivedBySignIn(address: string): string | undefined {
  const url = new URL(address);
  if (!url.searchParams.has(signInParameter)) return undefined;
  url.searchParams.delete(signInParameter);
  return url.pathname + url.search + url.hash;
}

export interface SessionGuardOptions {
  readonly request: SessionRequest;
  readonly expired: (expired: boolean) => void;
  readonly deployed: (build: string) => void;
}

export class SessionGuard {
  private checking: Promise<void> | undefined;
  private expired = false;

  constructor(private readonly options: SessionGuardOptions) {}

  check(): Promise<void> {
    this.checking ??= sessionState(this.options.request).then((session) => {
      this.checking = undefined;
      if (session.state === "unreachable") return;
      this.settle(session.state === "signed-out");
      if (session.state === "signed-in" && session.build !== undefined) this.options.deployed(session.build);
    });
    return this.checking;
  }

  connected(): Promise<void> {
    this.settle(false);
    return this.check();
  }

  private settle(expired: boolean): void {
    if (expired === this.expired) return;
    this.expired = expired;
    this.options.expired(expired);
  }
}
