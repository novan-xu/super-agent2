import { createHash } from "node:crypto";
import { pageBuildName } from "@super-agent2/protocol/page-paths";
import { shellFilesTag } from "./src/worker/shell-contract.js";

export function listShellFiles(html: string, assets: readonly string[]): string {
  const referenced = [...html.matchAll(/ (?:src|href)="(\/(?:assets|icons)\/[^"]+|\/theme\.js\?v=[^"]+)"/g)].map((match) => match[1]!);
  const built = assets.filter((name) => !name.endsWith(".map")).map((name) => `/assets/${name}`);
  const files = [...new Set([...referenced, ...built])].sort();
  if (!html.includes("</head>") || !referenced.some((file) => file.startsWith("/assets/"))) throw new Error("The page shell references no built script");
  const listed = html.replace("</head>", `  ${shellFilesTag(files)}\n</head>`);
  const build = createHash("sha256").update(listed).digest("hex").slice(0, 16);
  return listed.replace("</head>", `  <meta name="${pageBuildName}" content="${build}">\n</head>`);
}
