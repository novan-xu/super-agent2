import { createLowlight } from "lowlight";
import type { ReactNode } from "react";

const grammars = {
  javascript: () => import("highlight.js/lib/languages/javascript"),
  typescript: () => import("highlight.js/lib/languages/typescript"),
  json: () => import("highlight.js/lib/languages/json"),
  bash: () => import("highlight.js/lib/languages/bash"),
  powershell: () => import("highlight.js/lib/languages/powershell"),
  python: () => import("highlight.js/lib/languages/python"),
  yaml: () => import("highlight.js/lib/languages/yaml"),
  sql: () => import("highlight.js/lib/languages/sql"),
  diff: () => import("highlight.js/lib/languages/diff"),
  css: () => import("highlight.js/lib/languages/css"),
  xml: () => import("highlight.js/lib/languages/xml"),
};
const aliases = new Map(Object.entries({
  js: "javascript", jsx: "javascript", ts: "typescript", tsx: "typescript", sh: "bash", shell: "bash",
  pwsh: "powershell", ps1: "powershell", py: "python", yml: "yaml", html: "xml", patch: "diff",
}));
const highlighter = createLowlight();

type Token = ReturnType<typeof highlighter.highlight>["children"][number];

function render(token: Token, index: number): ReactNode {
  if (token.type === "text") return token.value;
  if (token.type !== "element") return null;
  const classes = token.properties.className;
  return <span key={index} className={Array.isArray(classes) ? classes.join(" ") : undefined}>{token.children.map(render)}</span>;
}

export async function highlight(language: string, code: string) {
  const name = aliases.get(language) ?? language;
  if (!Object.hasOwn(grammars, name)) return code;
  if (!highlighter.registered(name)) {
    const grammar = await grammars[name as keyof typeof grammars]();
    highlighter.register(name, grammar.default);
  }
  return highlighter.highlight(name, code).children.map(render);
}
