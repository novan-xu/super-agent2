import { text } from "@super-agent2/catalog";
import { useEffect, useRef, useState } from "react";
import { Button } from "../ui/Button.js";

export function diagramLanguage(language: string, block: string) {
  const name = language.toLowerCase();
  if (name !== "mermaid" && name !== "svg") return;
  const opening = /^(`{3,}|~{3,})/.exec(block)?.[1];
  const closing = /\n[ >\t]*(`{3,}|~{3,})\s*$/.exec(block)?.[1];
  return opening && closing?.startsWith(opening) ? name : undefined;
}

let queue = Promise.resolve();
let serial = 0;

async function draw(code: string, light: boolean) {
  const { default: mermaid } = await import("mermaid");
  mermaid.initialize({
    startOnLoad: false, securityLevel: "strict", htmlLabels: false, suppressErrorRendering: true,
    theme: light ? "default" : "dark",
    secure: ["secure", "securityLevel", "startOnLoad", "maxTextSize", "maxEdges", "suppressErrorRendering", "htmlLabels", "theme", "dompurifyConfig"],
  });
  const container = document.createElement("div");
  container.style.cssText = "position:fixed;visibility:hidden;pointer-events:none";
  document.body.append(container);
  try {
    return (await mermaid.render("diagram" + ++serial, code, container)).svg;
  } finally {
    container.remove();
  }
}

export function useDiagram(language: "mermaid" | "svg" | undefined, code: string) {
  const [result, setResult] = useState<{ code: string; language: string; url: string | null }>();
  useEffect(() => {
    if (!language) return;
    let active = true;
    let generation = 0;
    const update = () => {
      const current = ++generation;
      const finish = (svg: string | null) => {
        if (active && current === generation) setResult({ code, language, url: svg ? "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg.toWellFormed()) : null });
      };
      if (language === "svg") {
        if (new TextEncoder().encode(code).length > 200_000) return finish(null);
        finish(code.replace(/^\s*<svg(?=[\s/>])(?![^>]*\sxmlns\s*=)/, '<svg xmlns="http://www.w3.org/2000/svg"'));
        return;
      }
      queue = queue.then(async () => {
        if (active && current === generation) finish(await draw(code, document.documentElement.dataset["theme"] === "light"));
      }).catch(() => finish(null));
    };
    update();
    const observer = new MutationObserver(update);
    if (language === "mermaid") observer.observe(document.documentElement, { attributeFilter: ["data-theme"] });
    return () => { active = false; observer.disconnect(); };
  }, [language, code]);
  return result?.language === language && result?.code === code ? result.url : undefined;
}

export function Diagram({ url, fail }: { url: string; fail: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [zoom, setZoom] = useState(2);
  const label = text("markdown.diagram");
  return <>
    <button type="button" className="diagram-preview" onClick={() => { setZoom(2); dialog.current?.showModal(); }}>
      <img src={url} alt={label} onError={fail} />
    </button>
    <dialog ref={dialog} className="diagram-dialog" aria-label={label} onKeyDown={event => event.stopPropagation()}>
      <div className="fv-header">
        <Button variant="ghost" size="sm" disabled={zoom <= 1} onClick={() => setZoom(zoom / 2)}>{text("flows.zoomOut")}</Button>
        <Button variant="ghost" size="sm" disabled={zoom >= 16} onClick={() => setZoom(zoom * 2)}>{text("flows.zoomIn")}</Button>
        <Button variant="outline" size="sm" onClick={() => dialog.current?.close()}>{text("viewer.close")}</Button>
      </div>
      <div className="fv-body"><img src={url} alt={label} style={{ width: zoom * 100 + "%" }} /></div>
    </dialog>
  </>;
}
