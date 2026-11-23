---
inclusion: always
---
# Tech conventions
- TypeScript strict, ESM, pnpm workspaces. Node 22.
- Crypto: only `@noble/ed25519` and `@noble/hashes`. Never hand-roll primitives.
- Hash: SHA-256 over canonical encoding. Canonical encoding must be deterministic (sorted keys, no floats in signed data).
- Tests: vitest + fast-check. Every core invariant gets a property test, not only examples.
- Core functions are pure: no Date.now, no randomness, no I/O. Inject clock and key material.
- Bounded memoization is allowed only when the result depends solely on the cache key (e.g. signature checks keyed by sig+author+message). Never key a cache on object identity.
- Merge must be commutative, associative, idempotent. Never mutate inputs.
- Keep the core small. Prefer deleting code to adding options.
- Run `pnpm test` and `pnpm typecheck` before declaring a task done.
