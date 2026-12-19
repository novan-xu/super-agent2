import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { largestMessageBytes, readDeploymentFile } from "@super-agent2/protocol";
import { shellInvocation, windowsPowerShell } from "@super-agent2/programs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkTaskHandback, deploymentCommand, deploymentProblem, outputFolder, readDeploymentAt, travelsInline, taskPaths } from "./task.js";

let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "runner-task-"));
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

const summary = { en: "Wrote it", zh: "写好了" };

function handBack(files: Readonly<Record<string, string>>, handback: unknown) {
  const paths = taskPaths(home, 1);
  mkdirSync(outputFolder(paths), { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(outputFolder(paths), name), content);
  }
  writeFileSync(paths.handback, JSON.stringify(handback));
  return paths;
}

describe("the text of a task result", () => {
  it("travels inline when it fits in one message of the link", () => {
    const paths = handBack({ "result.md": "Hello" }, { text: "result.md", summary });
    expect(checkTaskHandback({ paths })).toEqual({ ok: true, outcome: "done", text: "Hello", files: [], report: summary, decisions: [] });
    expect(travelsInline("x".repeat(100))).toBe(true);
    expect(largestMessageBytes).toBe(64 * 1024 * 1024);
  });

  it("reaches the owner as a file, whole, when it is too long to travel inline", () => {
    const long = "第一段。".repeat(100);
    const paths = handBack({ "result.md": long, "table.csv": "a,b" }, { text: "result.md", files: ["table.csv"], summary });
    expect(checkTaskHandback({ paths, inlineBytes: 64 })).toEqual({
      ok: true,
      outcome: "done",
      text: null,
      files: [
        { name: "result.md", size: Buffer.byteLength(long), mediaType: "text/markdown" },
        { name: "table.csv", size: 3, mediaType: "text/csv" },
      ],
      report: summary,
      decisions: [],
    });
  });

  it("delivers both original files when the language copies only fit separately", () => {
    const text = { en: "result.en.md", zh: "result.zh.md" };
    const paths = handBack({ [text.en]: "Line.\n".repeat(5), [text.zh]: "文本。\n".repeat(3) }, { text, report: summary });
    expect(checkTaskHandback({ paths, inlineBytes: 64 })).toMatchObject({
      ok: true, text: null, textFiles: text, files: [{ name: text.en }, { name: text.zh }],
    });
  });
});

describe("a task's hand-back", () => {
  it("may be a report alone, done or failed", () => {
    const report = { en: "Deployed", zh: "部署好了" };
    expect(checkTaskHandback({ paths: handBack({}, { outcome: "done", report }) })).toEqual({ ok: true, outcome: "done", text: null, files: [], report, decisions: [] });
    expect(checkTaskHandback({ paths: handBack({}, { outcome: "failed", report }) })).toMatchObject({ ok: true, outcome: "failed" });
  });

  it.each([
    { products: [] },
    { products: ["../article.html"] },
    { products: ["cc992985d3ce4559", "cc992985d3ce4559"] },
  ])("rejects an invalid Agent_wring product list ($products)", ({ products }) => {
    const paths = handBack({}, { report: summary, products });
    expect(checkTaskHandback({ paths, agentWringArticle: true })).toMatchObject({ ok: false, problem: expect.stringContaining('"products"') });
  });

  it.each(["done", "failed"])("keeps unsaved HTML for a %s Agent_wring task", (outcome) => {
    const paths = handBack({ "a.html": "draft" }, { outcome, report: summary, files: ["a.html"] });
    expect(checkTaskHandback({ paths, agentWringArticle: true })).toMatchObject({
      ok: true, outcome, files: [{ name: "a.html", size: 5, mediaType: "text/html" }],
    });
  });

  it("accepts saved products alone and checks any accompanying files", () => {
    const products = ["cc992985d3ce4559"];
    const paths = handBack({}, { report: summary, products });
    expect(checkTaskHandback({ paths, agentWringArticle: true })).toMatchObject({ ok: true, products, files: [] });
    const missing = handBack({}, { report: summary, products, files: ["missing.html"] });
    expect(checkTaskHandback({ paths: missing, agentWringArticle: true })).toMatchObject({ ok: false, problem: expect.stringContaining("missing.html") });
  });

  it("accepts a failed Agent_wring article hand-back without product IDs", () => {
    const paths = handBack({}, { outcome: "failed", report: summary });
    expect(checkTaskHandback({ paths, agentWringArticle: true })).toMatchObject({ ok: true, outcome: "failed", text: null, files: [], report: summary });
  });

  it("asks again for an outcome it does not know, or a report without its Chinese copy", () => {
    const wrong = checkTaskHandback({ paths: handBack({}, { outcome: "partly", report: { en: "x", zh: "好" } }) });
    expect(wrong.ok ? "" : wrong.problem).toContain('"outcome" ("done" or "failed")');
    expect(checkTaskHandback({ paths: handBack({}, { outcome: "done", report: { en: "x", zh: "x" } }) }).ok).toBe(false);
  });

  it("carries the decisions the worker made on the owner's behalf, and asks again for one without its Chinese copy", () => {
    const report = { en: "Deployed", zh: "部署好了" };
    const decision = {
      chosen: { en: "Kept the old port", zh: "沿用旧端口" },
      why: { en: "The proxy points at it", zh: "反向代理指向它" },
      otherOptions: { en: "A new port and a proxy change", zh: "换新端口并改代理" },
    };
    expect(checkTaskHandback({ paths: handBack({}, { outcome: "done", report, decisions: [decision] }) })).toMatchObject({ ok: true, decisions: [decision] });
    const wrong = checkTaskHandback({ paths: handBack({}, { outcome: "done", report, decisions: [{ ...decision, why: { en: "x", zh: "x" } }] }) });
    expect(wrong.ok ? "" : wrong.problem).toContain('"decisions" (each with "chosen", "why" and "otherOptions"');
  });
});

