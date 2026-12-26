import { describe, expect, it } from "vitest";
import { arrivedBySignIn, SessionGuard, sessionState, signInAddress } from "./session.js";

const reply = (status: number, change: Partial<Response> = {}, body: unknown = {}) => async () => ({
  status, ok: status >= 200 && status < 300, type: "basic", redirected: false, headers: new Headers({ "content-type": "application/json" }), json: async () => body, ...change,
}) as Response;

function guarded(request: () => Promise<Response>) {
  const events: unknown[] = [];
  let answer = request;
  const guard = new SessionGuard({ request: () => answer(), expired: (expired) => events.push(expired), deployed: (build) => events.push(build) });
  return { guard, events, answers: (next: () => Promise<Response>) => { answer = next; } };
}

describe("an expired Access session", () => {
  it("is told apart from an unreachable hub", async () => {
    expect(await sessionState(reply(200, {}, { build: "b1" }))).toEqual({ state: "signed-in", build: "b1" });
    expect(await sessionState(reply(0, { type: "opaqueredirect" }))).toEqual({ state: "signed-out" });
    expect(await sessionState(reply(200, { headers: new Headers({ "content-type": "text/html; charset=utf-8" }) }))).toEqual({ state: "signed-out" });
    expect(await sessionState(reply(401))).toEqual({ state: "signed-out" });
    expect(await sessionState(reply(403))).toEqual({ state: "signed-out" });
    expect(await sessionState(reply(502))).toEqual({ state: "unreachable" });
    expect(await sessionState(async () => Promise.reject(new TypeError("offline")))).toEqual({ state: "unreachable" });
  });

  it("asks without following the redirect or using a stored answer", async () => {
    const asked: [string, RequestInit][] = [];
    await sessionState(async (address, init) => {
      asked.push([address, init]);
      return reply(200)();
    });
    expect(asked).toEqual([["/api/session", expect.objectContaining({ redirect: "manual", cache: "no-store" })]]);
  });

  it("is reported once until the page connects again", async () => {
    const { guard, events } = guarded(reply(403));
    await Promise.all([guard.check(), guard.check()]);
    await guard.check();
    expect(events).toEqual([true]);
    await guard.connected();
    expect(events).toEqual([true, false, true]);
  });

  it("ends when the owner has signed in elsewhere, and stays while the hub is unreachable", async () => {
    const { guard, events, answers } = guarded(reply(403));
    await guard.check();
    answers(reply(503));
    await guard.check();
    expect(events).toEqual([true]);
    answers(reply(200));
    await guard.check();
    expect(events).toEqual([true, false]);
  });

  it("leaves a signed-in or offline page alone and passes on the deployed build", async () => {
    const { guard, events, answers } = guarded(reply(503));
    await guard.check();
    answers(reply(200, {}, { build: "b2" }));
    await guard.connected();
    expect(events).toEqual(["b2"]);
  });

  it("marks the address so the worker lets it through, and tidies it afterwards", () => {
    const address = signInAddress("https://hub.example/tickets?scope=daily#card");
    expect(address).toBe("https://hub.example/tickets?scope=daily&sign-in=1#card");
    expect(arrivedBySignIn(address)).toBe("/tickets?scope=daily#card");
    expect(arrivedBySignIn("https://hub.example/tickets")).toBeUndefined();
  });
});
