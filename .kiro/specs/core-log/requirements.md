# Requirements: core-log

## Introduction
A per-author, Ed25519-signed, hash-linked append-only log with a conflict-free merge, tamper detection, equivocation detection and counter-signed checkpoints.

## Requirements

### R1 Entry creation
**User story:** As an app developer, I want to append signed entries to my chain so that others can verify I wrote them.
1. WHEN an author appends an entry THEN the system SHALL set `seq` to previous seq + 1 (0 for the first) and `prev` to the previous entry id.
2. THE system SHALL compute `id` as SHA-256 of the canonical encoding of all fields except `sig`, and sign `id` with the author's key.
3. WHEN `deps` is provided THEN the system SHALL include only heads that exist in the local store.

### R2 Verification
1. WHEN any field of a stored entry is changed THEN verification SHALL fail with `bad-id`, `bad-signature` or `broken-link` evidence.
2. WHEN an author's chain has a gap or a wrong `prev` THEN verification SHALL report `broken-link`.
3. Verification SHALL be deterministic and independent of insertion order.

### R3 Merge
1. THE merge of two stores SHALL be their set union keyed by entry id.
2. merge(A,B) SHALL equal merge(B,A) (commutative), merge(merge(A,B),C) SHALL equal merge(A,merge(B,C)) (associative), merge(A,A) SHALL equal A (idempotent).
3. Merge SHALL reject (not silently drop) entries that fail verification, and return them as evidence.

### R4 Equivocation
1. WHEN two valid entries share (author, seq) but have different ids THEN the system SHALL report `equivocation` evidence containing both ids.
2. Both entries SHALL be retained in the store so the evidence stays provable.

### R5 Checkpoints
1. WHEN two parties sync THEN each MAY append a `checkpoint` entry whose body contains the other party's head id.
2. WHEN a checkpoint exists for head H of author X THEN any chain from X that does not include H SHALL be reported as `contradicts-checkpoint`.

### R6 Ordering
1. THE system SHALL provide a deterministic total order of all entries consistent with causal order (`prev` and `deps`), breaking ties by (hlc, id).
2. Ordering SHALL NOT depend on local wall-clock time.

## Correctness properties (PBT)
- P1 merge commutative / associative / idempotent.
- P2 any single-byte mutation of any entry is detected.
- P3 verify(merge(A,B)) has no evidence if verify(A) and verify(B) have none and no equivocation exists.
- P4 total order is a linear extension of the causal partial order, and identical across replicas with equal stores.
- P5 forked chains always produce equivocation evidence.
