import { text } from "@super-agent2/catalog";
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { attachmentPath } from "../../hub/api.js";
import { badgePoint, imageBlob, paintMark, uploadImage } from "../../live/annotation-image.js";
import { bounds, imagePoint, nextNumber, readTray, replaceGroup, tools, type DrawTool, type ImageGroup, type Mark, type Point } from "../../live/annotations.js";
import type { ViewFile } from "../../live/file-preview.js";
import { Icon } from "../icons.js";
import { AnnotationDialog } from "./AnnotationDialog.js";
import { NotePopup } from "./NotePopup.js";
import "../../styles/views/image-editor.css";

const icons = { ellipse: "ellipse", rect: "rectangle", arrow: "arrowUpRight", pen: "compose" } as const;

export function ImageEditor({ file, draftKey, existing, close, saved }: {
  file: ViewFile; draftKey: string; existing?: ImageGroup | undefined; close: () => void; saved: (count: number) => void;
}) {
  const [marks, setMarks] = useState(existing?.marks ?? []);
  const [tool, setTool] = useState<DrawTool>("ellipse");
  const [pending, setPending] = useState<{ mark: Mark; anchor: Point; fresh: boolean }>();
  const [stroke, setStroke] = useState<Mark>();
  const [resource, setResource] = useState<{ url: string; blob: Blob }>();
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ id: number; mark: Mark } | undefined>(undefined);
  const unsaved = useRef<Mark[]>(undefined);
  const url = existing ? attachmentPath(existing.original) : file.url;
  useEffect(() => {
    const abort = new AbortController();
    let objectUrl: string | undefined;
    void imageBlob({ ...file, url }, abort.signal).then(blob => {
      if (abort.signal.aborted) return;
      objectUrl = URL.createObjectURL(blob);
      setResource({ url: objectUrl, blob });
    }).catch(() => { if (!abort.signal.aborted) setFailed(true); });
    return () => { abort.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [file, url, retry]);
  const { width, height } = size;
  useLayoutEffect(() => {
    const ctx = canvas.current?.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, width, height);
    for (const mark of marks) paintMark(ctx, mark, width, height, false);
    const drawing = stroke ?? (pending?.fresh ? pending.mark : undefined);
    if (drawing) paintMark(ctx, drawing, width, height, false);
  }, [width, height, marks, stroke, pending]);
  const point = (event: PointerEvent<HTMLCanvasElement>) =>
    imagePoint({ x: event.clientX, y: event.clientY }, event.currentTarget.getBoundingClientRect(), width, height);
  const update = (event: PointerEvent<HTMLCanvasElement>) => {
    if (drag.current?.id !== event.pointerId) return;
    const { mark } = drag.current;
    const end = point(event);
    const points = mark.tool === "pen" ? [...mark.points, end] : [mark.points[0]!, end];
    drag.current.mark = { ...mark, points };
    setStroke(drag.current.mark);
    return drag.current.mark;
  };
  const finish = async () => {
    if (!resource || busy) return;
    setBusy(true);
    setFailed(false);
    try {
      if (marks.length === 0 && existing) replaceGroup(draftKey, { ...existing, marks });
      else {
        const id = /\/api\/attachments\/([a-f0-9]{32})$/.exec(url)?.[1];
        const original = existing?.original ?? id ?? await uploadImage(resource.blob, file.name);
        replaceGroup(draftKey, { kind: "image", source: existing?.source ?? file.url, name: file.name, mime: resource.blob.type,
          original, ...size, marks, png: marks === existing?.marks ? existing?.png : undefined });
      }
      saved(marks.length);
    } catch { unsaved.current = marks; setBusy(false); setFailed(true); }
  };
  const dismiss = () => {
    if (marks.length && marks !== existing?.marks && marks !== unsaved.current) void finish();
    else close();
  };
  return <AnnotationDialog title={text("annotation.title")} close={() => { if (!busy) { if (pending) setPending(undefined); else dismiss(); } }}>
    <header className="ann-header"><Icon name="picture" /><strong>{file.name}</strong>
      {width > 0 && <small>{width} × {height}</small>}
      <button type="button" aria-label={text("annotation.close")} disabled={busy} onClick={dismiss}><Icon name="x" /></button>
    </header>
    <div className="ann-stage">
      {resource && <div className="ann-photo">
        <img src={resource.url} alt={file.name} draggable={false} onLoad={event => setSize({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })} onError={() => setFailed(true)} />
        {width > 0 && <canvas ref={canvas} width={width} height={height}
          onPointerDown={event => {
            if (busy || pending || drag.current || !event.isPrimary || event.button !== 0) return;
            const start = point(event);
            const mark = { tool, points: [start, start], number: nextNumber(readTray(draftKey), marks), note: "" };
            drag.current = { id: event.pointerId, mark };
            event.currentTarget.setPointerCapture(event.pointerId);
            setStroke(mark);
          }} onPointerMove={update} onPointerCancel={() => { drag.current = undefined; setStroke(undefined); }}
          onPointerUp={event => {
            const mark = update(event);
            if (!mark) return;
            drag.current = undefined;
            setStroke(undefined);
            const box = bounds(mark.points);
            if (box.w || box.h) setPending({ mark, fresh: true, anchor: { x: event.clientX, y: event.clientY } });
          }} />}
        {width > 0 && marks.map(mark => {
          const p = badgePoint(mark, width, height);
          return <button type="button" key={mark.number} className="ann-badge" disabled={busy || !!pending} aria-label={text("annotation.editNote", mark)}
            style={{ left: `${100 * p.x / width}%`, top: `${100 * p.y / height}%` }} onClick={event => {
              const rect = event.currentTarget.getBoundingClientRect();
              setPending({ mark, fresh: false, anchor: { x: rect.right, y: rect.bottom } });
            }}>{mark.number}</button>;
        })}
      </div>}
      {failed && <button className="ann-error" type="button" onClick={() => { setFailed(false); if (!width) setRetry(retry + 1); else void finish(); }}>{text("annotation.failed")}</button>}
    </div>
    <footer className="ann-tools" inert={!!pending || busy}>
      {tools.map(mode => <button type="button" key={mode} aria-pressed={tool === mode} onClick={() => setTool(mode)}><Icon name={icons[mode]} />{text(`annotation.${mode}`)}</button>)}
      <button type="button" disabled={!marks.length} onClick={() => setMarks(marks.slice(0, -1))}><Icon name="undo" />{text("annotation.undo")}</button>
      <button type="button" className="ann-primary" disabled={!width || (!existing && !marks.length)} onClick={() => void finish()}>{text("annotation.done")}</button>
    </footer>
    {pending && <NotePopup anchor={pending.anchor} initial={pending.mark.note} {...(!pending.fresh && { number: pending.mark.number, remove: () => {
      setMarks(marks.filter(mark => mark.number !== pending.mark.number)); setPending(undefined);
    } })} cancel={() => setPending(undefined)} save={note => {
      const changed = { ...pending.mark, note };
      setMarks(pending.fresh ? [...marks, changed] : marks.map(mark => mark.number === changed.number ? changed : mark)); setPending(undefined);
    }} />}
  </AnnotationDialog>;
}
