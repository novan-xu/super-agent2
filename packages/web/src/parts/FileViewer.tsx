import { useImageEditor, usePageAnnotation } from "./annotations/AnnotationHost.js";
import { PagePicker } from "./annotations/PagePicker.js";
import { HTML_PREVIEW_BYTES, text } from "@super-agent2/catalog";
import { useEffect, useRef, useState } from "react";
import type { ViewFile } from "../live/file-preview.js";
import type { PickSurface } from "../live/page-picking.js";
import { Icon } from "./icons.js";
import { PhoneMenuButton } from "./PhoneNavigation.js";
import { sizeOf } from "../live/size.js";
import { useFeature } from "../live/features.js";
import { canDrawBytes, decodeText, delimiterOf, kindOf, parseTable, svgImage, type FileKind } from "./filekind.js";
import { suspectSession } from "../hub/suspicion.js";
import { Markdown } from "./Markdown.js";
import { showPdf } from "./pdf.js";
import "../styles/views/file-viewer.css";

function PdfView({ url, fail }: { url: string; fail: () => void }) {
  const element = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const host = element.current;
    let active = true;
    let stop: (() => void) | undefined;
    if (host) void showPdf(host, url, () => active).then(release => { if (active) stop = release; else release(); }).catch(() => { if (active) fail(); });
    return () => { active = false; stop?.(); };
  }, [url, fail]);
  return <div ref={element} className="fv-pdf-host" />;
}

function HtmlPreview({ file }: { file: ViewFile }) {
  const annotation = usePageAnnotation();
  const [surface, setSurface] = useState<PickSurface>();
  return <>
    <iframe className="fv-html" title={file.name} sandbox={annotation ? "allow-same-origin" : ""}
      src={`${file.url}/render${annotation ? "?annotate=1" : ""}`} onLoad={annotation ? event => {
        const frame = event.currentTarget;
        const doc = frame.contentDocument;
        setSurface(doc?.head && doc.URL.split("#")[0] === frame.src
          ? { doc, frame, name: file.name, url: new URL(file.url, location.href).href } : undefined);
      } : undefined} />
    {annotation?.enabled && surface && <PagePicker surface={surface} draftKey={annotation.draftKey} saved={annotation.saved} />}
  </>;
}

