import type { ProviderGap } from "@super-agent2/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { startCard } from "../live/fixtures.js";
import type { CardUse } from "../live/waiting.js";
import { StartCard } from "./StartCard.js";

const idleUse: CardUse = { step: "idle", verdict: null, failure: null };
const by = { machine: "default", engine: "default", model: "default", effort: "default" } as const;
const gap = (engine: ProviderGap["engine"], missing: ProviderGap["missing"]): ProviderGap => ({ engine, missing, machine: "pc", model: "m-1", effort: "high" });

it("explains the provider a start fell through to", () => {
  const card = startCard(1, { choice: { by: { ...by, skipped: [gap("claude", "model")] } } });
  const html = renderToStaticMarkup(<StartCard card={card} use={idleUse} focused={false} start={() => undefined} choose={() => undefined} />);
  expect(html).toContain("Claude Code 在 pc 上不提供 m-1，改用 Codex");
});

it("lists what each provider lacks when none can run", () => {
  const card = startCard(1, { choice: { engine: "claude", missing: ["engine"], by: { ...by, skipped: [gap("claude", "signIn"), gap("codex", "effort"), gap("dsh", "reserved")] } } });
  const html = renderToStaticMarkup(<StartCard card={card} use={idleUse} focused={false} start={() => undefined} choose={() => undefined} />);
  expect(html).toContain("<li>Claude Code 在 pc 上未登录</li><li>Codex 在 pc 上不给 m-1 提供 high 推理强度</li><li>dsh 只在排在它前面的供应商都不可用时使用</li>");
  expect(html).not.toContain("改用");
});
