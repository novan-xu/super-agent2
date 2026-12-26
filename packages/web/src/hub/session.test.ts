import { describe, expect, it } from "vitest";
import { arrivedBySignIn, SessionGuard, sessionState, signInAddress } from "./session.js";

const reply = (status: number, change: Partial<Response> = {}) => async () =>
  ({ status, ok: status >= 200 && status < 300, type: "basic", redirected: false, ...change }) as Response;

describe("an expired Access session", () => {
  it("is told apart from an unreachable hub", async () => {
    expect(await sessionState(reply(200))).toBe("signed-in");
    expect(await sessionState(reply(0, { type: "opaqueredirect" }))).toBe("signed-out");
    expect(await sessionState(reply(401))).toBe("signed-out");
    expect(await sessionState(reply(403))).toBe("signed-out");
    expect(await sessionState(reply(502))).toBe("unreachable");
    expect(await sessionState(async () => Promise.reject(new TypeError("offline")))).toBe("unreachable");
  });

  it("asks without following the redirect or using a stored answer", async () => {
    const asked: [string, RequestInit][] = [];
    await sessionState(async (address, init) => {
      asked.push([address, init]);
      return reply(200)();
    });
    expect(asked).toEqual([["/api/session", expect.objectContaining({ redirect: "manual", cache: "no-store" })]]);
  });

  it("starts one sign-in until the page connects again", async () => {
    let signIns = 0;
    const guard = new SessionGuard({ request: reply(403), signIn: () => { signIns += 1; } });
    await Promise.all([guard.check(), guard.check()]);
    await guard.check();
    expect(signIns).toBe(1);
    guard.connected();
    await guard.check();
    expect(signIns).toBe(2);
  });

  it("does not loop when the sign-in itself did not help", async () => {
    let signIns = 0;
    const guard = new SessionGuard({ request: reply(403), signIn: () => { signIns += 1; }, signedIn: true });
    await guard.check();
    expect(signIns).toBe(0);
  });

  it("leaves a signed-in or offline page alone", async () => {
    let signIns = 0;
    for (const status of [200, 503]) {
      await new SessionGuard({ request: reply(status), signIn: () => { signIns += 1; } }).check();
    }
    expect(signIns).toBe(0);
  });

  it("marks the address so the worker lets it through, and tidies it afterwards", () => {
    const address = signInAddress("https://hub.example/tickets?scope=daily#card");
    expect(address).toBe("https://hub.example/tickets?scope=daily&sign-in=1#card");
    expect(arrivedBySignIn(address)).toBe("/tickets?scope=daily#card");
    expect(arrivedBySignIn("https://hub.example/tickets")).toBeUndefined();
  });
});
