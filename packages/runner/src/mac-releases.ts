import type { ProgramId } from "@super-agent2/protocol";
import { parse } from "yaml";
import { z } from "zod";
import type { AppSystem, MacBundle } from "./desktop-apps.js";
import { explain, type Explanation, UpdateError } from "./update-reason.js";

const openAI = "https://persistent.oaistatic.com/codex-app-prod/";
const claude = "https://downloads.claude.ai/releases/darwin/";
const antigravity = "https://antigravity-hub-auto-updater-974169037036.us-central1.run.app/manifest/";
const deepSeek = "https://download.deepseek.com/dsh-desk/";

export const macVendors = {
  codex: { id: "com.openai.codex", team: "2DC432GLL2", route: "OpenAI Sparkle" },
  claude: { id: "com.anthropic.claudefordesktop", team: "Q6L2SF6YDW", route: "Anthropic Squirrel" },
  antigravity: { id: "com.google.antigravity", team: "EQHXZ8M8AV", route: "Google Antigravity" },
  dsh: { id: "com.deepseek.dsh", team: "NAN929V4UM", route: "DeepSeek stable" },
};

const deepSeekFeed = (arch: string) => `${deepSeek}feeds/mac-${arch}/`;

export function macVendorProblem(program: ProgramId, bundle: MacBundle, arch: string): Explanation | undefined {
  const vendor = macVendors[program];
  if (bundle.team !== vendor.team) {
    return bundle.team === undefined ? explain("noTeam", { team: vendor.team, id: vendor.id }) : explain("wrongTeam", { team: vendor.team, id: vendor.id, found: bundle.team });
  }
  if (arch !== "arm64" && (arch !== "x64" || program === "codex")) return explain("noArchitecture", { arch, id: vendor.id });
  if (program === "antigravity" && bundle.feed !== antigravity) return explain("antigravityFeed");
  if (program === "dsh" && (bundle.feed !== deepSeekFeed(arch) || bundle.channel !== "stable")) return explain("harnessFeed", { arch });
  if (bundle.version === null) return explain("noAppVersion");
  return undefined;
}

export interface MacRelease {
  readonly version: string;
  readonly url: string;
  readonly sha512?: string;
}

const versionPattern = /^\d+\.\d+\.\d+(?:-rc\.\d+)?$/;
const squirrel = z.object({
  currentRelease: z.string().regex(versionPattern),
  releases: z.array(z.object({ version: z.string(), updateTo: z.object({ url: z.string() }) })),
});
const electron = z.object({
  version: z.string().regex(versionPattern),
  files: z.array(z.object({ url: z.string(), sha512: z.string().regex(/^[A-Za-z0-9+/]{86}==$/) })),
});

export async function macRelease(system: AppSystem, program: ProgramId, installed: string): Promise<MacRelease> {
  const arch = system.arch;
  const urls = {
    codex: `${openAI}appcast.xml`,
    claude: `${claude}${arch}/RELEASES.json`,
    antigravity: `${antigravity}latest-${arch}-mac.yml`,
    dsh: `${deepSeekFeed(arch)}stable-mac.yml`,
  };
  const response = await system.fetch(urls[program], {
    signal: AbortSignal.timeout(30_000), redirect: "error",
    headers: program === "antigravity" ? { "x-app-version": installed } : {},
  });
  if (!response.ok) throw new UpdateError("feedHttp", { status: String(response.status) });
  if (program === "codex") {
    const xml = await response.text();
    for (const [item] of xml.matchAll(/<item>[\s\S]*?<\/item>/g)) {
      const version = /<sparkle:shortVersionString>([\d.]+)<\/sparkle:shortVersionString>/.exec(item)?.[1];
      if (!version || !versionPattern.test(version) || !item.includes(`<sparkle:hardwareRequirements>${arch}</sparkle:hardwareRequirements>`)) continue;
      const url = `${openAI}ChatGPT-darwin-${arch}-${version}.zip`;
      if (/<enclosure\b[^>]*\burl="([^"]+)"/.exec(item)?.[1] === url) return { version, url };
    }
  } else if (program === "claude") {
    const { currentRelease: version, releases } = squirrel.parse(await response.json());
    const url = releases.find((entry) => entry.version === version)?.updateTo.url;
    const prefix = `${claude}${arch}/${version}/`;
    if (url?.startsWith(prefix) && /^Claude-[a-zA-Z0-9_-]+\.zip$/.test(url.slice(prefix.length))) return { version, url };
  } else {
    const { version, files } = electron.parse(parse(await response.text(), { maxAliasCount: 0 }));
    const file = files.find(({ url }) => {
      if (program === "dsh") return url === `${deepSeek}bin/mac-${arch}/stable/deepseek-harness-${version}-mac-${arch}.zip`;
      const prefix = `https://storage.googleapis.com/antigravity-public/antigravity-hub/${version}-`;
      const suffix = `/darwin-${arch === "arm64" ? "arm" : arch}/Antigravity.zip`;
      return url.startsWith(prefix) && url.endsWith(suffix) && /^\d+$/.test(url.slice(prefix.length, -suffix.length));
    });
    if (file) return { version, ...file };
  }
  throw new UpdateError("noArchive", { arch, route: macVendors[program].route });
}
