import { text } from "@super-agent2/catalog";
import { useLayoutEffect, useRef, useState } from "react";
import { storageOf } from "../parts/useNavigation.js";

const minimumWidth = 200;
const maxWidth = 480;

function savedWidth(widthKey: string, defaultWidth: number): number {
  try {
    const width = Number(storageOf()?.getItem(widthKey));
    if (Number.isFinite(width) && width > 0) return width;
  } catch {}
  return defaultWidth;
}

export function TopicPaneDivider({ controls, widthKey = "conversation.topicPaneWidth", defaultWidth = 280, property = "--topic-pane-width", end = false, fraction = 0.5, label = text("projects.resize") }: {
  readonly controls: string;
  readonly widthKey?: string;
  readonly defaultWidth?: number;
  readonly property?: string;
  readonly end?: boolean;
  readonly fraction?: number;
  readonly label?: string;
}) {
  const direction = end ? -1 : 1;
  const divider = useRef<HTMLDivElement>(null);
  const drag = useRef<{ readonly pointer: number; readonly x: number; readonly width: number } | null>(null);
  const [preferred, setPreferred] = useState(() => savedWidth(widthKey, defaultWidth));
  const [preview, setPreview] = useState<number | null>(null);
  const [limit, setLimit] = useState(maxWidth);
  const minWidth = Math.min(minimumWidth, limit);
  const clamp = (width: number) => Math.round(Math.min(limit, Math.max(minWidth, width)));
  const width = clamp(preview ?? preferred);

  useLayoutEffect(() => {
    const layout = divider.current?.parentElement;
    if (layout === undefined || layout === null) return;
    const measure = () => {
      if (layout.clientWidth > 0) setLimit(Math.min(maxWidth, Math.max(fraction === 0.5 ? minimumWidth : 1, Math.floor(layout.clientWidth * fraction))));
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    observer?.observe(layout);
    return () => {
      observer?.disconnect();
      layout.style.removeProperty(property);
    };
  }, [fraction, property]);

  useLayoutEffect(() => {
    divider.current?.parentElement?.style.setProperty(property, `${width}px`);
  }, [property, width]);

  const save = (next: number) => {
    setPreferred(next);
    try { storageOf()?.setItem(widthKey, String(next)); } catch {}
  };

  return <div ref={divider} className="topic-pane-divider" role="separator" tabIndex={0}
    data-end={end || undefined} aria-label={label} aria-orientation="vertical" aria-controls={controls}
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
      if (start?.pointer === event.pointerId) setPreview(clamp(start.width + direction * (event.clientX - start.x)));
    }}
    onPointerUp={(event) => {
      const start = drag.current;
      if (start?.pointer !== event.pointerId) return;
      if (event.clientX !== start.x) save(clamp(start.width + direction * (event.clientX - start.x)));
      drag.current = null;
      setPreview(null);
    }}
    onLostPointerCapture={(event) => {
      if (drag.current?.pointer !== event.pointerId) return;
      drag.current = null;
      setPreview(null);
    }}
    onKeyDown={(event) => {
      const next = event.key === "ArrowLeft" ? width - direction * 24 : event.key === "ArrowRight" ? width + direction * 24
        : event.key === "Home" ? minWidth : event.key === "End" ? limit : null;
      if (next === null) return;
      event.preventDefault();
      const adjusted = clamp(next);
      if (adjusted !== width) save(adjusted);
    }} />;
}
