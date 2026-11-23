# @ouija/core

Per-author, Ed25519-signed, hash-linked append-only logs with a conflict-free
merge, tamper detection, equivocation detection and counter-signed
checkpoints. Pure functions only: no I/O, no `Date.now`, no hidden state.
Every function either returns a new value or (for `append`/`checkpoint`) a
new store; inputs are never mutated.

## Guarantees (see `.kiro/steering/product.md` for the full list)
1. **Tamper-evidence** — editing a past entry is detectable by anyone holding
   a previously seen head.
2. **Attribution** — every entry is Ed25519-signed by its author.
3. **Equivocation detection** — two different entries at the same
   `(author, seq)` are surfaced as evidence.
4. **Backdating resistance via checkpoints** — after a sync, each side can
   counter-sign the other's head; if that history later changes underneath
   the checkpoint, that's detectable too.

Ouija does **not** claim real-world timestamps (the HLC is informational
only) or protection against an author rewriting their own log before anyone
else has seen it.

## Data model

```ts
interface Entry {
  author: Hex;              // Ed25519 public key, lowercase hex
  seq: number;               // 0-based position in the author's own chain
  prev: Hex | null;          // id of the author's previous entry, or null at seq 0
  deps: Record<Hex, Hex>;    // other authors' heads referenced at write time (author -> id)
  kind: string;              // application-defined type tag ("checkpoint" is reserved)
  body: Uint8Array;          // application payload, opaque to the core
  hlc: { wall: number; counter: number }; // informational clock, never trusted for security
  id: Hex;                   // sha256(canonical(entry without id and sig)), hex
  sig: Hex;                  // Ed25519 signature over the raw id bytes, hex
}

interface Store {
  readonly entries: ReadonlyMap<Hex, Entry>; // keyed by entry id
}
```

A `Store` is an immutable map. Each author's chain is a linked list inside
it, found via `prev`; there is no separate chain object. `merge` is a set
union of entries, so building up history is just repeated `append` +
`merge`, in any order, from any starting point.

## API

### Identity

```ts
createIdentity(seed: Uint8Array): Identity
```
Deterministic identity from a 32-byte seed. `Identity` is `{ id: Hex, sign(message): Hex }`.
The seed is the only source of randomness Ouija ever needs from the caller;
nothing in the core generates its own.

### Building a log

```ts
emptyStore(): Store
append(store, identity, { kind, body, hlc, deps? }): { store: Store; entry: Entry }
checkpoint(store, identity, theirHead: Hex, hlc): { store: Store; entry: Entry }
```
- `append` signs a new entry onto `identity`'s own chain in `store`, filling
  in `seq`/`prev` from that chain's current head. `deps`, if given, must
  reference heads already present in `store` and belonging to *other*
  authors.
- `checkpoint` is `append` specialized to `kind: "checkpoint"`: it attests
  that `identity` has seen `theirHead` (which must already be in `store`, and
  must belong to someone other than `identity`) as the current head of its
  author. There's no separate wire format for checkpoints: the attested
  `(author, head)` pair is carried in the entry's own `deps`, the same
  mechanism used for causal parents elsewhere.

### Verification

```ts
verifyEntry(entry, cache?: VerifyCache): Evidence[]
verifyStore(store, cache?: VerifyCache): Evidence[]
```
- `verifyEntry` checks only what one entry can prove about itself: `id`
  matches its content, the signature matches `author`, and `seq`/`prev` are
  locally consistent (`seq === 0` iff `prev === null`). Returns `[]` when
  clean; never throws.
- `verifyStore` additionally checks everything that depends on the rest of
  the store: broken `prev` links, equivocation (two valid entries sharing an
  `(author, seq)`), and `contradicts-checkpoint` (an author's current head no
  longer descends from a head that was previously counter-signed). Dedup'd
  and sorted, so the result never depends on map iteration order.
