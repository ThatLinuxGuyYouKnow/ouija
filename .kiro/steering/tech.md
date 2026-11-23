---
inclusion: always
---
# Tech conventions
- TypeScript strict, ESM, pnpm workspaces. Node 22.
- Crypto: only `@noble/ed25519` and `@noble/hashes`. Never hand-roll primitives.
- Hash: SHA-256 over canonical encoding. Canonical encoding must be deterministic (sorted keys, no floats in signed data).
- Tests: vitest + fast-check. Every core invariant gets a property test, not only examples.
- Core functions are pure: no Date.now, no randomness, no I/O. Inject clock and key material.
- The core holds no mutable state of its own: no module-level caches, no import-time side effects whose result could vary by call order. `verifyEntry`, `verifyStore` and `merge` accept an optional, caller-owned `VerifyCache` for repeated signature checks; they never create or keep one themselves. The one unavoidable exception is `ed.etc.sha512Sync`, which `@noble/ed25519`'s sync API requires to be set process-wide before first use; it is installed lazily on first use and only if unset, never overwritten, so it stays idempotent and order-independent. Bounded memoization anywhere (core or tests) is allowed only when the result depends solely on the cache key (e.g. signature checks keyed by sig+author+message). Never key a cache on object identity.
- Merge must be commutative, associative, idempotent. Never mutate inputs.
- Keep the core small. Prefer deleting code to adding options.
- Run `pnpm test` and `pnpm typecheck` before declaring a task done.
