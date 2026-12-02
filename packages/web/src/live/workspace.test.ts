import type { PageRoute } from "@super-agent2/protocol";
import { describe, expect, it } from "vitest";
import { addressPath, type Address } from "../parts/route.js";
import { activeTab, freshWorkspace, locateTab, moveTab, openFileTab, openTab, readWorkspace, restoreAddress, switchLayout, tabKey, writeWorkspace, type Layout, type Workspace } from "./workspace.js";

const code: PageRoute = { view: "code", conversation: "garden" };
const daily: PageRoute = { view: "daily", conversation: "personal" };
const tickets: PageRoute = { view: "tickets" };
const todos: PageRoute = { view: "todos" };
const flows: PageRoute = { view: "flows" };
const transfer: PageRoute = { view: "transfer" };
const file = { name: "notes.txt", mime: "text/plain", size: 20, url: "/api/attachments/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" };
const preview: Address = { route: transfer, preview: { file } };

function storage() {
  const values = new Map<string, string>();
  return {
    get length() { return values.size; },
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
    key: (index: number) => [...values.keys()][index] ?? null,
    clear: () => { values.clear(); },
  } satisfies Storage;
}

const placements = (workspace: Workspace) => workspace.panes.map(({ tabs }) => tabs.map(({ address }) => tabKey(address)).sort());

describe("workspace placement", () => {
  const cases: [Layout, string[][]][] = [
    ["single", [["code", "flows", "tickets", "todos", "transfer", file.url].sort()]],
    ["columnsTwo", [["code"], [file.url, "flows", "tickets", "todos", "transfer"].sort()]],
    ["columnsThree", [["code"], ["tickets"], [file.url, "flows", "todos", "transfer"].sort()]],
    ["rowsTwo", [["code"], [file.url, "flows", "tickets", "todos", "transfer"].sort()]],
    ["rowsThree", [["code"], ["tickets"], [file.url, "flows", "todos", "transfer"].sort()]],
  ];

  it.each(cases)("places pages and files by priority in %s", (layout, expected) => {
    let workspace = switchLayout(freshWorkspace({ route: code }), layout);
    for (const address of [preview, { route: transfer }, { route: flows }, { route: todos }, { route: tickets }, { route: daily }]) {
      workspace = openTab(workspace, address);
      expect(workspace.layout).toBe(layout);
    }
    expect(placements(workspace)).toEqual(expected);
    expect(activeTab(workspace, 0)?.address.route).toEqual(daily);
  });

  it("ranks open types only and resorts all tabs when switching layouts", () => {
    let workspace = freshWorkspace({ route: code });
    workspace = openTab(openTab(workspace, { route: todos }), { route: tickets });
    workspace = switchLayout(workspace, "rowsThree");
    expect(placements(workspace)).toEqual([["code"], ["tickets"], ["todos"]]);
    workspace = openTab(workspace, { route: daily });
    expect(placements(workspace)).toEqual([["code"], ["tickets"], ["todos"]]);
    expect(workspace.focused).toBe(0);
  });

  it("keeps dragged tabs in their chosen pane across filter changes and reloads", () => {
    const cache = storage();
    let workspace = freshWorkspace();
    const codeTab = activeTab(workspace, 0)!;
    workspace = moveTab(workspace, codeTab.id, 1);
    workspace = openTab(workspace, { route: code });
    expect(locateTab(workspace, codeTab.id)).toBe(1);
    writeWorkspace("", workspace, cache);
    const restored = readWorkspace("", cache)!;
    expect(restored).toEqual(workspace);
    const filtered = openTab(restored, { route: { view: "code", conversation: null, repository: "owner/garden" } });
    expect(activeTab(filtered)?.id).toBe(codeTab.id);
    expect(placements(filtered)).toEqual([[], ["code", "tickets"]]);
    expect(placements(switchLayout(filtered, "rowsTwo"))).toEqual([["code"], ["tickets"]]);
    const movedBack = moveTab(filtered, codeTab.id, 0);
    expect(movedBack.placements).toEqual({});
    expect(activeTab(openTab(movedBack, { route: code }))?.id).toBe(codeTab.id);
  });

  it("deduplicates saved types and files and removes old ticket and settings tabs", () => {
    const cache = storage();
    cache.setItem("desktop.workspace", JSON.stringify({ layout: "columnsThree", focused: 1, sizes: {}, panes: [
      { active: "older", tabs: [{ id: "older", path: "/code/older" }, { id: "board", path: "/tickets" }] },
      { active: "newer", tabs: [{ id: "newer", path: "/code/newer" }, { id: "issue", path: "/tickets/7" }] },
      { active: "file", tabs: [{ id: "file", path: addressPath(preview, false) }, { id: "settings", path: "/settings" }] },
    ] }));
    const restored = readWorkspace("", cache)!;
    expect(placements(restored)).toEqual([["code"], ["tickets"], [file.url]]);
    expect(activeTab(restored)?.id).toBe("newer");
    expect(restored.panes[2]?.tabs[0]?.previewFiles).toEqual([file]);
  });

  it("navigates ticket and settings addresses without changing the workspace tabs", () => {
    const initial = freshWorkspace();
    const settings = restoreAddress(initial, { route: { view: "settings", section: "history" } });
    const ticket = restoreAddress(settings, { route: { view: "ticket", ticket: 7 } }, "history");
    expect(ticket.panes).toBe(initial.panes);
    expect(ticket.outside).toBe(settings.outside);
    expect(ticket.ticket?.origin).toBe("history");
  });

  it("adds one tab per file and reuses the open tab when paging to the same file", () => {
    const nextFile = { ...file, name: "next.txt", url: "/api/attachments/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" };
    const group = [file, nextFile];
    let workspace = freshWorkspace();
    workspace = openFileTab(workspace, transfer, group, 0);
    const first = activeTab(workspace)!;
    workspace = openFileTab(workspace, transfer, group, 1);
    const next = activeTab(workspace)!;
    workspace = openFileTab(workspace, transfer, group, 0, next.id);
    expect(activeTab(workspace)?.id).toBe(first.id);
    expect(placements(workspace)).toEqual([["code"], [file.url, nextFile.url, "tickets"].sort()]);
  });
});
