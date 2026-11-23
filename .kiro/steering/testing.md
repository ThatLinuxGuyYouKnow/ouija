---
inclusion: fileMatch
fileMatchPattern: "**/*.test.ts"
---
# Testing rules
- Use fast-check arbitraries for: valid chains, multi-author logs, arbitrary tamper mutations, frame shuffles/duplications.
- Name property tests after the invariant: `merge is commutative`, `any byte flip is detected`.
- When a property fails, keep the shrunk counterexample as a regression example test.
- Property tests run with numRuns >= 200 in CI.
