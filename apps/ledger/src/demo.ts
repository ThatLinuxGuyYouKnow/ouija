/**
 * The scripted run: claim, sync, ack, sync, then tampering that the reports
 * catch. Everything goes through the real modem in the simulated room, with
 * some sounds dropped. Returns what happened so tests can assert on it, and
 * calls `log` with a readable account for the demo video.
 */
import { chainOf } from "@ouija/core";
import { addClaim } from "./kinds.js";
import { Ledger } from "./ledger.js";
import { claimBody, CLAIM } from "./kinds.js";
import { describe, type SyncReport } from "./report.js";
import { room, type Room } from "./sim.js";
import { soundSync } from "./sync.js";
import { balanceLines, claimRows, estimateSeconds } from "./ui.js";
import { encodeEntries } from "./wire.js";

export interface SyncRun {
  label: string;
  a: SyncReport;
  b: SyncReport;
  sounds: number;
  dropped: number;
  /** Seconds of sound played in the simulated room, including the pause after each sound. */
  seconds: number;
  /** Entry ids each phone holds when the sync ends, sorted. */
  ids: { alice: string[]; bob: string[] };
  /** Bob's claim list when the sync ends. */
  bobClaims: { amount: number; status: string }[];
}

export interface DemoResult {
  alice: Ledger;
  bob: Ledger;
  runs: SyncRun[];
}

const seed = (n: number) => new Uint8Array(32).fill(n);

export async function runDemo(opts: { loss?: number; seed?: number; log?: (line: string) => void } = {}): Promise<DemoResult> {
  const log = opts.log ?? (() => {});
  const r: Room = room(opts.loss ?? 0.2, opts.seed ?? 4);
  let t = 1_700_000_000_000;
  const clock = () => (t += 1000);
  const alice = Ledger.create(() => seed(1), "Alice", clock);
  const bob = Ledger.create(() => seed(2), "Bob", clock);
  const runs: SyncRun[] = [];

  const sync = async (label: string): Promise<SyncRun> => {
    const before = { ...r.stats };
    r.a.reset();
    r.b.reset();
    const [ra, rb] = await Promise.all([soundSync("initiator", r.a, alice), soundSync("responder", r.b, bob)]);
    alice.adopt(ra);
    bob.adopt(rb);
    const run: SyncRun = {
      label,
      a: ra.report,
      b: rb.report,
      sounds: r.stats.played - before.played,
      dropped: r.stats.dropped - before.dropped,
      seconds: r.stats.seconds - before.seconds,
      ids: { alice: [...alice.store.entries.keys()].sort(), bob: [...bob.store.entries.keys()].sort() },
      bobClaims: claimRows(bob).map((c) => ({ amount: c.amount, status: c.status })),
    };
    runs.push(run);
    log(`\n== ${label} ==`);
    log(`bytes played: Alice ${ra.report.bytesSent}, Bob ${rb.report.bytesSent}; ${run.sounds} sounds (${run.dropped} lost in the room and replayed), about ${Math.round(run.seconds)} s of sound`);
    for (const [who, l, rep] of [["Alice", alice, ra.report], ["Bob", bob, rb.report]] as const) {
      log(`${who}'s report: ${rep.added} new, wrote ${rep.checkpoints.length} checkpoint(s), ${rep.findings.length} finding(s)`);
      for (const f of rep.findings) log(`  ! ${describe(f, (k) => l.label(k))}`);
    }
    return run;
  };
  const show = (who: string, l: Ledger) => {
    log(`${who}: ${balanceLines(l).total}`);
    for (const c of claimRows(l)) log(`  ${c.who} ${c.amount} "${c.note}" -> ${c.status}`);
  };

  log("Alice and Bob each made a key on their own phone. No server, no internet.");
  alice.claim(5000, "10 units");
  log('Alice signs a claim: 5000, "10 units". It is pending.');
  await sync("Sync 1: Alice's phone sends, Bob's listens");
  show("Bob", bob);

  bob.ack(claimRows(bob)[0]!.id);
  log("\nBob acknowledges the claim.");
  await sync("Sync 2: Bob's ack and the checkpoints go back");
  show("Alice", alice);
  show("Bob", bob);
  log(`entries on each phone: ${alice.store.entries.size} (claim, ack, 2 checkpoints)`);

  // Tamper 1: Bob edits the claim amount in his own stored copy, keeping Alice's signature.
  const stored = chainOf(bob.store, alice.identity.id).find((e) => e.kind === CLAIM)!;
  const entries = new Map(bob.store.entries);
  entries.set(stored.id, { ...stored, body: claimBody({ amount: 50, note: "10 units", to: null }) });
  bob.store = { entries };
  log("\nBob edits the amount in his stored copy of Alice's claim (5000 -> 50).");
  await sync("Sync 3: the edit is caught");
  show("Bob", bob);

  // Tamper 2: Alice rewrites her own history with a different claim, signed with her real key.
  const rewritten = addClaim(Ledger.create(() => seed(1), "Alice", clock).store, alice.identity, { amount: 50, note: "10 units", to: null }, t);
  alice.store = rewritten.store;
  log("\nAlice throws away her log and signs a different claim (50) at the same position.");
  await sync("Sync 4: the rewrite is caught");
  log(`Bob now holds both versions as evidence (${chainOf(bob.store, alice.identity.id).filter((e) => e.seq === 0).length} entries at Alice's position 0).`);

  log(`\nsize of one signed claim on the wire: ${encodeEntries([stored]).length} bytes (about ${estimateSeconds(encodeEntries([stored]).length)} s of sound)`);
  await r.close();
  return { alice, bob, runs };
}
