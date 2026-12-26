import { describe, expect, it } from "vitest";
import { startCards, startedWith } from "./chains.js";
import { holdCard, startCard } from "./fixtures.js";

describe("start cards", () => {
  it("lists the chains to start in ticket order, and nothing else", () => {
    expect(startCards([startCard(3), holdCard("a1"), startCard(1)]).map((card) => card.key)).toEqual(["start:1", "start:3"]);
  });

  it("finds the cards a start names, and nothing else", () => {
    expect(startedWith([startCard(1), startCard(2), holdCard("a1")], ["start:2", "hold:a1", "start:9"]).map((card) => card.key)).toEqual(["start:2"]);
  });
});