describe("a deployment's recipe in the checkout", () => {
  const recipe = { target: "pc", deploy: "./deploy.sh", health: { command: "./health.sh" }, rollback: "./rollback.sh" };

  function checkout(file: unknown): string {
    const folder = join(home, "checkout");
    mkdirSync(join(folder, ".superagent2"), { recursive: true });
    if (file !== undefined) {
      writeFileSync(join(folder, ".superagent2", "deployment.json"), typeof file === "string" ? file : JSON.stringify(file));
    }
    return folder;
  }

  it("is followed only on the machine it names", () => {
    expect(deploymentProblem(readDeploymentAt(checkout(recipe)), "pc", "abc1234")).toBeUndefined();
    expect(deploymentProblem(readDeploymentAt(checkout(recipe)), "mini", "abc1234")).toContain("names the machine pc, and this machine is mini");
  });

  it("is refused when it is missing or not valid", () => {
    expect(deploymentProblem(readDeploymentAt(checkout(undefined)), "pc", "abc1234")).toContain("There is no .superagent2/deployment.json at abc1234");
    expect(deploymentProblem(readDeploymentAt(checkout({ ...recipe, target: "nas" })), "pc", "abc1234")).toContain("not a valid deployment file");
  });

  it("passes the Super Agent deployment commands to SSH on the platform shell", () => {
    const reading = readDeploymentFile(readFileSync(new URL("../../../.superagent2/deployment.json", import.meta.url), "utf8"));
    if (!reading.ok) throw new Error(reading.reason);
    const windows = process.platform === "win32";
    writeFileSync(join(home, "record.cjs"), "process.stdout.write(JSON.stringify(process.argv.slice(2)));\n");
    writeFileSync(join(home, windows ? "ssh.cmd" : "ssh"), windows
      ? `@echo off\r\n"${process.execPath}" "%~dp0record.cjs" %*\r\n`
      : '#!/bin/sh\nexec node "$(dirname "$0")/record.cjs" "$@"\n', { mode: 0o755 });
    const env = { ...process.env };
    const pathKey = Object.keys(env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
    env[pathKey] = [home, env[pathKey]].join(delimiter);
    const commit = "abc1234".padEnd(40, "0");
    const { deploy, health, rollback } = reading.file;
    for (const shell of windows ? [undefined, windowsPowerShell(env)] : [undefined]) {
      for (const [template, operation] of [[deploy, `release ${commit}`], [health.command, "health"], [rollback, "rollback"]] as const) {
        const command = shellInvocation(deploymentCommand(template, commit), shell);
        const result = spawnSync(command.file, command.args, { shell: command.shell, env, encoding: "utf8", windowsHide: true });
        expect(result.status, result.stderr || result.error?.message).toBe(0);
        expect(JSON.parse(result.stdout)).toEqual(["novan-nas-maintenance", `bash /share/Container/superagent2/deploy.sh ${operation}`]);
      }
    }
  });
});
