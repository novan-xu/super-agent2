import { kindOf } from "@super-agent2/catalog";
import { DeliveryFileName } from "@super-agent2/protocol";
import { attachmentPath, ticketFilePath } from "../hub/api.js";
import type { ViewFile } from "../live/file-preview.js";
import { useFilePreview } from "./FilePreview.js";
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

function embeddedImage(src: string, alt: string): ViewFile | undefined {
  const attachment = /^\/api\/attachments\/([a-f0-9]{32})$/.exec(src);
  if (attachment) {
    const id = attachment[1]!;
    return { name: alt || id, url: attachmentPath(id), mime: "", size: 0, inlineImage: true };
  }
  const ticket = /^\/api\/tickets\/([1-9]\d*)\/files\/([^/?#]+)$/.exec(src);
  if (!ticket || !Number.isSafeInteger(Number(ticket[1]))) return;
  let name: string;
  try {
    name = decodeURIComponent(ticket[2]!);
  } catch {
    return;
  }
  if (!DeliveryFileName.safeParse(name).success || !["image", "vector"].includes(kindOf({ name, mime: "" }))) return;
  return { name, url: ticketFilePath(Number(ticket[1]), name), mime: "", size: 0 };
}

const MarkdownImage: Components["img"] = ({ src, alt }) => {
  const preview = useFilePreview();
  const href = typeof src === "string" ? src : undefined;
  const file = href && embeddedImage(href, alt ?? "");
  if (!file) return <a href={href} target="_blank" rel="noopener noreferrer">{alt}</a>;
  return <a href={file.url} download onClick={event => {
    if (!preview) return;
    event.preventDefault();
    preview([file], 0);
  }}>
    <img className="markdown-image" loading="lazy" src={file.url} alt={alt || file.name} />
  </a>;
};

const components: Components = {
  pre: CodeBlock,
  table: DataTable,
  a: ({ href, children }) => (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  ),
  img: MarkdownImage,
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