- Both accept an optional `VerifyCache` (see below) for reusing signature
  checks across calls; omit it for a plain, stateless check.

`Evidence` is one of:
```ts
{ type: "bad-id"; id: Hex }
{ type: "bad-signature"; id: Hex }
{ type: "broken-link"; id: Hex }
{ type: "equivocation"; author: Hex; seq: number; ids: [Hex, Hex] }
{ type: "contradicts-checkpoint"; author: Hex; checkpoint: Hex; head: Hex }
```

**Limits:** a store that's simply missing its newest entries looks clean on
its own; that kind of truncation is only caught by comparing against a head
someone saw earlier (which is what checkpoints are for), not by `verifyStore`
alone.

### Merge

```ts
merge(a: Store, b: Store, cache?: VerifyCache): { store: Store; rejected: Evidence[] }
```
Set union of `a` and `b`'s entries, keyed by id. Only entries that fail
`verifyEntry` are rejected (returned as `Evidence`, never silently dropped);
cross-entry problems (broken links, equivocation, checkpoint contradictions)
are deliberately left to `verifyStore`, because they depend on what else
ends up in the store and checking them in `merge` would make merge
order-dependent. `merge` is commutative, associative and idempotent, and
never mutates its inputs.

### Reading a store back out

```ts
storeOf(entries: Iterable<Entry>): Store
authors(store): Hex[]
chainOf(store, author): Entry[]        // sorted by (seq, id); lists every branch of a fork
headOf(store, author): Entry | undefined // latest by seq; forks resolve to the lowest id
order(store): Entry[]                   // deterministic total order, see below
```

```ts
order(store: Store): Entry[]
```
A deterministic total order over every entry, consistent with the causal
partial order given by `prev` and `deps`: an entry never appears before
anything it points to. Ties among entries with no remaining causal parent
break by `(hlc.wall, hlc.counter, id)`, so two replicas holding equal stores
always get the same order — it depends only on store content, never on
local wall-clock time or map iteration order. Dangling `prev`/`deps` (or, on
adversarial input, cycles) are treated as absent parents here; reporting
that as a problem is `verifyStore`'s job, `order` always returns every entry
exactly once regardless.

### Canonical encoding

```ts
encode(value: Value): Uint8Array
decode(buf: Uint8Array): Value
```
The deterministic byte format everything is hashed and signed over: a
hand-written, CBOR-like encoding over a closed set of types (`null`, uint,
string, bytes, array, sorted-key map). No floats, so signed data is never
subject to floating-point representation ambiguity. `signingBytes(entry)`
and `computeId(entry)` build on this to produce the bytes an entry's `id` is
hashed from.

### Crypto primitives

```ts
hashHex(data: Uint8Array): Hex
verifySignature(sig: Hex, message: Uint8Array, author: Hex): boolean
hexToBytes(hex: string): Uint8Array
bytesToHex(bytes: Uint8Array): string
```
Thin wrappers over `@noble/hashes` (SHA-256) and `@noble/ed25519`. `verifySignature`
never throws; malformed input is just invalid.

### VerifyCache

```ts
interface Memo<V> { get(key: string): V | undefined; set(key: string, value: V): void; readonly size: number }
boundedMemo<V>(max: number): Memo<V>
type VerifyCache = Memo<boolean>
```
`verifyEntry`, `verifyStore` and `merge` each accept an optional `VerifyCache`
to skip redundant Ed25519 verification when the same `(sig, author, message)`
is checked repeatedly, e.g. re-verifying entries already seen on a previous
sync. The core never creates or holds one of its own: pass the same instance
back in across calls if you want the speedup, or omit it for verification
that depends on nothing but the input given. A hit is always correct, never
a guess, because the cache key is exactly the inputs that determine the
answer.

## What this package does not do
No transport, no scheduling, no persistence, and no opinions about `kind`
or `body` beyond the reserved `"checkpoint"` kind. Those belong to
`sync-protocol`, `transports`, and the apps built on top.
