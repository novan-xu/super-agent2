import { describe, expect, it, vi } from "vitest";
import { articleName, fetchArticle, uniqueArticleName } from "./agent-wring.js";
import { transferFileBytes } from "./transfer.js";

const product = "cc992985d3ce4559";
const fallback = `${product}.html`;

describe("Agent_wring article names", () => {
  it.each([
    [null, fallback],
    ["inline; filename=plain.html", "plain.html"],
    ['inline; filename="semi;colon.html"', "semi;colon.html"],
    ["inline; filename=plain.html; filename*=UTF-8''%E6%96%87%E7%AB%A0.html", "文章.html"],
    ["inline; filename=plain.html; filename*=UTF-8''%ZZ.html", "plain.html"],
    ['inline; filename="../unsafe.html"', fallback],
    ["inline; filename*=UTF-8''bad%5Cname.html", fallback],
    ["inline; filename*=UTF-8''bad%00name.html", fallback],
    ["inline; filename=article.txt", fallback],
    ["inline; filename=one.html; filename=two.html", fallback],
  ])("reads %s", (header, expected) => expect(articleName(header, product)).toBe(expected));

  it("avoids collisions with existing suffixes and respects the name length limit", () => {
    const used = new Set<string>();
    expect(uniqueArticleName("title.html", used)).toBe("title.html");
    expect(uniqueArticleName("title (2).html", used)).toBe("title (2).html");
    expect(uniqueArticleName("title.html", used)).toBe("title (3).html");
    const long = `${"文".repeat(115)}.html`;
    expect(uniqueArticleName(long, used)).toBe(long);
    expect(Array.from(uniqueArticleName(long, used))).toHaveLength(120);
  });
});

it("stops writing when a streamed article crosses the transfer file limit", async () => {
  const block = new Uint8Array(1024 * 1024);
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
    let remaining = transferFileBytes;
    const body = new ReadableStream<Uint8Array>({ pull(controller) {
      if (remaining > 0) {
        controller.enqueue(block);
        remaining -= block.length;
      } else {
        controller.enqueue(Uint8Array.of(1));
        controller.close();
      }
    } });
    return new Response(body, { headers: { "content-type": "text/html" } });
  });
  let written = 0;
  try {
    await expect(fetchArticle({ name: "Agent_wring", url: "https://example.com/mcp", token: "token" }, product, new AbortController().signal, (offset, bytes) => {
      if (offset === 0) written = 0;
      written += bytes.length;
    })).rejects.toThrow("100 MiB delivery limit");
    expect(written).toBe(transferFileBytes);
  } finally {
    fetch.mockRestore();
  }
});

it.each([502, 503, 504, "refused"] as const)("waits out %s and then writes the article", async (outage) => {
  let failures = 3;
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
    if (failures-- <= 0) return new Response("<p>saved</p>", { headers: { "content-type": "text/html" } });
    if (outage === "refused") throw new TypeError("fetch failed");
    return new Response(null, { status: outage });
  });
  const waits: number[] = [];
  try {
    const file = await fetchArticle({ name: "Agent_wring", url: "https://example.com/mcp", token: "token" }, product, new AbortController().signal, () => undefined, async (milliseconds) => {
      waits.push(milliseconds);
    });
    expect(file).toMatchObject({ name: fallback, size: 12 });
    expect(waits).toEqual([5_000, 10_000, 20_000]);
  } finally {
    fetch.mockRestore();
  }
});
