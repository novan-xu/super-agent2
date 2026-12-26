import { useImageEditor } from "./annotations/AnnotationHost.js";
import { useFilePreview } from "./FilePreview.js";
import { kindOf, text } from "@super-agent2/catalog";
import { Attachment, isNativeImage } from "@super-agent2/protocol";
import { type ClipboardEvent, type DragEvent, useCallback, useMemo, useSyncExternalStore } from "react";
import { attachmentPath, hubApi } from "../hub/api.js";
import { remoteName } from "./app-path.js";
import { z } from "zod";
import { sizeOf } from "../live/size.js";
import { nameOf, upload, type UploadApi } from "../live/upload.js";
import { Icon } from "./icons.js";
import { buttonClass } from "../ui/Button.js";

export type PendingState = "uploading" | "done" | "failed";

export interface Pending {
  readonly key: string;
  readonly file: File | Pick<File, "size" | "type">;
  readonly name: string;
  readonly preview: string | null;
  readonly id: string | null;
  readonly received: number;
  readonly state: PendingState;
}

export interface Attaching {
  readonly lost?: boolean;
  readonly items: readonly Pending[];
  add(files: Iterable<File>): void;
  remove(key: string): void;
  retry(key: string): void;
  settle(): Promise<string[] | undefined>;
  clear(): void;
  readonly paste: (event: ClipboardEvent) => void;
  readonly drop: (event: DragEvent) => void;
  readonly over: (event: DragEvent) => void;
}

let counter = 0;

function previewOf(file: File): string | null {
  return ["image", "vector"].includes(kindOf({ name: file.name, mime: file.type })) && typeof URL.createObjectURL === "function" ? URL.createObjectURL(file) : null;
}

function release(item: Pending): void {
  if (item.preview?.startsWith("blob:") && typeof URL.revokeObjectURL === "function") {
    URL.revokeObjectURL(item.preview);
  }
}

const savedFiles = z.object({ updated: z.number(), files: z.array(Attachment), incomplete: z.boolean() });
const queues = new Map<string, ReturnType<typeof createQueue>>();

function restore(key: string, path: (id: string) => string) {
  const items: Pending[] = [];
  if (remoteName() !== undefined) return { items, lost: false };
  let value: string | null;
  try { value = localStorage.getItem(key); } catch { return { items, lost: false }; }
  try {
    if (!value) return { items, lost: false };
    const saved = savedFiles.parse(JSON.parse(value));
    if (Date.now() - saved.updated > 30 * 24 * 60 * 60 * 1000) return { items, lost: true };
    for (const { id, name, size, mediaType } of saved.files) {
      const image = ["image", "vector"].includes(kindOf({ name, mime: mediaType }));
      items.push({ key: `a${++counter}`, file: { size, type: mediaType }, name, preview: image ? path(id) : null, id, received: size, state: "done" });
    }
    return { items, lost: saved.incomplete };
  } catch { return { items, lost: true }; }
}

function createQueue(key: string, api: UploadApi, path: (id: string) => string) {
  let state = restore(key, path);
  const running = new Map<string, Promise<string | null>>();
  const listeners = new Set<() => void>();

  function publish(items: Pending[], persist = true) {
    state = { items, lost: state.lost && !persist };
    if (persist && remoteName() === undefined) {
      const files = items.flatMap(({ state, id, name, file }) => state === "done" && id
        ? [{ id, name, size: file.size, mediaType: file.type || "application/octet-stream" }] : []);
      try {
        if (items.length) localStorage.setItem(key, JSON.stringify({ updated: Date.now(), files, incomplete: files.length < items.length }));
        else localStorage.removeItem(key);
      } catch { state.lost = items.length > 0; }
    }
    for (const listener of listeners) listener();
    if (!items.length && !listeners.size) queues.delete(key);
  }

  function change(item: Pending, patch: Partial<Pending>, persist = false) {
    if (state.items.some(value => value.key === item.key)) {
      publish(state.items.map(value => value.key === item.key ? { ...value, ...patch } : value), persist);
    }
  }

  function start(item: Pending): Promise<string | null> {
    const known = running.get(item.key);
    if (known) return known;
    if (!("slice" in item.file)) return Promise.resolve(item.id);
    change(item, { state: "uploading" });
    const task = upload(item.file, item.name, api, item.id, (id, received) => change(item, { id, received })).then(outcome => {
      running.delete(item.key);
      change(item, { id: outcome.id, state: outcome.ok ? "done" : "failed" }, true);
      return outcome.ok ? outcome.id : null;
    });
    running.set(item.key, task);
    return task;
  }

  function add(files: Iterable<File>) {
    const now = Date.now();
    const added = [...files].map((file, index): Pending => ({
      key: `a${++counter}`, file, name: nameOf(file, index, now), preview: previewOf(file), id: null, received: 0, state: "uploading",
    }));
    if (!added.length) return;
    publish([...state.items, ...added]);
    for (const item of added) void start(item);
  }

  function remove(keys: Set<string>) {
    state.items.filter(item => keys.has(item.key)).forEach(release);
    publish(state.items.filter(item => !keys.has(item.key)));
  }

  const queue = {
    snapshot: () => state,
    subscribe(listener: () => void) {
      queues.set(key, queue);
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (!listeners.size && !state.items.length) queues.delete(key);
      };
    },
    add, remove, start,
  };
  return queue;
}

