import { text } from "@super-agent2/catalog";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Attaching, type Pending, PendingList } from "./Attachments.js";

const ignore = () => undefined;
let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function pending(key: string, name: string, type: string, state: Pending["state"], preview: string | null, received = 0): Pending {
  return { key, file: new File(["abcd"], name, { type }), name, preview, id: null, received, state };
}

function attaching(items: readonly Pending[], remove: (key: string) => void = ignore, retry: (key: string) => void = ignore): Attaching {
  return { items, add: ignore, remove, retry, settle: async () => [], clear: ignore, paste: ignore, drop: ignore, over: ignore };
}

describe("attachments waiting in the composer", () => {
  it("shows an image as a thumbnail bubble and any other file as an icon and name bubble, each with its own remove button", async () => {
    const remove = vi.fn();
    const items = [pending("a", "photo.png", "image/png", "done", "blob:photo"), pending("b", "notes.txt", "text/plain", "uploading", null, 2)];
    await act(async () => root.render(<PendingList attaching={attaching(items, remove)} />));

    const bubbles = [...host.querySelectorAll<HTMLElement>(".composer-attachments > .composer-attachment")];
    expect(bubbles.map((bubble) => bubble.dataset["kind"])).toEqual(["image", "file"]);
    const [image, file] = bubbles as [HTMLElement, HTMLElement];
    const thumbnail = image.querySelector<HTMLImageElement>(".composer-attachment-preview img")!;
    expect(thumbnail.getAttribute("src")).toBe("blob:photo");
    expect(thumbnail.alt).toBe("photo.png");
    expect(image.querySelector(".composer-attachment-name")).toBeNull();
    expect(file.querySelector(".composer-attachment-preview svg")).not.toBeNull();
    expect(file.querySelector(".composer-attachment-name")?.textContent).toBe("notes.txt");
    expect(file.dataset["upload"]).toBe("uploading");
    expect(file.style.getPropertyValue("--att-progress")).toBe("0.500");

    for (const [bubble, name] of [[image, "photo.png"], [file, "notes.txt"]] as const) {
      expect(bubble.querySelector(".ui-image-remove-button")?.getAttribute("aria-label")).toBe(text("attach.remove", { name }));
    }
    await act(async () => file.querySelector<HTMLButtonElement>(".ui-image-remove-button")!.click());
    expect(remove).toHaveBeenCalledWith("b");
  });

  it("offers a retry on a bubble whose upload failed", async () => {
    const retry = vi.fn();
    await act(async () => root.render(<PendingList attaching={attaching([pending("c", "plan.pdf", "application/pdf", "failed", null)], ignore, retry)} />));
    const bubble = host.querySelector<HTMLElement>(".composer-attachment")!;
    expect(bubble.dataset["upload"]).toBe("failed");
    const button = bubble.querySelector<HTMLButtonElement>(".composer-upload-retry")!;
    expect(button.getAttribute("aria-label")).toBe(text("attach.retry", { name: "plan.pdf" }));
    await act(async () => button.click());
    expect(retry).toHaveBeenCalledWith("c");
  });

  it("renders nothing without attachments", async () => {
    await act(async () => root.render(<PendingList attaching={attaching([])} />));
    expect(host.innerHTML).toBe("");
  });
});
