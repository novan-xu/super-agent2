import { text } from "@super-agent2/catalog";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { Components } from "react-markdown";
import { ScrollEdges } from "../ui/ScrollEdges.js";
import { Button } from "../ui/Button.js";
import { Diagram, diagramLanguage, useDiagram } from "./Diagram.js";
import { CopyButton } from "./CopyButton.js";

export const MarkdownSource = createContext("");

export const CodeBlock: Components["pre"] = ({ node }) => {
  const element = node?.children[0];
  const content = element?.type === "element" ? element.children[0] : undefined;
  const code = content?.type === "text" ? content.value.replace(/\n$/, "") : "";
  const classes = element?.type === "element" ? element.properties.className : undefined;
  const language = Array.isArray(classes) ? String(classes[0]).replace(/^language-/, "") : "";
  const source = useContext(MarkdownSource);
  const kind = diagramLanguage(language, source.slice(node?.position?.start.offset, node?.position?.end.offset));
  const url = useDiagram(kind, code);
  const [failed, setFailed] = useState<string>();
  const [showCode, setShowCode] = useState(false);
  const error = url === null || (url && failed === url);
  const [tokens, setTokens] = useState<{ code: string; language: string; body: ReactNode }>();
  useEffect(() => {
    if (!language || !code) return;
    let active = true;
    const timer = window.setTimeout(async () => {
      const body = await import("./highlight.js").then(module => module.highlight(language.toLowerCase(), code)).catch(() => code);
      if (active) setTokens({ code, language, body });
    }, 160);
    return () => { active = false; window.clearTimeout(timer); };
  }, [code, language]);
  return <div className="markdown-block markdown-code">
    <div className="markdown-header"><span className="ui-text-truncate">{language || text("markdown.plain")}</span>
      {error ? <span>{text("markdown.failed")}</span> : url ? <Button size="xs" variant="ghost" onClick={() => setShowCode(!showCode)}>
        {text(showCode ? "markdown.diagram" : "viewer.source")}
      </Button> : null}
      <CopyButton source={code} label={text("transfer.copy")} />
    </div>
    {url && !error && !showCode ? <Diagram url={url} fail={() => setFailed(url)} /> :
      <ScrollEdges axis="x"><pre><code>{tokens?.code === code && tokens.language === language ? tokens.body : code}</code></pre></ScrollEdges>}
  </div>;
};

export function csvCell(value: string) {
  return /[",\r\n]/.test(value) ? '"' + value.replaceAll('"', '""') + '"' : value;
}

export const DataTable: Components["table"] = ({ node, children }) => {
  const source = useContext(MarkdownSource);
  const table = useRef<HTMLTableElement>(null);
  const markdown = () => source.slice(node?.position?.start.offset, node?.position?.end.offset);
  const csv = () => Array.from(table.current?.rows ?? [], row =>
    Array.from(row.cells, cell => csvCell(cell.textContent ?? "")).join(",")).join("\r\n");
  return <div className="markdown-block markdown-table">
    <ScrollEdges axis="x"><table ref={table}>{children}</table></ScrollEdges>
    <div className="markdown-tools">
      <CopyButton source={markdown} label={text("markdown.copyMarkdown")} />
      <CopyButton source={csv} label={text("markdown.copyCsv")} />
    </div>
  </div>;
};
