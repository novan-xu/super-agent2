import { text } from "@super-agent2/catalog";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { remoteName } from "../app-path.js";
import { attachmentPath } from "../../hub/api.js";
import { readTray, type ImageGroup } from "../../live/annotations.js";
import type { ViewFile } from "../../live/file-preview.js";
import { chunk, lazyView } from "../lazy.js";

export const imageEditorChunk = chunk(() => import("./ImageEditor.js").then((module) => module.ImageEditor));
const ImageEditor = lazyView(imageEditorChunk, null);

type OpenImage = (file: ViewFile, draft?: string, existing?: ImageGroup) => void;
const PageAnnotation = createContext<{ draftKey: string; enabled: boolean; saved: (count: number) => void } | undefined>(undefined);
export const usePageAnnotation = () => useContext(PageAnnotation);
const Destination = createContext<((key: string) => void) | undefined>(undefined);
export function useAnnotationDestination(key: string | undefined) {
  const remember = useContext(Destination);
  useEffect(() => { if (key) remember?.(key); }, [key, remember]);
}
const Context = createContext<OpenImage | undefined>(undefined);
export const useImageEditor = () => useContext(Context);

export function AnnotationHost({ standaloneDraft, children }: { standaloneDraft: string | undefined; children: ReactNode }) {
  const storageKey = `annotation-topic:${remoteName() ?? ""}`;
  const [draftKey, setDraftKey] = useState(() => {
    try { return standaloneDraft ?? sessionStorage.getItem(storageKey) ?? "scope:code"; }
    catch { return standaloneDraft ?? "scope:code"; }
  });
  const remember = useCallback((key: string) => {
    setDraftKey(key);
    try { sessionStorage.setItem(storageKey, key); } catch {}
  }, [storageKey]);
  const [editor, setEditor] = useState<{ file: ViewFile; draft: string; existing: ImageGroup | undefined }>();
  const [notice, setNotice] = useState("");
  const saved = (count: number) => setNotice(text("annotation.saved", { count }));
  const output = useRef<HTMLOutputElement>(null);
  useEffect(() => {
    if (!notice) return;
    output.current?.showPopover?.();
    const timer = setTimeout(() => setNotice(""), 3200);
    return () => clearTimeout(timer);
  }, [notice]);
  const open: OpenImage = (file, draft = draftKey, existing) => {
    setNotice("");
    setEditor({ file, draft, existing: existing ?? readTray(draft).find((item): item is ImageGroup => item.kind === "image" && (item.source === file.url || attachmentPath(item.original) === file.url)) });
  };
  return <Destination.Provider value={remember}><Context.Provider value={open}>
    <PageAnnotation.Provider value={{ draftKey, enabled: !editor, saved }}>{children}</PageAnnotation.Provider>
    {editor && <ImageEditor file={editor.file} draftKey={editor.draft} existing={editor.existing}
      close={() => setEditor(undefined)} saved={count => { setEditor(undefined); if (count) saved(count); }} />}
    {notice && <output ref={output} popover="manual" className="ann-toast">{notice}</output>}
  </Context.Provider></Destination.Provider>;
}
