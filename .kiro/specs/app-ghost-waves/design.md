# Design: app-ghost-waves

## Layout
`apps/ghost-waves` (package `@ouija/ghost-waves`), depends on `@ouija/core`, `@ouija/sync`, `@ouija/transports` (token transport only). Dependencies point down only. The simulation lives in the app and imports nothing from core.

```
src/sim/      pure game: prng, step, state hash, replay
src/match/    entry kinds, seed derivation, match view (derived from a Store)
src/ui/       canvas renderer, input capture, token import/export, ghost replay
test/
```

## Simulation (`src/sim`)
- Fixed grid 160x120 integer units, 30 ticks per second, wave length capped at 1800 ticks (60 s).
- PRNG: `mulberry32`-style using `Math.imul` and `>>> 0` only. No floats, no `Math.random`.
- Seed: 32-bit integer taken from the first 4 bytes of the SHA-256 seed derivation (see Seeds).
- Input per tick: bitmask `LEFT=1 RIGHT=2 FIRE=4`. Stored as run-length pairs `[ticks, mask]`, so an idle or held key costs one pair.
- Invader formation (8x4, cells 16x12, invaders 8x6) moves 2 units every `2 + floor(alive / 4)` ticks across the full grid width (so killing edge columns does not widen its range), drops 4 at each wall, and drops bombs chosen by the PRNG. Player has 3 lives. Wave ends on all invaders dead, lives gone, invaders reaching the bottom, or tick cap.
- `step(state, mask) -> state` is pure. `replay(seed, inputs) -> { score, ticks, stateHash }` where `stateHash = sha256(canonical(final state))`, using core's canonical encoding (sorted keys, ints only).
- Phases are ints: 0 playing, 1 cleared, 2 dead, 3 invaded, 4 timeout. State holds only uints (so it encodes canonically); the shot is `[]` or `[x, y]`.
- Score is an integer: 10 per invader. Clearing the wave adds `floor(remainingTicks / 10)` plus 50 per remaining life. Lives only score on a clear, so idling does not pay.

## Entry kinds (app-defined, `checkpoint` is reserved by core)
- `match`: body `{ game: "ghost-waves/1", rounds: 3 }`. Authored by the host. Its entry id is the match id.
- `run`: body `{ match: <match id>, round: int, inputs: [[ticks, mask], ...], score: int, stateHash: hex }`. The first `run` from a second author is their join.
- `checkpoint`: from core, over the opponent's head, at match end.

`deps` on a `run` includes the opponent's head at write time, so ordering and causality come from core's `order`.

## Seeds
- `seed_0 = sha256(canonical({ match, round: 0 }))`.
- `seed_r = sha256(canonical({ match, round: r, prev: [idA, idB] }))` where `idA, idB` are the counted run ids for round r-1, sorted by author key.
- Only the counted run (lowest `seq` per author per round) feeds the seed, so a retry cannot change later seeds.

## Match view (`src/match`)
`deriveMatch(store, verifyCache?) -> MatchView`: pure function from a Store. For each round and player it picks the counted run and marks the rest `retry`. It replays each counted run and marks mismatches `illegal-run`. It returns per-round scores, totals, the winner, current open round, app flags (`illegal-run`, `retry`) and core evidence from `verifyStore`. Nothing is cached in module state.

## UI and flow
Vanilla TS and canvas, no framework. Screens:
1. Home: new match / paste token.
2. Play: canvas, ghost overlay, round indicator. Input from keyboard and on-screen touch buttons.
3. Send: after a run, shows the token to copy, plus a paste box for the reply.
4. Result: round table, winner, checkpoint status, evidence panel. Equivocation renders as the "CHEATER" screen with both conflicting entries.

Identity is generated on first load and stored in `localStorage`. The clock injected into core is the UI's `Date.now`-derived HLC, informational only. Gameplay never reads it.

## Honest limits (shown in UI footer and README)
- Time is ticks, not real time. Entry HLC is informational.
- A player can practise locally and send only their best run. We detect edits after sharing and take-backs, not private retries.

## Testing approach
Per the slice-testing rule, each slice has `test/slice-NN-<name>.test.ts` with a "slice N" section and a "slice N on top of 1..N-1" section. Independent oracles: raw `@noble/hashes` for seed and hash checks, hand-built RLE bytes, and a second, naive reference implementation of `step` written in the test for a small ruleset. The app tests use the real core and sync packages, never mocks.

Key properties (named by invariant):
- `replay is deterministic for any seed and input log`
- `RLE encode then decode returns the same inputs`
- `no floats appear in any simulated state`
- `any single changed input changes or preserves the score exactly as replay says` (claim in a run matches replay, else illegal-run)
- `changing a counted run changes every later seed`
- `deriveMatch is the same for any merge order of the same entries`
- `any byte flip in an imported run token is rejected or flagged`

## Exchange (slice 6)
A token carries the sender's own chain, minus entries already sent (`exportToken(store, me, alreadySent?)`), as a sync `full` or `delta` message. The whole chain is sent, not one match, so prev links stay unbroken at the receiver. Import is core `merge`: forged entries are refused and reported. Chunked export/import wraps the transports token chunker. `MatchView.seeds` gives each round's seed once it is open.

## Seals (slice 7)
Once every round has a counted run from both players, each player may call `sealMatch`, which appends a core `checkpoint` over the opponent's current head. `MatchView.seals[i]` is that player's first checkpoint made after their own final run whose attested head chain includes the opponent's final counted run. `sealed` is true when both exist. A rewrite of an earlier run after sealing shows up as core's `contradicts-checkpoint` evidence. A seal proves who had seen what, not when.
