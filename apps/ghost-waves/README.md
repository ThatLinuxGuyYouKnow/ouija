# Ghost Waves

An asynchronous space-invaders duel for two players. Both of you play the same seeded waves, each on your own device and in your own time, and swap short text tokens by copy and paste. No server, no network, no account. While you play, you see the opponent's previous run as a translucent ghost.

It is a third demo of the Ouija skeleton (the other two are `apps/ledger` and `apps/incident`). The match is a signed log, so a player cannot edit a score or take back a run without leaving evidence.

## Play

```sh
pnpm install
pnpm --filter @ouija/ghost-waves build      # writes build/ghost-waves.<hash>.js
```

Open `apps/ghost-waves/index.html` in a browser, or serve the folder (`npx serve apps/ghost-waves`) to get offline install as a web app.

1. Player A taps **Create match** and sends the invite token to B (chat, email, anything that carries text).
2. B pastes it under **Paste a token** and plays round 1. B sends a token back.
3. A imports it and plays round 1, now with B's ghost on screen. Round 2 opens only when both round-1 runs are in, and so on.
4. When the last round is done, each player taps **Seal match**. That signs a checkpoint over the other's latest entries.

Controls: arrow keys or A/D to move, Space to fire, or the on-screen buttons. **Finish run** ends a run early.

## How it works

- The game is integer-only and tick-based (`src/sim`). A run is a seed plus a run-length-encoded input log, a few hundred bytes. Everyone who has the log gets the same score and final state hash.
- The match is a log of signed core entries: one `match` entry from the host and one `run` entry per player per round (`src/match`).
- Round 1's seed comes from the match id. Each later seed also hashes both players' counted runs from the round before, so nobody can learn or grind a seed before both previous runs exist.
- On import, every run is replayed. A run whose claimed score or state hash does not match the replay is flagged `illegal-run` and scores 0. A second run for the same round is flagged `retry` and does not count.
- A token carries your own whole chain, not only the newest run. Importing is core's `merge`, so tokens can arrive in any order, twice, or late.

## What it guarantees

Only these, and only for entries someone else has already seen:

1. **Tamper-evidence.** Editing an earlier entry after it was shared is detectable by anyone holding a previously seen head.
2. **Attribution.** Every entry is Ed25519-signed by its author.
3. **Equivocation detection.** Two different entries at the same `(author, seq)` show as a CHEATER screen with both entries.
4. **Backdating resistance.** After the last round each side signs the other's head. A later rewrite then shows as a contradiction with that checkpoint.

## What it does not do

- **No real-world time.** Time in the game is ticks. Entry timestamps are informational and never used for scoring.
- **Private practice is invisible.** You can practise offline as often as you like and send only your best run. Ghost Waves catches edits after you share and take-backs, not private retries. Rewriting your own log before anyone has seen it is out of scope.
- **Guest slot.** The guest is the lowest-keyed other author with a run in the match. A third person who holds the invite and a lower key could take that slot. Names in the match entry would fix this and have not been added.
- **Not tuned by play.** The difficulty constants at the top of `src/sim/sim.ts` were set with a scripted bot, not by people playing. Expect to adjust them.
- **Not tried on a real phone.** The browser tests run in headless Chromium.

## Layout

| Path | Purpose |
|---|---|
| `src/sim` | PRNG, input log encoding, the game |
| `src/match` | Entry bodies, seeds, `deriveMatch`, seals |
| `src/exchange.ts` | Token import and export over `@ouija/sync` and `@ouija/transports` |
| `src/ui` | Canvas renderer, input capture, ghost replay |
| `src/app` | Screen models and the browser shell |
| `build.mjs`, `sw.js`, `manifest.webmanifest` | Offline bundle and service worker |

Tests are in `test/`, one `slice-NN-*.test.ts` per task in `.kiro/specs/app-ghost-waves/tasks.md`. The browser tests need the global `playwright` package and a Chromium, and skip themselves without them.
