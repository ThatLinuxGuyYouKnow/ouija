# Tasks: core-log
Each task ships with `test/slice-NN-*.test.ts` that also re-tests slices 1..N-1 (see steering: slice-testing).

- [x] 1. Canonical encoding + hashing (encode, decode, id) with round-trip property test
- [x] 2. Identity + sign/verify wrappers over @noble/ed25519
- [x] 3. `append` and `verifyEntry` (R1, R2)
- [x] 4. Store indexing, `verifyStore`, broken-link detection (R2)
- [x] 5. `merge` + properties P1, P3 (R3)
- [x] 6. Mutation property P2 (any byte flip detected)
- [ ] 7. Equivocation detection + P5 (R4)
- [ ] 8. Causal `order` + P4 (R6)
- [ ] 9. Checkpoints + `contradicts-checkpoint` (R5)
- [ ] 10. Public API docs in packages/core/README.md