export function useAttachments(draft: string, api: UploadApi = hubApi, path = attachmentPath): Attaching {
  const queue = useMemo(() => {
    const key = `super-agent2:pending:${JSON.stringify([remoteName(), draft])}`;
    const value = queues.get(key) ?? createQueue(key, api, path);
    if (typeof window !== "undefined") queues.set(key, value);
    return value;
  }, [draft, api, path]);
  const { items, lost } = useSyncExternalStore(queue.subscribe, queue.snapshot, queue.snapshot);
  const { add, start } = queue;
  const remove = (key: string) => queue.remove(new Set([key]));
  const retry = (key: string) => {
    const item = items.find(item => item.key === key);
    if (item?.state === "failed") void start(item);
  };
  const settle = async () => {
    const ids = await Promise.all(items.map(item => item.state === "done" ? item.id : start(item)));
    return ids.every((id): id is string => id !== null) ? ids : undefined;
  };
  const clear = () => queue.remove(new Set(items.map(item => item.key)));

  const paste = useCallback(
    (event: ClipboardEvent) => {
      const files = [...event.clipboardData.files];
      if (files.length > 0) {
        event.preventDefault();
        add(files);
      }
    },
    [add],
  );

  const over = useCallback((event: DragEvent) => {
    if ([...event.dataTransfer.types].includes("Files")) {
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
    }
  }, []);

  const drop = useCallback(
    (event: DragEvent) => {
      if (event.dataTransfer.files.length > 0) {
        event.preventDefault();
        add([...event.dataTransfer.files]);
      }
    },
    [add],
  );

  return { items, lost, add, remove, retry, settle, clear, paste, drop, over };
}

export function AttachButton({ add, className = "ui-button ui-button-variant-ghost ui-button-size-icon-sm ui-icon-button" }: { readonly add: (files: Iterable<File>) => void; readonly className?: string }) {
  return (
    <label className={className} title={text("attach.add")}>
      <Icon name="clip" />
      <span className="sr-only">{text("attach.add")}</span>
      <input
        className="sr-only"
        type="file"
        multiple
        onChange={(event) => {
          const files = event.currentTarget.files;
          if (files !== null) {
            add([...files]);
          }
          event.currentTarget.value = "";
        }}
      />
    </label>
  );
}

export function PendingList({ attaching, draftKey }: { readonly attaching: Attaching; readonly draftKey?: string }) {
  const editImage = useImageEditor();
  if (!attaching.lost && attaching.items.length === 0) {
    return null;
  }
  return (
    <div className="composer-attachments">
      {attaching.lost && <span role="status" className="field-err">{text("attach.lost")}</span>}
      {attaching.items.map((item) => {
        const share = item.state === "done" || item.file.size === 0 ? 1 : Math.min(1, item.received / item.file.size);
        return (
          <div
            key={item.key}
            className="composer-attachment ui-removable-image"
            data-kind={item.preview === null ? "file" : "image"}
            data-upload={item.state}
            title={item.name}
            style={{ "--att-progress": share.toFixed(3) } as Record<string, string>}
          >
            <span className="composer-attachment-preview">
              {item.preview === null ? <Icon name="doc" /> : <img src={item.preview} alt={item.name} />}
            </span>
            {item.preview !== null && draftKey && editImage && <button type="button" className="ann-chip" disabled={item.state !== "done"} onClick={() => {
              if (item.id) editImage({ url: attachmentPath(item.id), name: item.name, size: item.file.size, mime: item.file.type }, draftKey);
            }}>{text("annotation.action")}</button>}
            {item.preview === null ? <span className="composer-attachment-name">{item.name}</span> : null}
            {item.state === "failed" ? (
              <button className={buttonClass("ghost", "icon-xs", "ui-icon-button composer-upload-retry")} type="button" aria-label={text("attach.retry", { name: item.name })} title={text("attach.retry", { name: item.name })} onClick={() => attaching.retry(item.key)}>
                <Icon name="alert" />
              </button>
            ) : null}
            <button className={buttonClass("destructive-ghost", "icon-xs", "ui-icon-button ui-image-remove-button")} type="button" aria-label={text("attach.remove", { name: item.name })} title={text("attach.remove", { name: item.name })} onClick={() => attaching.remove(item.key)}>
              <Icon name="x" />
            </button>
          </div>
        );
      })}
    </div>
  );
}

export function SentAttachments({ attachments, path = attachmentPath }: { readonly attachments: readonly Attachment[]; readonly path?: (id: string) => string }) {
  const preview = useFilePreview();
  if (attachments.length === 0) {
    return null;
  }
  const images = attachments.filter((attachment) => isNativeImage(attachment.mediaType));
  const files = attachments.filter((attachment) => !isNativeImage(attachment.mediaType));
  const ordered = [...images, ...files];
  const viewFiles = ordered.map(a => ({ name: a.name, size: a.size, mime: a.mediaType, url: path(a.id) }));
  return (
    <div className="msg-files msg-attachments">
      {images.map((attachment) => (
        <a key={attachment.id} className="att-image" href={path(attachment.id)} download={attachment.name} title={attachment.name} onClick={event => { if (preview === undefined) return; event.preventDefault(); preview(viewFiles, ordered.indexOf(attachment)); }}>
          <img src={path(attachment.id)} alt={attachment.name} loading="lazy" />
        </a>
      ))}
      {files.map((attachment) => (
        <a key={attachment.id} className="z-badge z-badge-variant-secondary" href={path(attachment.id)} download={attachment.name} onClick={event => { if (preview === undefined) return; event.preventDefault(); preview(viewFiles, ordered.indexOf(attachment)); }}>
          <Icon name="clip" />
          <span className="ui-text-truncate att-name">{attachment.name}</span>
          <span className="num">{sizeOf(attachment.size)}</span>
        </a>
      ))}
    </div>
  );
}
