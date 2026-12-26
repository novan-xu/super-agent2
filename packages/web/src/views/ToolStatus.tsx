import { text } from "@super-agent2/catalog";
import type { ToolEntry } from "@super-agent2/protocol";
import { useId, useLayoutEffect, useRef, type ReactNode } from "react";
import { toolName } from "../live/tool.js";
import { Icon } from "../parts/icons.js";
import { statusText } from "./Entries.js";

export function ToolStatus({ tool, opened, open, topic }: {
  readonly tool: ToolEntry | null;
  readonly opened: ToolEntry | null;
  readonly open: (tool: ToolEntry | null) => void;
  readonly topic?: ReactNode;
}) {
  const panel = useId();
  return <div className="brain-tool">
    <div className="brain-status">
      {topic}
      <button className="brain-tool-toggle" type="button" aria-expanded={opened !== null} aria-controls={opened === null ? undefined : panel}
        onClick={() => open(opened === null ? tool : null)}>
        <span className="ui-text-truncate" aria-live="polite">{statusText(tool, text("brain.thinking"))}</span>
        <Icon name="down" size={14} />
      </button>
    </div>
    {opened === null ? null : <ToolDetail id={panel} tool={opened} />}
  </div>;
}

function ToolDetail({ id, tool }: { readonly id: string; readonly tool: ToolEntry }) {
  const output = useRef<HTMLPreElement>(null);
  const atEnd = useRef(true);
  useLayoutEffect(() => {
    if (output.current !== null && atEnd.current) output.current.scrollTop = output.current.scrollHeight;
  }, [tool.output]);
  return <section className="brain-tool-detail" id={id} aria-label={toolName(tool.name)}>
    <div className="brain-tool-heading"><strong>{toolName(tool.name)}</strong><span>{text(`tool.state.${tool.state}`)}</span></div>
    {tool.summary === true ? <p role="status">{text("tool.loading")}</p> : <>
      <span>{text("tool.input")}</span>
      <pre className="raw" tabIndex={0} aria-label={text("tool.input")}>{tool.input}</pre>
      <span>{text("tool.output")}</span>
      {tool.output === "" ? <p>{text("tool.noOutput")}</p> : <pre className="raw" ref={output} tabIndex={0} aria-label={text("tool.output")} onScroll={({ currentTarget }) => {
        atEnd.current = currentTarget.scrollHeight - currentTarget.scrollTop - currentTarget.clientHeight <= 1;
      }}>{tool.output}</pre>}
    </>}
  </section>;
}
