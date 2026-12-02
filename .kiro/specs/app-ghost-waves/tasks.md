# Tasks: app-ghost-waves
Each task ships with `test/slice-NN-*.test.ts` that also re-tests slices 1..N-1 (see steering: slice-testing). A task is done only when `pnpm test` and `pnpm typecheck` pass and its box is ticked.

- [x] 1. Package skeleton and integer PRNG. Property: same seed gives the same sequence; no non-integer outputs.
- [x] 2. Input log: bitmask type, run-length encode/decode. Property: encode then decode is identity; tick totals preserved.
- [x] 3. Simulation `step` and `replay`: formation, shots, bombs, lives, scoring, state hash. Properties: replay is deterministic; states hold only integers; tick cap is enforced. Cross-check against a small naive reference in the test.
- [x] 4. Entry kinds and seed derivation: `match` and `run` bodies via core's canonical encoding, `seedFor(match, round, prevRunIds)`. Cross-check seeds with raw `@noble/hashes`. Property: changing a counted run changes later seeds.
- [x] 5. `deriveMatch`: counted run vs `retry`, replay verification (`illegal-run`), scores, winner, open round, core evidence passthrough. Integration with real core: build matches with real keys, tamper with bodies, fork a `(author, seq)`. Property: result is independent of merge order.
- [x] 6. Token exchange: export/import of a match store using the real sync and token transport. Size test under 2 KB for a full wave. Property: any byte flip in a token is rejected or flagged. Two simulated devices play a full 3-round match over tokens.
- [x] 7. Counter-signed final checkpoints and the result data (checkpoint status per player). Integration: a full match ends with both checkpoints and zero evidence.
- [x] 8. Canvas renderer and input capture, with a headless render of `replay` frames. Test with a fake canvas context for draw calls; no logic in the renderer.
- [x] 9. Ghost replay overlay: derive ghost positions per tick from a signed run. Test that ghost frames equal the sim's frames for the same inputs.
- [x] 10. UI screens (home, play, send, result) with evidence panel and the "CHEATER" screen. Playwright or headless-Chromium smoke test of a two-device match with a forged token.
- [ ] 11. README and honest-limits copy, build script, service worker for offline play.

## Later (separate spec)
Live QR cannon mode on top of `haunt-transport`: shots as QR frames, missed frames as missed shots.
