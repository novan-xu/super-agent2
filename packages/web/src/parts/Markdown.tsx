import { CodeBlock, DataTable, MarkdownSource } from "./MarkdownBlocks.js";
import { memo } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";

interface MarkdownNode {
  type: string;
  value?: string;
  children?: MarkdownNode[];
}

function htmlAsText(node: MarkdownNode): void {
  if (node.type === "html") {
    node.type = "text";
  }
  for (const child of node.children ?? []) {
    htmlAsText(child);
  }
}

function remarkHtmlAsText() {
  return (tree: MarkdownNode) => htmlAsText(tree);
}

const plugins = [remarkGfm, remarkHtmlAsText];
const pluginsWithBreaks = [remarkBreaks, ...plugins];

const components: Components = {
  pre: CodeBlock,
  table: DataTable,
  a: ({ href, children }) => (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  ),
  img: ({ src, alt }) => (
    <a href={typeof src === "string" ? src : undefined} target="_blank" rel="noopener noreferrer">
      {alt}
    </a>
  ),
};

export const Markdown = memo(function Markdown({ text, preserveBreaks = false }: { readonly text: string; readonly preserveBreaks?: boolean }) {
  return (
    <MarkdownSource value={text}>
      <ReactMarkdown remarkPlugins={preserveBreaks ? pluginsWithBreaks : plugins} components={components} skipHtml={false}>
        {text}
      </ReactMarkdown>
    </MarkdownSource>
  );
});
