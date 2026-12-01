import { describe, expect, it } from "vitest";
import { describeCron, triggerCondition } from "./flow-trigger.js";

describe("trigger conditions", () => {
  it.each([
    ["30 17 * * *", "每天 17:30"],
    ["0 9 * * 1", "每周一 09:00"],
    ["5 8 * * 0", "每周日 08:05"],
    ["0 8 * * 1-5", "工作日 08:00"],
    ["15 * * * *", "每小时第 15 分"],
    ["*/5 * * * *", "*/5 * * * *"],
    ["30 17 1 * *", "30 17 1 * *"],
    ["60 17 * * *", "60 17 * * *"],
    ["0 24 * * *", "0 24 * * *"],
  ])("describes %s as %s", (cron, expected) => expect(describeCron(cron)).toBe(expected));

  it("describes the other trigger types and keeps unknown source flows identifiable", () => {
    expect(triggerCondition({ type: "manual" })).toBe("手动开始");
    expect(triggerCondition({ type: "service", source: "loom" })).toBe("收到 loom 的请求");
    expect(triggerCondition({ type: "folder", path: "inbox", pattern: "*.pdf", items: "files" })).toBe("inbox 出现新文件（*.pdf）");
    const flow = "00000000-0000-4000-8000-000000000001";
    expect(triggerCondition({ type: "flow", flow, on: "success" }, [{ id: flow, title: "导入" }])).toBe("「导入」成功完成后");
    expect(triggerCondition({ type: "flow", flow, on: "end" })).toBe(`「${flow}」结束后`);
    const at = new Date(2026, 11, 1, 17, 30).getTime();
    expect(triggerCondition({ type: "once", at })).toContain("17:30");
  });
});
