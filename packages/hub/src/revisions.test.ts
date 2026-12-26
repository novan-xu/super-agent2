import type { Conversation } from "@super-agent2/protocol";
import { describe, expect, it } from "vitest";
import { createTopicListRevisions, revised } from "./revisions.js";

const topic = (id: string, title = id): Conversation => ({ id, title, state: "idle", topicState: "active", repository: null, provider: null, createdAt: 1, updatedAt: 1 });

describe("topic list revisions", () => {
  it("answers a known revision with the changed and removed topics alone, and a restarted hub still knows an unchanged list", () => {
    const list = [topic("a"), topic("b"), topic("c")];
    const since = createTopicListRevisions();
    const first = since(list, null);
    expect(first).toEqual({ revision: first.revision, conversations: list });
    expect(createTopicListRevisions()([...list].reverse(), first.revision)).toEqual({ revision: first.revision, since: first.revision, conversations: [], removed: [] });
    const next = since([topic("b", "renamed"), topic("c"), topic("d")], first.revision);
    expect(next).toMatchObject({ since: first.revision, conversations: [{ id: "b", title: "renamed" }, { id: "d" }], removed: ["a"] });
    expect(next.revision).not.toBe(first.revision);
  });

  it("sends the whole list for a revision it no longer remembers", () => {
    const since = createTopicListRevisions(2);
    const { revision } = since([topic("a")], null);
    since([topic("b")], null);
    since([topic("c")], null);
    expect(since([topic("a"), topic("d")], revision)).not.toHaveProperty("since");
    expect(since([topic("a")], "unknown")).toMatchObject({ conversations: [{ id: "a" }] });
  });

  it("marks an answer that did not change", () => {
    const { revision } = revised({ value: 1 }, null);
    expect(revised({ value: 1 }, revision)).toEqual({ revision, unchanged: true });
    expect(revised({ value: 2 }, revision)).toMatchObject({ value: 2 });
  });
});
