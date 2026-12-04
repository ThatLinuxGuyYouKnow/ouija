# Ouija: a template for tamper-evident, offline-first apps

Ouija is a small TypeScript framework for shared state that two devices exchange with no server (copy/paste tokens, animated QR, sound) and merge without conflicts. This repository is a **template**: copy `template/`, replace the app logic, and keep the packages underneath. Built for Kiroween 2026 (Skeleton Crew).

## What's included

1. **`template/`**: a small starter app (signed shared notes, synced by copy/paste token). This is the folder you copy.
2. **`examples/`**: two complete apps built from the same base.
   - `ledger`: signed claims between two people, synced phone to phone by sound, with a token fallback.
   - `haunt-transport`: send and receive a file over a looping animated QR.
3. **`packages/`**: the framework itself. It is not an app, and it stays in the repo because every app depends on it (see below).

## Project structure

```
root/
├── README.md              # This file
├── LICENSE
├── template/              # Starter app: copy this to begin
│   ├── index.html         # Page structure and visible text
│   ├── styles.css         # Colours (CSS variables at the top)
│   ├── manifest.webmanifest, sw.js, icons/   # PWA shell, works offline
│   ├── build.mjs          # One-file offline bundler (shared script)
│   ├── src/notes.ts       # App logic: the file to replace
│   ├── src/app/main.ts    # Browser wiring (DOM, localStorage)
│   └── test/              # Vitest + fast-check
├── examples/
│   ├── ledger/            # Sound sync, claims, checkpoints, tamper report
│   └── haunt-transport/   # File transfer over animated QR
├── packages/
│   ├── core/              # Signed, hash-chained per-author logs; merge; checkpoints
│   ├── sync/              # Summary/delta protocol, token codec, framing
│   └── transports/        # Token, QR, sound, LAN behind one Transport interface
└── .kiro/                 # Specs, steering and hooks used to build this
```

Dependencies point down only: `template` and `examples` use `transports`, which uses `sync`, which uses `core`. Core has no I/O and no clock or randomness of its own.

## The `packages/` core

The core is deliberately kept next to the template. It is the reason an app built here can make claims about its data, and it is the part you should not rewrite:

- **`@ouija/core`**: pure functions over a `Store` of signed entries. `append`, `merge` (commutative, associative, idempotent, never mutates inputs), `verifyStore`, checkpoints. Crypto is only `@noble/ed25519` and `@noble/hashes`. Entry bodies are opaque bytes: your app defines its own entry `kind`s.
- **`@ouija/sync`**: what to send (`delta` of missing entries), the compact token format, and framing. Deals in bytes, never in transports.
- **`@ouija/transports`**: ways to move those bytes: copy/paste tokens, animated QR, sound, LAN, plus shared browser helpers (`byId`, `registerServiceWorker`, `openAudio`) and the shared bundler `scripts/build-app.mjs`.

An app is: your entry kinds and the state you derive from them, plus a UI. Everything else comes from the packages.

### What the core guarantees

1. **Tamper-evidence:** editing a past entry is detectable by anyone holding a previously seen head.
2. **Attribution:** every entry is Ed25519-signed by its author.
3. **Equivocation detection:** two different entries at the same (author, seq) are surfaced as evidence.
4. **Backdating resistance:** after a sync, each side signs the other's head (counter-signed checkpoints).

It does **not** prove real-world time (the HLC clock is informational), and it cannot stop an author rewriting their own log before anyone has seen it.

## Quick start

```sh
pnpm install
pnpm test          # every package, the template and both examples
pnpm typecheck
node template/build.mjs
cd template && python3 -m http.server 8080    # open http://localhost:8080
```

Node 22 and pnpm are required. To try an example, run its `build.mjs` and serve its folder the same way. See each example's README for its own steps.

## Create your own app

1. **Copy the template.** `cp -r template examples/my-app` (or anywhere inside the workspace; `pnpm-workspace.yaml` already includes `examples/*`).
2. **Rename it.** In `package.json` set `name` (for example `@ouija/my-app`). In `build.mjs` set `bundleName`, `tag` and `label`, and change the import to `../../packages/transports/scripts/build-app.mjs` because the folder is now one level deeper. In `package.json`, change the `test` script to `vitest run --root ../.. examples/my-app/test`, and add `examples/my-app/src` to `tsconfig.json` if it is not under `examples/*`. If you change `tag`, change the `TP_RELEASE` and `TP-BUNDLE` markers in `sw.js` to match; if you change `bundleName`, change the script name in `index.html` and `sw.js` too (`template.00000000.js`, rewritten on each build).
3. **Define your data.** In `src/notes.ts` choose your entry `kind`s and body format, and write functions that `append` entries and derive state from the `Store`. Keep them pure: inject the clock and key material.
4. **Wire the UI.** Edit `index.html`, `styles.css` and `src/app/main.ts`.
5. **Choose a transport.** The template uses copy/paste tokens (`offer` and `receive` in `src/notes.ts`). For QR or sound, follow `examples/haunt-transport` or `examples/ledger`.
6. **Test it.** Add `test/slice-NN-<name>.test.ts` files. Each has a section for the new behaviour and a section "on top of" earlier slices, and states property-test invariants in the test name (see `.kiro/steering/slice-testing.md`).
7. **Build and ship.** `node build.mjs` writes one hashed bundle, points `index.html` at it and stamps `sw.js`, so the app works offline.

## Customization guide

| To change | Edit |
|---|---|
| Page title, headings, labels | `index.html` |
| Colours, spacing | `:root` variables in `styles.css` |
| App name and icon on the home screen | `manifest.webmanifest`, `icons/icon-192.png`, `icons/icon-512.png` |
| What gets stored and signed | `kind` constants and body encoding in `src/notes.ts` |
| Derived state (lists, balances, statuses) | functions over `Store` in `src/notes.ts` |
| Storage keys (use unique ones per app) | `KEY` and `LOG` in `src/app/main.ts` |
| Sync channel | `offer` and `receive` in `src/notes.ts`, or the transports in `packages/transports` |
| Offline cache name | `CACHE` in `sw.js` |

Rules to keep when customizing: do not use the entry kind `checkpoint` (reserved by the core); keep floats out of signed data; never read `Date.now` or randomness inside logic you want to test, and pass them in.

## Examples

### `examples/ledger`
Signed claims ("I delivered 10 units, 5000") between two people. The other person acknowledges or disputes; nothing is deleted. Phones sync by sound, with a copy/paste token fallback, and each sync ends with a verification report and counter-signed checkpoints. Demo: `node examples/ledger/scripts/demo.mjs`.

### `examples/haunt-transport`
Offline file send and receive over a looping animated QR, built on the same transports package without changing it.

## Repository notes

- `.kiro/` holds the specs, steering and hooks the project was built with. It stays committed. The specs `app-incident` and `app-ghost-waves` describe apps that were dropped from the submission and are no longer maintained, and other specs may still mention the old `apps/` paths, so expect drift.
- Tests: Vitest and fast-check; every core invariant has a property test. `pnpm test` and `pnpm typecheck` must pass before a change is done.

## License
MIT
