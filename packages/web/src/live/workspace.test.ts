import type { PageRoute } from "@super-agent2/protocol";
import { expect, it } from "vitest";
import { activeTab, closePreviewTab, freshWorkspace, layoutKey, openFileTab, readWorkspace, restoreAddress, writeWorkspace } from "./workspace.js";
const code: PageRoute = { view: "code", conversation: "garden" };
const flows: PageRoute = { view: "flows" };
const transfer: PageRoute = { view: "transfer" };
const file = { name: "notes.txt", mime: "text/plain", size: 20, url: "/api/attachments/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" };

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

it("opens old saved layouts in the default tickets preset", () => {
  const cache = storage();
  cache.setItem("desktop.workspace", JSON.stringify({ layout: "rowsThree", panes: [], focused: 2 }));
  expect(readWorkspace("", cache)).toEqual(freshWorkspace());
});

it("shares sizes across the two tabs and restores them independently of flows", () => {
  const cache = storage();
  let workspace = freshWorkspace();
  for (const axis of ["columns", "rows"] as const) {
    for (const count of [2, 3]) {
      const sizes = count === 2 ? [0.6, 0.4] : [0.5, 0.3, 0.2];
      workspace = { ...workspace, sizes: { ...workspace.sizes, [layoutKey("tickets", axis, count)]: sizes } };
      workspace = restoreAddress(workspace, { route: { view: "todos" } });
      expect(workspace.sizes[layoutKey(workspace.preset, axis, count)]).toEqual(sizes);
      workspace = restoreAddress(workspace, { route: { view: "tickets" } });
      expect(workspace.sizes[layoutKey(workspace.preset, axis, count)]).toEqual(sizes);
      expect(layoutKey("flows", axis, count)).not.toBe(layoutKey(workspace.preset, axis, count));
    }
  }
  writeWorkspace("", workspace, cache);
  expect(readWorkspace("", cache)?.sizes).toEqual(workspace.sizes);
});

it("migrates the last active tab's sizes without overwriting shared sizes", () => {
  const cache = storage();
  const workspace = { ...freshWorkspace(), preset: "flows" as const, second: "todos" as const, sizes: {
    "tickets-columns-2": [0.7, 0.3], "todos-columns-2": [0.4, 0.6],
    "todos-rows-3": [0.2, 0.3, 0.5], "split-rows-3": [0.3, 0.3, 0.4], "flows-columns-2": [0.8, 0.2],
  } };
  writeWorkspace("", workspace, cache);
  const restored = readWorkspace("", cache)!;
  expect(restored.sizes).toEqual({ "split-columns-2": [0.4, 0.6], "split-rows-3": [0.3, 0.3, 0.4], "flows-columns-2": [0.8, 0.2] });
  writeWorkspace("", restored, cache);
  expect(readWorkspace("", cache)?.sizes).toEqual(restored.sizes);
});

it("retains the current conversation and preview group across presets and reloads", () => {
  const cache = storage();
  const group = [file, { ...file, name: "next.txt", url: "/api/attachments/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" }];
  let workspace = restoreAddress(freshWorkspace(), { route: code });
  workspace = openFileTab(workspace, transfer, group, 0);
  workspace = openFileTab(workspace, transfer, group, 1);
  workspace = openFileTab(workspace, transfer, group, 0);
  expect(workspace.previews).toHaveLength(2);
  workspace = restoreAddress(workspace, { route: flows });
  writeWorkspace("", workspace, cache);
  const restored = readWorkspace("", cache)!;
  expect(restored.conversation.address.route).toEqual(code);
  expect(restored.preset).toBe("flows");
  expect(activeTab(restored, 2)?.address.preview?.file).toEqual(file);
  expect(activeTab(restored, 2)?.previewFiles).toEqual(group);
  expect(closePreviewTab(closePreviewTab(restored, file.url), group[1]!.url).previews).toEqual([]);
});

it("opens a ticket over settings without changing the preset", () => {
  const settings = restoreAddress(freshWorkspace(), { route: { view: "settings", section: "history" } });
  const popup = restoreAddress(settings, { route: { view: "ticket", ticket: 7 } }, "history");
  expect(popup.outside).toBe(settings.outside);
  expect(popup.ticket?.origin).toBe("history");
  expect(popup.conversation).toBe(settings.conversation);
});
