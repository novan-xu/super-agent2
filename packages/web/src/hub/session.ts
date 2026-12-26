import { signInParameter } from "../worker/shell-contract.js";

const sessionPath = "/api/session";

export type SessionState = "signed-in" | "signed-out" | "unreachable";

export async function sessionState(request: (address: string, init: RequestInit) => Promise<Response>): Promise<SessionState> {
  let response: Response;
  try {
    response = await request(sessionPath, { cache: "no-store", credentials: "same-origin", redirect: "manual", headers: { accept: "application/json" } });
  } catch {
    return "unreachable";
  }
  if (response.type === "opaqueredirect" || response.redirected || response.status === 401 || response.status === 403) return "signed-out";
  return response.ok ? "signed-in" : "unreachable";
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
  readonly request: (address: string, init: RequestInit) => Promise<Response>;
  readonly signIn: () => void;
  readonly signedIn?: boolean;
}

export class SessionGuard {
  private checking: Promise<void> | undefined;
  private held: boolean;

  constructor(private readonly options: SessionGuardOptions) {
    this.held = options.signedIn === true;
  }

  check(): Promise<void> {
    this.checking ??= sessionState(this.options.request).then((state) => {
      this.checking = undefined;
      if (state !== "signed-out" || this.held) return;
      this.held = true;
      this.options.signIn();
    });
    return this.checking;
  }

  connected(): void {
    this.held = false;
  }
}
