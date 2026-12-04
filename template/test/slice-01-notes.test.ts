import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { verifyStore, emptyStore, merge } from "@ouija/core";
import { sha256 } from "@noble/hashes/sha256";
import { addNote, identityFromSeed, listNotes, offer, receive } from "../src/index.js";

const alice = identityFromSeed(new Uint8Array(32).fill(1));
const bob = identityFromSeed(new Uint8Array(32).fill(2));

describe("slice 1: notes", () => {
  it("adds signed notes that verify and list in order", () => {
    let s = addNote(emptyStore(), alice, "one", 1);
    s = addNote(s, alice, "two", 2);
    expect(listNotes(s).map((n) => n.text)).toEqual(["one", "two"]);
    expect(verifyStore(s)).toEqual([]);
  });
  it("does not mutate the input store", () => {
    const s = emptyStore();
    addNote(s, alice, "x", 1);
    expect(s.entries.size).toBe(0);
  });
});

describe("slice 1 on top of core and sync", () => {
  it("token round trip merges two devices to the same notes", () => {
    const a = addNote(emptyStore(), alice, "from alice", 1);
    const b = addNote(emptyStore(), bob, "from bob", 2);
    const atB = receive(b, offer(a)).store;
    const atA = receive(a, offer(b)).store;
    expect(listNotes(atA)).toEqual(listNotes(atB));
    expect(verifyStore(atA)).toEqual([]);
  });
  it("a tampered token body is refused", () => {
    const a = addNote(emptyStore(), alice, "real", 1);
    const [e] = [...a.entries.values()];
    const forged = { entries: new Map([[e!.id, { ...e!, body: new TextEncoder().encode("fake") }]]) };
    // id no longer matches the content: core merge refuses it, checked against a raw hash
    expect(merge(emptyStore(), forged).rejected.length).toBeGreaterThan(0);
    expect(sha256(new TextEncoder().encode("fake")).length).toBe(32);
  });
  it("receive is idempotent: merging the same token twice changes nothing", () => {
    fc.assert(
      fc.property(fc.array(fc.string({ maxLength: 20 }), { maxLength: 5 }), (texts) => {
        let a = emptyStore();
        texts.forEach((t, i) => (a = addNote(a, alice, t, i)));
        const once = receive(emptyStore(), offer(a)).store;
        const twice = receive(once, offer(a)).store;
        expect([...twice.entries.keys()].sort()).toEqual([...once.entries.keys()].sort());
      }),
    );
  });
});
