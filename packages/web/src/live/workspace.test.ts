import type { PageRoute } from "@super-agent2/protocol";
import { expect, it } from "vitest";
import { activeTab, closePreviewTab, freshWorkspace, openFileTab, readWorkspace, restoreAddress, writeWorkspace } from "./workspace.js";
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
