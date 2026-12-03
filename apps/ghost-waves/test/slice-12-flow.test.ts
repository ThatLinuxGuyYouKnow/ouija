import { describe, expect, it } from "vitest";
import { describeArrival, tokenFromHash, tokenLink, exportToken, importToken } from "../src/index.js";
import { alice, bob, newMatch, play } from "./helpers.js";
import { emptyStore } from "@ouija/core";

describe("slice 12: back-and-forth flow", () => {
  it("a token survives a round trip through a link fragment", () => {
    const g = play(newMatch(2), "alice", 0);
    const token = exportToken(g.store, alice.id);
    const link = tokenLink("https://x.test/app/index.html?a=1#old", token);
    expect(link.startsWith("https://x.test/app/index.html?a=1#t=")).toBe(true);
    const back = tokenFromHash(new URL(link).hash);
    expect(back).toBe(token);
    expect(importToken(emptyStore(), back!).added.length).toBeGreaterThan(0);
    expect(tokenFromHash("#other")).toBeNull();
    expect(tokenFromHash("#t=")).toBeNull();
  });

  it("describeArrival says what arrived and what to do next", () => {
    const g0 = newMatch(2);
    const g1 = play(g0, "alice", 0);
    const g2 = play(g1, "bob", 0);
    const bobToken = exportToken(g2.store, bob.id);
    const aliceSide = importToken(g1.store, bobToken);
    const msg = describeArrival(g1.store, aliceSide.store, g0.matchId, alice.id);
    expect(msg).toMatch(/Opponent's round 1 run arrived: \d+ points\./);
    expect(msg).toContain("Your move: play round 2.");
    expect(describeArrival(aliceSide.store, aliceSide.store, g0.matchId, alice.id)).toMatch(/Nothing new/);
  });
});
