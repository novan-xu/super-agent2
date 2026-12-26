import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openDetail, receiveDetail } from "../live/detail.js";
import { ticket, workStatus } from "../live/fixtures.js";
import { TicketView, type TicketActions } from "./TicketView.js";
import { TransferView } from "./TransferView.js";

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  localStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function type(value: string): Promise<void> {
  const field = host.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function submit(): Promise<void> {
  await act(async () => { host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
}

async function remount(element: React.ReactElement): Promise<void> {
  await act(async () => root.unmount());
  root = createRoot(host);
  await act(async () => root.render(element));
}

const value = () => host.querySelector("textarea")!.value;

describe("a resent message to a worker", () => {
  it("keeps its send id with the unsent text until the hub answers", async () => {
    const sent: { text: string; id: string | undefined }[] = [];
    let answer = false;
    const actions: TicketActions = {
      loadOlder: () => undefined,
      stop: async () => true, reassign: async () => true, review: async () => true, decideAdoption: async () => true,
      reassignOptions: () => Promise.resolve(undefined), retry: () => undefined,
      message: async (_ticket, text, _attachments, id) => { sent.push({ text, id }); return answer; },
    };
    const detail = receiveDetail(openDetail(1), { ticket: ticket(1, { state: "working", work: workStatus() }), moves: [], attempts: [], rounds: [], switches: [] });
    const view = <TicketView detail={detail} known={new Map()} actions={actions} origin="tickets" backHref="/" back={() => undefined} ticketHref={() => "/"} openTicket={() => undefined} now={0} />;
    await act(async () => root.render(view));
    await type("use tabs");
    await submit();
    expect(value()).toBe("use tabs");
    await remount(view);
    expect(value()).toBe("use tabs");
    await submit();
    answer = true;
    await submit();
    expect(value()).toBe("");
    await type("use tabs");
    await submit();
    await type("use spaces");
    await submit();
    expect(sent.map(({ text }) => text)).toEqual(["use tabs", "use tabs", "use tabs", "use tabs", "use spaces"]);
    const ids = sent.map(({ id }) => id);
    expect(new Set(ids.slice(0, 3)).size).toBe(1);
    expect(new Set(ids).size).toBe(3);
  });
});

describe("a resent transfer entry", () => {
  const posts: { id: string; text: string }[] = [];
  const page = () => new Response(JSON.stringify({ items: [], more: false }), { headers: { "content-type": "application/json" } });
  const stubPosts = (answer: (signal: AbortSignal) => Promise<Response>) => {
    posts.length = 0;
    vi.stubGlobal("fetch", vi.fn((_path: string, init?: RequestInit) => {
      if (init?.method !== "POST") return Promise.resolve(page());
      posts.push(JSON.parse(String(init.body)));
      return answer(init.signal!);
    }));
  };

  it("keeps its send id with the unsent text until the hub answers", async () => {
    let lost = true;
    stubPosts(() => lost ? Promise.reject(new TypeError("lost")) : Promise.resolve(new Response(JSON.stringify({ ok: true, entry: 1 }), { status: 201 })));
    await act(async () => root.render(<TransferView />));
    await type("notes");
    await submit();
    expect(host.querySelector("[role=alert]")).not.toBeNull();
    await remount(<TransferView />);
    expect(value()).toBe("notes");
    lost = false;
    await submit();
    expect(value()).toBe("");
    await type("notes");
    await submit();
    expect(posts.map(({ text }) => text)).toEqual(["notes", "notes", "notes"]);
    expect(posts[1]?.id).toBe(posts[0]?.id);
    expect(posts[2]?.id).not.toBe(posts[0]?.id);
  });

  it("stops waiting for an answer at the send limit and can be sent again", async () => {
    vi.useFakeTimers();
    stubPosts((signal) => new Promise((_resolve, reject) => { signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))); }));
    await act(async () => root.render(<TransferView />));
    await type("notes");
    await submit();
    const button = () => host.querySelector<HTMLButtonElement>("button[type=submit]")!;
    expect(button().disabled).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(button().disabled).toBe(false);
    expect(host.querySelector("[role=alert]")).not.toBeNull();
    expect(value()).toBe("notes");
    await submit();
    expect(posts[1]?.id).toBe(posts[0]?.id);
  });
});
