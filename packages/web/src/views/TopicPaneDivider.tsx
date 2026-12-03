import { text } from "@super-agent2/catalog";
import { useLayoutEffect, useRef, useState } from "react";
import { storageOf } from "../parts/useNavigation.js";

const widthKey = "conversation.topicPaneWidth";
const defaultWidth = 280;
const minWidth = 200;
const maxWidth = 480;

function savedWidth(): number {
  try {
    const width = Number(storageOf()?.getItem(widthKey));
    if (Number.isFinite(width) && width > 0) return width;
  } catch {}
  return defaultWidth;
}

export function TopicPaneDivider({ controls }: { readonly controls: string }) {
  const divider = useRef<HTMLDivElement>(null);
  const drag = useRef<{ readonly pointer: number; readonly x: number; readonly width: number } | null>(null);
  const [preferred, setPreferred] = useState(savedWidth);
  const [preview, setPreview] = useState<number | null>(null);
  const [limit, setLimit] = useState(maxWidth);
  const clamp = (width: number) => Math.round(Math.min(limit, Math.max(minWidth, width)));
  const width = clamp(preview ?? preferred);

  useLayoutEffect(() => {
    const layout = divider.current?.parentElement;
    if (layout === undefined || layout === null) return;
    const measure = () => {
      if (layout.clientWidth > 0) setLimit(Math.min(maxWidth, Math.max(minWidth, Math.floor(layout.clientWidth / 2))));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(layout);
    return () => {
      observer.disconnect();
      layout.style.removeProperty("--topic-pane-width");
    };
  }, []);

  useLayoutEffect(() => {
    divider.current?.parentElement?.style.setProperty("--topic-pane-width", `${width}px`);
  }, [width]);

  const save = (next: number) => {
    setPreferred(next);
    try { storageOf()?.setItem(widthKey, String(next)); } catch {}
  };

  return <div ref={divider} className="topic-pane-divider" role="separator" tabIndex={0}
    aria-label={text("projects.resize")} aria-orientation="vertical" aria-controls={controls}
    aria-valuemin={minWidth} aria-valuemax={limit} aria-valuenow={width} aria-valuetext={text("projects.width", { width })}
    data-dragging={preview !== null || undefined}
    onDoubleClick={() => save(defaultWidth)}
    onPointerDown={(event) => {
      if (event.button !== 0 || drag.current !== null) return;
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { pointer: event.pointerId, x: event.clientX, width };
      setPreview(width);
    }}
    onPointerMove={(event) => {
      const start = drag.current;
      if (start?.pointer === event.pointerId) setPreview(clamp(start.width + event.clientX - start.x));
    }}
    onPointerUp={(event) => {
      const start = drag.current;
      if (start?.pointer !== event.pointerId) return;
      if (event.clientX !== start.x) save(clamp(start.width + event.clientX - start.x));
      drag.current = null;
      setPreview(null);
    }}
    onLostPointerCapture={(event) => {
      if (drag.current?.pointer !== event.pointerId) return;
      drag.current = null;
      setPreview(null);
    }}
    onKeyDown={(event) => {
      const next = event.key === "ArrowLeft" ? width - 24 : event.key === "ArrowRight" ? width + 24
        : event.key === "Home" ? minWidth : event.key === "End" ? limit : null;
      if (next === null) return;
      event.preventDefault();
      const adjusted = clamp(next);
      if (adjusted !== width) save(adjusted);
    }} />;
}
