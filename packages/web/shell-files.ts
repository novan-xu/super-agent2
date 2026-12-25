import { shellFilesTag } from "./src/worker/shell-contract.js";

export function listShellFiles(html: string, assets: readonly string[]): string {
  const referenced = [...html.matchAll(/ (?:src|href)="(\/(?:assets|icons)\/[^"]+|\/theme\.js\?v=[^"]+)"/g)].map((match) => match[1]!);
  const built = assets.filter((name) => !name.endsWith(".map")).map((name) => `/assets/${name}`);
  const files = [...new Set([...referenced, ...built])].sort();
  if (!html.includes("</head>") || !referenced.some((file) => file.startsWith("/assets/"))) throw new Error("The page shell references no built script");
  return html.replace("</head>", `  ${shellFilesTag(files)}\n</head>`);
}
