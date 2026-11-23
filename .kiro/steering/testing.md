---
inclusion: fileMatch
fileMatchPattern: "**/*.test.ts"
---
# Testing rules
- Use fast-check arbitraries for: valid chains, multi-author logs, arbitrary tamper mutations, frame shuffles/duplications.
- Name property tests after the invariant: `merge is commutative`, `any byte flip is detected`.
- When a property fails, keep the shrunk counterexample as a regression example test.
- Size property tests with `runs(200)` from `test/config.ts`: 200 in CI (`CI=1` or `OUIJA_FULL=1`), a quarter locally. Never hardcode `numRuns`.
- Store-heavy generators live in `test/helpers.ts` and use small value domains so memoized signing hits. Wide values (long strings, huge clocks) are covered in the slices that own encoding and entries.
- Test identities in helpers memoize signing; oracles memoize raw noble verification. Both stay independent of the code under test.
- When a property calls `verifyEntry`/`verifyStore`/`merge` on generated stores, pass `verifyCache()` from `test/helpers.ts` to avoid redundant Ed25519 work. Create it inside the property body, not at module scope, so no case's result can depend on what an earlier generated case cached.
