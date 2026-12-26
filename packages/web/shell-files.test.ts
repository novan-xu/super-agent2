import { describe, expect, it } from "vitest";
import { listShellFiles } from "./shell-files.js";
import { readShellFiles } from "./src/worker/shell-contract.js";

const html = `<head>
  <link rel="manifest" href="/manifest.webmanifest">
  <link rel="icon" href="/icons/mark.hash.svg">
  <script src="/theme.js?v=hash"></script>
  <script type="module" crossorigin src="/assets/index-a.js"></script>
</head>`;

describe("the files of the shell", () => {
  it("lists what the page references and every built asset, lazy ones included", () => {
    expect(readShellFiles(listShellFiles(html, ["index-a.js", "lazy-b.js", "lazy-b.js.map"]))).toEqual([
      "/assets/index-a.js", "/assets/lazy-b.js", "/icons/mark.hash.svg", "/theme.js?v=hash",
    ]);
  });

  it("fails the build when the page references no script", () => {
    expect(() => listShellFiles("<head></head>", ["index-a.js"])).toThrow("no built script");
  });
});
