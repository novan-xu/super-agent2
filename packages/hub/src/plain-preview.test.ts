import { describe, expect, it } from "vitest";
import { plainPreview } from "./plain-preview.js";

describe("plainPreview", () => {
  it.each([
    ["上次清理释放了 **14 GiB**", "上次清理释放了 14 GiB"],
    ["## 本周\n- [维护记录](https://example.com/a_(b)) 和 `snake_case`\n1. 这是*重点*内容\n> 引用\n- [x] 完成", "本周 维护记录 和 snake_case 这是重点内容 引用 完成"],
    ["```js\nconst total = a * b;\n```", "const total = a * b;"],
    ["| 工作 | 进度 |\n| --- | --- |\n| 浇水 | 完成 |", "工作 进度 浇水 完成"],
    ["![示意图](u.png) ~~旧计划~~ ***新计划*** <https://example.com/x>", "示意图 旧计划 新计划 https://example.com/x"],
    ["**见 `pnpm check`** 和 \\*原样\\*", "见 pnpm check 和 *原样*"],
  ])("strips the marks of %j", (markdown, plain) => {
    expect(plainPreview(markdown)).toBe(plain);
  });

  it.each([
    "src/*.ts and test/*.ts",
    "snake_case_name, 2 * 3 * 4 and https://example.com/a__b__c",
    "2026. 完成了 C# 和 a|b 的比较",
  ])("leaves %j as it is", (plain) => {
    expect(plainPreview(plain)).toBe(plain);
  });

  it("keeps the preview to 240 characters after stripping", () => {
    expect(plainPreview(`**${"长".repeat(300)}**`)).toBe("长".repeat(240));
  });
});
