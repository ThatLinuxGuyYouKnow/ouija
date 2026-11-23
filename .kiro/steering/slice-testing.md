---
inclusion: always
---
# Incremental slice testing
Every task in a spec is a slice. Each slice ships with tests, and those tests must also exercise the slices before it.

## Rules
1. Each slice gets `test/slice-NN-<name>.test.ts` (NN = task number within its package spec). Slow slices may put the integration section in `test/slice-NN-<name>-on-top.test.ts` so Vitest can run both files in parallel.
2. Slice N's file has two sections:
   - `describe("slice N: <name>")`: tests for the new behavior alone.
   - `describe("slice N on top of 1..N-1")`: integration tests that run the new code together with earlier slices (e.g. encode -> decode, then hash, sign, append, verify).
3. Integration tests must cross-check against independent primitives where possible (raw `@noble/*` calls, hand-built bytes), not only against the package's own helpers.
4. Earlier slice files are never deleted or weakened. If a later slice breaks one, fix the code, or change the earlier test only with a note in the commit message.
5. A task is done only when `pnpm test` passes with all slice files, `pnpm typecheck` is clean, and its checkbox in tasks.md is ticked.
6. Property tests state the invariant in the test name. Keep shrunk counterexamples as example tests.
7. Cross-package slices (sync on core, apps on sync) add an integration file in the upper package that uses the real lower package, never a mock.
