# Tasks: sync-protocol
Each task ships with `test/slice-NN-*.test.ts` that also re-tests slices 1..N-1 (see steering: slice-testing).

- [x] 1. Message types and summary/delta computation
- [x] 2. Token codec (deflate, base64url, checksum) + P1, P5
- [x] 3. Framer/reassembler + P2
- [ ] 4. `sync(a, b)` convergence harness + P3, P4
- [ ] 5. Error handling for bad version / corrupt input
