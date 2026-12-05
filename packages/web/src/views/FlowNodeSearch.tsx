import { text } from "@super-agent2/catalog";
import type { FlowNode, FlowPosition } from "@super-agent2/protocol";
import { useEffect, useId, useRef, useState } from "react";
import type { NodeChoice } from "../live/flow-palette.js";

export function FlowNodeSearch({ choices, at, choose, close }: {
  readonly choices: readonly NodeChoice[];
  readonly at: FlowPosition;
  readonly choose: (node: FlowNode) => void;
  readonly close: () => void;
}) {
  const popup = useRef<HTMLDivElement>(null);
  const listId = useId();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const words = query.trim().toLowerCase().split(/\s+/u);
  const results = choices.filter(({ key, label }) => words.every((word) => `${key} ${label}`.toLowerCase().includes(word)));
  useEffect(() => {
    const outside = (event: PointerEvent) => { if (!popup.current?.contains(event.target as Node)) close(); };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [close]);
  useEffect(() => { popup.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest" }); }, [active, query]);
  return <div ref={popup} className="flow-node-search" style={{ left: `clamp(0px, ${at.x}px, 100% - min(100%, 240px))`, top: `clamp(0px, ${at.y}px, 100% - min(100%, 270px))` }}>
    <input autoFocus className="ui-input" role="combobox" aria-expanded aria-label={text("flows.palette")} aria-controls={listId}
      aria-activedescendant={results[active] ? `${listId}-${active}` : undefined} placeholder={text("flows.searchNode")} value={query}
      onChange={(event) => { setQuery(event.target.value); setActive(0); }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Escape") close();
        else if (event.key === "Enter") { const item = results[active]; if (item) choose(item.create()); }
        else if (event.key === "ArrowDown" || event.key === "ArrowUp") setActive(Math.max(0, Math.min(results.length - 1, active + (event.key === "ArrowDown" ? 1 : -1))));
        else return;
        event.preventDefault();
        event.stopPropagation();
      }} />
    <div id={listId} role="listbox" aria-label={text("flows.palette")}>
      {results.map((item, index) => <button key={item.key} type="button" role="option" tabIndex={-1} id={`${listId}-${index}`} data-choice={item.key}
        aria-selected={active === index} onClick={() => choose(item.create())}>{item.label}</button>)}
      {results.length === 0 ? <span className="muted">{text("flows.noNodeMatch")}</span> : null}
    </div>
  </div>;
}
