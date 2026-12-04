# Ouija

Tamper-evident, offline-first shared state. Two devices sync over zero-server channels (copy/paste tokens, animated QR, local network) and merge without conflicts.

**Status:** scaffold. Built for Kiroween 2026 (Skeleton Crew).

## Layout
| Path | Purpose |
|---|---|
| `packages/core` | Signed per-author hash-chained logs, merge, equivocation, checkpoints |
| `packages/sync` | Summary/delta protocol, token codec, framing |
| `packages/transports` | Token, QR, LAN adapters behind one `Transport` interface |
| `apps/ledger` | Signed claims between two people, synced phone-to-phone by sound (copy/paste token fallback) |
| `apps/haunt-transport` | Offline file send/receive over looping animated QR, built on the same transports |
| `.kiro/` | Specs, steering and hooks used to build this |

## What Ouija guarantees
1. Tamper-evidence for anyone holding a previously seen head.
2. Author attribution via Ed25519 signatures.
3. Equivocation (forked chains) is detected and kept as evidence.
4. Backdating resistance through counter-signed checkpoints.

It does **not** prove real-world time, and cannot stop an author rewriting their own log before anyone has seen it.

## Develop
```sh
pnpm install
pnpm test
pnpm typecheck
```

## License
MIT
