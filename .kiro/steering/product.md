---
inclusion: always
---
# Ouija: product
Ouija is a small TypeScript framework for tamper-evident, offline-first shared state.
Two devices exchange state over zero-server channels (copy/paste tokens first, then animated QR, then LAN) and merge without conflicts.

## Guarantees we claim (and only these)
1. Tamper-evidence: editing a past entry is detectable by anyone holding a previously seen head.
2. Attribution: every entry is Ed25519-signed by its author.
3. Equivocation detection: two different entries at the same (author, seq) are surfaced as evidence.
4. Backdating resistance via counter-signed checkpoints: after a sync, each side signs the other's head.

## Things we must NOT claim
- Real-world timestamps. HLC time is informational.
- Protection against an author rewriting their own log before anyone has seen it.

## Layers (dependencies point down only)
apps -> transports -> sync -> core. Core has no I/O. Sync deals in bytes and frames, never in transports.

## Hackathon constraints (Kiroween 2026, Skeleton Crew)
- Template layout: `template/` (starter app) plus two distinct example apps in `examples/ledger` and `examples/haunt-transport`. `packages/` (core, sync, transports) stays.
- `.kiro/` must stay committed. LICENSE must stay at the root.
