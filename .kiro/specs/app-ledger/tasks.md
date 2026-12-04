# Tasks: app-ledger
Each task ships with `test/slice-NN-*.test.ts` that also re-tests slices 1..N-1 (see steering: slice-testing).
QR sync is dropped from this spec; sound is the main sync path, copy/paste token is the fallback.

- [x] 1. Entry kinds (claim, ack, dispute, checkpoint) and derived state (pending/agreed/disputed, agreed-only balance) with property tests
- [x] 2. PWA shell: local identity with a name, storage, offline cache (esbuild bundle + service worker)
- [x] 3. Claim/ack/dispute UI (nothing is ever deleted)
- [x] 4. Sound sync screen: compact wire, reliable sound link (progress, replay of dropped sounds), copy/paste fallback
- [x] 5. Verification report after sync (tamper, equivocation evidence) and counter-signed checkpoints
- [x] 6. Demo script and end-to-end test through the real modem in the simulated room, README with guarantees
