import { text } from "@super-agent2/catalog";
import type { FlowSummary } from "@super-agent2/protocol";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { remoteName } from "../parts/app-path.js";
import { Icon } from "../parts/icons.js";
import { PaneTab, PaneTabList, PaneTabShape } from "../parts/PaneTabs.js";
import { SlidingTabs } from "../ui/SlidingTabs.js";

function readTabs(key: string): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    if (Array.isArray(value)) return [...new Set(value.filter((id): id is string => typeof id === "string"))];
  } catch {}
  return [];
}

export function FlowTabs({ flows, selected, select }: {
  readonly flows: readonly FlowSummary[];
  readonly selected: string | undefined;
  readonly select: (id: string | null) => void;
}) {
  const key = `flows.tabs:${remoteName() ?? ""}`;
  const [opened, setOpened] = useState(() => readTabs(key));
  const strip = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (selected !== undefined) setOpened((ids) => ids.includes(selected) ? ids : [...ids, selected]);
  }, [selected]);
  useLayoutEffect(() => {
    strip.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [selected, opened]);
  useEffect(() => {
    try { localStorage.setItem(key, JSON.stringify(opened)); } catch {}
  }, [key, opened]);
  const tabs = opened.flatMap((id) => flows.find((flow) => flow.id === id) ?? []);
  const close = (id: string) => {
    const remaining = tabs.filter((flow) => flow.id !== id);
    setOpened(remaining.map((flow) => flow.id));
    if (id === selected) select(remaining[Math.min(tabs.findIndex((flow) => flow.id === id), remaining.length - 1)]?.id ?? null);
  };
  return <header className="flows-head pane-tab-row tab-shape-row">
    <PaneTabShape />
    <SlidingTabs.Root className="pane-tabs-root" value={selected ?? ""} activationMode="manual" onChange={select}>
      <PaneTabList label={text("flows.listTitle")} listRef={strip}>
        {tabs.map((flow) => <PaneTab key={flow.id} value={flow.id} label={flow.title} mark={<Icon name="flow" />} close={() => close(flow.id)} />)}
      </PaneTabList>
    </SlidingTabs.Root>
  </header>;
}