function Content({ file, kind }: { file: ViewFile; kind: FileKind }) {
  const [data, setData] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [reason, setReason] = useState("");
  const [officeReady, setOfficeReady] = useState(false);
  useEffect(() => {
    if (kind !== "office") return;
    const abort = new AbortController();
    void fetch(`${file.url}/preview`, { signal: abort.signal }).then(async response => { if (!response.ok) { const body = await response.json().catch(() => ({})); throw new Error(typeof body.message === "string" ? body.message : "Conversion failed."); } await response.body?.cancel(); setOfficeReady(true); }).catch(error => { if (!abort.signal.aborted) { suspectSession(); setReason(error instanceof Error ? error.message : "Conversion failed."); setFailed(true); } });
    return () => abort.abort();
  }, [file.url, kind]);
  const [actual, setActual] = useState(false);
  useEffect(() => {
    if (!["vector", "markdown", "text", "table"].includes(kind)) return;
    if (!canDrawBytes(file.size)) { setFailed(true); return; }
    const abort = new AbortController();
    let objectUrl: string | undefined;
    void fetch(file.url, { signal: abort.signal }).then(async response => {
      if (!response.ok) throw new Error("Read failed");
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (!canDrawBytes(bytes.length)) throw new Error("Too large");
      if (kind === "vector") { objectUrl = URL.createObjectURL(svgImage(bytes)); setData(objectUrl); }
      else setData(decodeText(bytes));
    }).catch(() => { if (!abort.signal.aborted) { suspectSession(); setFailed(true); } });
    return () => { abort.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [file, kind]);
  const fail = useState(() => () => setFailed(true))[0];
  if (failed || kind === "other") return <div className="fv-fallback"><strong>{file.name}</strong><span>{sizeOf(file.size)}</span>{failed ? <span>{reason || text("viewer.failed")}</span> : null}<a href={file.url} download={file.name}>{text("viewer.download")}</a></div>;
  if (kind === "image" || kind === "vector") return kind === "vector" && data === null ? null : <img className={actual ? "fv-image actual" : "fv-image"} src={kind === "vector" ? data ?? undefined : file.url} alt={file.name} onClick={() => setActual(!actual)} onError={fail} />;
  if (kind === "video") return <video controls playsInline src={file.url} onError={fail} />;
  if (kind === "audio") return <audio controls src={file.url} onError={fail} />;
  if (kind === "office" && !officeReady) return null;
  if (kind === "pdf" || kind === "office") return <PdfView url={kind === "office" ? `${file.url}/preview` : file.url} fail={fail} />;
  if (data === null) return null;
  if (kind === "markdown") return <article className="fv-document"><Markdown text={data} /></article>;
  if (kind === "table") { const table = parseTable(data, delimiterOf(data, file.name)); return <div className="fv-table"><table><tbody>{table.rows.map((row, i) => <tr key={i}>{row.map((cell, j) => i === 0 ? <th key={j}>{cell}</th> : <td key={j}>{cell}</td>)}</tr>)}</tbody></table>{table.total > table.rows.length ? <p>{table.rows.length} / {table.total}</p> : null}</div>; }
  return <pre className="fv-text">{data}</pre>;
}

function PreviewContent({ file, files, index, onSelect, close, dismiss, external }: {
  readonly file: ViewFile;
  readonly files: readonly ViewFile[];
  readonly index: number;
  readonly onSelect: (index: number) => void;
  readonly close: (() => void) | undefined;
  readonly dismiss: (() => void) | undefined;
  readonly external: string | undefined;
}) {
  const editImage = useImageEditor();
  const [mime, setMime] = useState(file.mime);
  const [source, setSource] = useState(false);
  useEffect(() => {
    if (file.mime) return;
    const abort = new AbortController();
    void fetch(file.url, { method: "HEAD", signal: abort.signal }).then(response => {
      if (!abort.signal.aborted) setMime(response.ok ? response.headers.get("x-file-media-type") ?? "application/octet-stream" : "application/octet-stream");
    }).catch(() => { if (!abort.signal.aborted) setMime("application/octet-stream"); });
    return () => abort.abort();
  }, [file.mime, file.url]);
  const officePreviews = useFeature("officePreviews");
  const touch = useRef<{ x: number; y: number } | null>(null);
  const detectedKind = file.inlineImage ? "image" : kindOf({ name: file.name, mime });
  const kind = (detectedKind === "office" && !officePreviews) || (detectedKind === "html" && file.size > HTML_PREVIEW_BYTES) ? "other" : detectedKind;
  const canShowSource = kind === "html" && canDrawBytes(file.size);
  return <>
    <header className="fv-header">
      {close === undefined ? null : <PhoneMenuButton />}
      {close === undefined ? null : <button className="ui-button ui-button-variant-ghost ui-button-size-icon-sm ui-icon-button fv-close" type="button" onClick={close} aria-label={text("viewer.close")} title={text("viewer.close")}><Icon name="back" /></button>}
      <strong title={file.name}>{file.name}</strong>
      <div className="fv-actions">
        {files.length <= 1 ? null : <div className="fv-paging">
          <button className="ui-button ui-button-variant-ghost ui-button-size-icon-sm ui-icon-button fv-prev" type="button" disabled={index === 0} onClick={() => onSelect(index - 1)} aria-label={text("viewer.previous")} title={text("viewer.previous")}><Icon name="back" size={16} /></button>
          <span className="num">{index + 1} / {files.length}</span>
          <button className="ui-button ui-button-variant-ghost ui-button-size-icon-sm ui-icon-button fv-next" type="button" disabled={index === files.length - 1} onClick={() => onSelect(index + 1)} aria-label={text("viewer.next")} title={text("viewer.next")}><Icon name="chev" size={16} /></button>
        </div>}
        {editImage && (kind === "image" || kind === "vector") && <button type="button" className="ui-button ui-button-variant-outline ui-button-size-sm fv-annotate" onClick={() => editImage({ ...file, mime })}>{text("annotation.action")}</button>}
        {canShowSource ? <button className="ui-button ui-button-variant-outline ui-button-size-sm fv-toggle" type="button" onClick={() => setSource(!source)}>{text(source ? "viewer.rendered" : "viewer.source")}</button> : null}
        <a className="ui-button ui-button-variant-ghost ui-button-size-icon-sm ui-icon-button fv-download" href={file.url} download={file.name} aria-label={text("viewer.download")} title={text("viewer.download")}><Icon name="download" /></a>
        {external === undefined ? null : <a className="ui-button ui-button-variant-ghost ui-button-size-icon-sm ui-icon-button fv-external" href={external} target="_blank" rel="noopener noreferrer" aria-label={text("viewer.openTab")} title={text("viewer.openTab")}><Icon name="ext" size={20} /></a>}
        {dismiss === undefined ? null : <button className="ui-button ui-button-variant-ghost ui-button-size-icon-sm ui-icon-button fv-dismiss" type="button" onClick={dismiss} aria-label={text("viewer.close")} title={text("viewer.close")}><Icon name="x" size={16} /></button>}
      </div>
    </header>
    <div className="fv-body"
      onTouchStart={event => {
        const finger = event.touches[0];
        touch.current = dismiss && files.length > 1 && finger && event.touches.length === 1
          && !(event.target as Element).closest("video, audio, .actual, .fv-table")
          && event.currentTarget.scrollWidth <= event.currentTarget.clientWidth
          ? { x: finger.clientX, y: finger.clientY } : null;
      }}
      onTouchCancel={() => { touch.current = null; }}
      onTouchEnd={event => {
        const start = touch.current;
        const end = event.changedTouches[0];
        touch.current = null;
        if (!start || !end) return;
        const dx = start.x - end.clientX;
        if (Math.abs(dx) < 48 || Math.abs(dx) <= Math.abs(start.y - end.clientY)) return;
        const next = index + Math.sign(dx);
        if (files[next]) onSelect(next);
      }}>
      {kind === "html" && !(source && canShowSource) ? <HtmlPreview file={file} /> : !mime && kind === "other" ? null : <Content file={file} kind={kind === "html" ? "text" : kind} />}
    </div>
  </>;
}

export function FileViewer({ files, index, onSelect, close, dismiss, external }: {
  readonly files: readonly ViewFile[];
  readonly index: number;
  readonly onSelect: (index: number) => void;
  readonly close?: (() => void) | undefined;
  readonly dismiss?: (() => void) | undefined;
  readonly external?: string | undefined;
}) {
  const file = files[index]!;
  const container = useRef<HTMLElement>(null);
  const fullscreen = close !== undefined;
  useEffect(() => { if (fullscreen) container.current?.focus(); }, [fullscreen]);
  const Host = fullscreen ? "main" : "section";
  return <Host className={fullscreen ? "fv fv--fullscreen" : "fv"} ref={container} tabIndex={fullscreen ? -1 : undefined}
    aria-label={file.name} onKeyDown={(event) => {
      const leave = close ?? dismiss;
      if (event.key === "Escape" && leave !== undefined) { event.preventDefault(); leave(); }
    }}>
    <PreviewContent key={file.url} file={file} files={files} index={index} onSelect={onSelect} close={close} dismiss={dismiss} external={external} />
  </Host>;
}
