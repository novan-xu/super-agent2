import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { MoreView } from "./MoreView.js";

describe("remote navigation", () => {
  it("opens the only online peer directly", () => {
    const html = renderToStaticMarkup(<MoreView navigate={vi.fn()} settings={null} memoryCount={0} allowance={null} status={null} peers={[{ name: "local", online: true }]} />);
    expect(html).toContain('href="/remote/local/"');
  });

  it("shows an offline only peer without enabling navigation", () => {
    const html = renderToStaticMarkup(<MoreView navigate={vi.fn()} settings={null} memoryCount={0} allowance={null} status={null} peers={[{ name: "local", online: false }]} />);
    expect(html).toContain('aria-disabled="true"');
    expect(html).toContain("远程控制 · 离线");
    expect(html).not.toContain('href="/remote/local/"');
  });
});
