# Requirements: sync-protocol

## Introduction
Transport-agnostic protocol to exchange missing entries between two stores, plus a codec and framing layer shared by all transports.

## Requirements
### R1 Messages
1. THE protocol SHALL define `summary` (per-author head + seq), `delta` (entries the peer lacks) and `full` (all entries, one-shot fallback).
2. WHEN a peer receives `summary` THEN the system SHALL compute the minimal `delta` for it.
3. Messages SHALL carry a protocol version; unknown versions SHALL be rejected with a clear error.

### R2 Codec
1. `encodeToken(msg)` SHALL produce deflate-compressed, base64url text with a version prefix and checksum.
2. `decodeToken(text)` SHALL reject corrupted or truncated tokens without throwing unhandled errors.
3. decode(encode(m)) SHALL equal m.

### R3 Framing
1. THE framer SHALL split any byte blob into numbered frames (`msgId`, `index`, `total`, `payload`) of a configurable max size.
2. THE reassembler SHALL accept frames in any order, tolerate duplicates, and emit the blob once complete.
3. Frames from different `msgId`s SHALL NOT mix.

### R4 Convergence
1. AFTER both peers apply each other's delta THEN both stores SHALL be equal.
2. A second sync with no new entries SHALL produce empty deltas.
3. Rejected entries SHALL not abort the sync; they are reported.

## Correctness properties (PBT)
- P1 codec round-trip. P2 reassemble(shuffle(dup(frames))) == blob. P3 two-peer sync converges for arbitrary stores. P4 re-sync is a no-op. P5 corrupted token never yields a valid message.
