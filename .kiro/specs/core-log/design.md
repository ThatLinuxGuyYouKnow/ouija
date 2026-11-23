# Design: core-log

## Data model
See `packages/core/src/index.ts` (`Entry`, `Store`, `Evidence`).
Store is an immutable map `id -> Entry`. Chains are derived by indexing `(author, seq)`.

## Canonical encoding
Deterministic CBOR-like encoding written by hand over a closed set of types (uint, bytes, string, sorted map). No floats. This is the only thing hashed or signed.

## API (pure functions)
- `createIdentity(seed: Uint8Array): Identity`
- `append(store, identity, {kind, body, deps?, hlc}): { store, entry }`
- `verifyEntry(entry): Evidence[]`
- `verifyStore(store): Evidence[]`
- `merge(a, b): { store, rejected: Evidence[] }`
- `heads(store): Map<author, id>`
- `order(store): Entry[]`
- `checkpoint(store, identity, theirHead, hlc)`

## Decisions
- Per-author chains + set-union merge make merge commutative by construction; no consensus needed.
- HLC is carried for ordering ties only; never used for trust.
- Equivocating entries are both kept, flagged by `verifyStore`.

## Testing strategy
fast-check arbitraries: `arbIdentity`, `arbChain`, `arbMultiAuthorStore`, `arbMutation`. Properties P1..P5 from requirements.
