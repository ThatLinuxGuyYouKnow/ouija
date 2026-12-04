# Requirements: app-ghost-waves (Asynchronous Space-Invaders Duel)

Two players play the same seeded invader waves on their own devices, at different times, and swap short copy/paste tokens. Each player sees the opponent's previous run as a ghost. The match is a signed log; nobody can edit a score or take back a run without evidence.

## Scope
- This is a third demo app (`apps/ghost-waves`). It does not replace `examples/ledger` or `apps/incident`.
- First version: token transport only. The live QR cannon mode is a later spec.

## Requirements
1. **Deterministic simulation.** Given a seed and an input log, the game SHALL produce the same score and final state hash on every device. The simulation SHALL use integers only and no wall-clock time. Time is measured in ticks.
2. **Match creation.** A player SHALL create a match, which gives a match id and an invite token. A second player SHALL join by importing the invite and playing their first run.
3. **Seeds that cannot be ground.** Round 0 SHALL derive its seed from the match id. Round r > 0 SHALL derive its seed from the match id, r, and the ids of both players' runs in round r-1. A player therefore cannot learn a future seed before both previous runs exist.
4. **Run submission.** After playing a round, a player SHALL append one signed `run` entry holding the round number, the compact input log, the claimed score and the claimed final state hash.
5. **Run verification.** On import, the app SHALL replay each run's inputs against the round's seed. A run whose replayed score or state hash differs from its claim, or whose seed inputs are wrong, SHALL be shown as `illegal-run` and SHALL NOT count toward the score.
6. **Ghosts.** While playing round r, the app SHALL render the opponent's run for round r (if already imported) or round r-1 (otherwise) as a translucent ghost ship with its shots, replayed from the signed input log.
7. **Lockstep rounds.** Round r SHALL open only when both players' runs for round r-1 are present.
8. **Retries are visible.** Only a player's first run (lowest `seq`) for a round counts. Further runs for the same round SHALL be shown as `retry` and not counted.
9. **Cheating evidence.** Core evidence SHALL be shown prominently: equivocation (two different entries at one `(author, seq)`) as a "CHEATER" screen with both entries, plus bad signature, broken link and tampered history.
10. **Final result.** After the last round, each player SHALL be able to append a counter-signed checkpoint over the other's head. The result screen SHALL show whether both checkpoints exist.
11. **Token size.** One run token SHALL stay under 2 KB for a full-length wave at typical play, using run-length-encoded inputs.
12. **Honest claims.** The UI and README SHALL NOT claim real-world timestamps, and SHALL state that a player can practise offline and send only their best run. Rewriting one's own log before anyone has seen it is out of scope.

## Out of scope
Live QR mode, LAN transport, more than two players, matchmaking, sound, and any server.
