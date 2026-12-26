import { copyFileSync, cpSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";
import react from "@vitejs/plugin-react";
import { build, defineConfig } from "vite";
import { checkScriptBudget, scriptBudget } from "./size-budget.js";
import { versionThemeScript } from "./theme-version.js";
import { listShellFiles } from "./shell-files.js";
import { cacheShape } from "./src/hub/cache-shape.js";

export default defineConfig({
  define: { "import.meta.env.VITE_CACHE_SHAPE": JSON.stringify(createHash("sha256").update(cacheShape()).digest("hex").slice(0, 16)) },
  plugins: [react(), { name: "versioned-icons", async closeBundle() {
    const icons = ["apple-touch-icon.png", "mark.svg", "icon-192.png", "icon-512.png", "icon-maskable-512.png"];
    const urls = new Map<string, string>();
    for (const name of icons) {
      const source = `dist/icons/${name}`;
      const hash = createHash("sha256").update(readFileSync(source)).digest("hex");
      const versioned = name.replace(/\.(png|svg)$/, `.${hash}.$1`);
      copyFileSync(source, `dist/icons/${versioned}`);
      urls.set(name, `/icons/${versioned}`);
    }
    const htmlPath = "dist/index.html";
    let html = readFileSync(htmlPath, "utf8");
    for (const name of icons) html = html.replaceAll(`/icons/${name}`, urls.get(name)!);
    for (const [name, url] of urls) {
      const match = /^\/icons\/(.+)\.([a-f0-9]{64})\.(png|svg)$/.exec(url);
      if (match === null) throw new Error(`Icon URL is not versioned: ${url}`);
      const bytes = readFileSync(`dist/icons/${match[1]}.${match[2]}.${match[3]}`);
      const htmlReferenceRequired = name === "apple-touch-icon.png" || name === "mark.svg";
      if (createHash("sha256").update(bytes).digest("hex") !== match[2] || (htmlReferenceRequired && !html.includes(url))) throw new Error(`Icon URL does not match its content or HTML reference: ${url}`);
    }
    await build({
      configFile: false,
      build: {
        copyPublicDir: false,
        emptyOutDir: false,
        lib: { entry: "src/theme/theme.ts", name: "SuperAgentAppearance", formats: ["iife"], fileName: () => "theme.js" },
      },
    });
    html = versionThemeScript(html, readFileSync("dist/theme.js"));
    writeFileSync(htmlPath, listShellFiles(html, readdirSync("dist/assets")));
    await build({
      configFile: false,
      build: {
        copyPublicDir: false,
        emptyOutDir: false,
        lib: { entry: "src/worker/sw.ts", name: "SuperAgentWorker", formats: ["iife"], fileName: () => "sw.js" },
      },
    });
    const workerPath = "dist/sw.js";
    writeFileSync(workerPath, readFileSync(workerPath, "utf8").replaceAll("/icons/icon-192.png", urls.get("icon-192.png")!));
  } }, { name: "pdf-assets", closeBundle() {
    const root = dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"));
    mkdirSync("dist/pdfjs", { recursive: true });
    for (const folder of ["cmaps", "standard_fonts"]) cpSync(join(root, folder), join("dist/pdfjs", folder), { recursive: true });
  } }, { name: "size-budget", writeBundle(options, bundle) {
    checkScriptBudget(options.dir!, Object.values(bundle).filter((output) => output.type === "chunk"), scriptBudget);
  } }],
  experimental: { renderBuiltUrl: (_filename, { hostType }) => hostType === "js" ? { relative: true } : undefined },
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: "framework", test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/, priority: 2, includeDependenciesRecursively: false },
            { name: "contract", test: /(node_modules[\\/]zod|packages[\\/](protocol|catalog))[\\/]/, priority: 1, includeDependenciesRecursively: false },
          ],
        },
      },
    },
  },
});
