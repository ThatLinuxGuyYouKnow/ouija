# Ouija Ledger

Signed claims between two people ("I delivered 10 units, 5000"), kept on each phone and synced
phone to phone by **sound**. No server, no internet, no pairing. The other person acknowledges or
disputes a claim; nothing is ever deleted.

## Use it

1. `node build.mjs`, then serve this folder (`python3 -m http.server 8080`) and open it on both phones.
   The microphone needs `localhost` or `https`. Open it once online to install the PWA; after that it works offline.
2. Type a name. A key is made on the phone and stays there. The name is only a label.
3. **Ledger** tab: add a claim. It is `pending`. The other person taps **Acknowledge** (`agreed`) or **Dispute** (`disputed`). The balance counts agreed claims only.
4. **Sync** tab: phones close, volume up. One taps **Listen**, then the other taps **Send**. It shows progress, replays any sound the other phone missed, and ends with a verification report.
5. No sound (noisy room, no microphone, long log)? **Copy and paste instead** swaps a token. It carries the whole log, compressed, so it is the better choice for large logs.

Demo script (claim, sync, ack, sync, two tamper attempts, through the real modem with 20% of sounds lost):

```
node scripts/demo.mjs [lossPercent] [seed]
```

## What is guaranteed, and what is not

Guaranteed (Ouija's four claims, and only these):

1. **Tamper-evidence.** Editing a past entry is detectable by anyone who holds an earlier head. An edited entry no longer matches its id or signature, so it is refused and shown in the report.
2. **Attribution.** Every entry is Ed25519-signed by its author's key.
3. **Equivocation detection.** Two different signed entries at the same (author, position) are shown as evidence naming the author, and both are kept.
4. **Backdating resistance via counter-signed checkpoints.** After a sync each side signs the other's newest real entry. If that author's log later stops containing it, the report says history was rewritten.

Not guaranteed:

- **Real-world time.** The clock in each entry is informational. Nothing here proves when anything happened.
- **An author rewriting their own log before anyone has seen it.** A clean report means "nothing altered or conflicting that I can see", not "this history is true".
- **Who a name belongs to.** Names travel in the sync and are not authenticated; the key is the identity. A claim can be addressed to a key, but the screen does not ask you to verify one.
- **Secrecy.** Sound can be heard by anyone in the room, and the key sits unencrypted in the phone's local storage.
- **Freshness of a balance.** It covers the entries you hold. Someone with newer entries you have not synced is not visible.

## Sound sync: bytes and time

The modem is about 100 bit/s (16 tones, 4 bits per 40 ms symbol), so every byte costs about 80 ms. The design sends as little as it can:

| Step | Message | Size |
|---|---|---|
| 1 | initiator: hello (key, name, heads cut to 8 bytes) | about 40 to 80 bytes |
| 2 | responder: hello + the entries the initiator lacks | |
| 3 | initiator: only the entries the responder lacks | |
| 4, 5 | each side's checkpoint of the other's newest real entry | one entry each, or an empty message |

Entries are sent in a compact form: ids are not sent (the receiver recomputes them, which is also what exposes an edit), authors are listed once per message. Measured sizes: a claim is 128 bytes (about 13 s of sound), an ack 146 bytes (about 14 s). A checkpoint is about the same as an ack.

Measured in the simulated room (`node scripts/demo.mjs 0 1`, no sounds lost), for the typical session of one claim, one ack and two checkpoints:

| | bytes played | sounds | sound time |
|---|---|---|---|
| sync 1 (claim goes over, Bob counter-signs it) | 404 | 12 | 49 s |
| sync 2 (ack goes back, Alice counter-signs it) | 542 | 14 | 63 s |
| total | 946 | 26 | about 112 s |

With 20% of sounds lost (`node scripts/demo.mjs 20 4`) the same session took about 118 s. So **plan on about two minutes of sound, not one**, for that session; do not promise less in a video until it is timed on real phones. The time includes about 0.15 s after each sound, the acknowledgment sounds, and the replays. A sync with nothing new still costs about 150 bytes (about 15 to 25 s) because heads are swapped first.

Where more time could be saved if it matters: fewer messages (fold the first checkpoint into step 3), leave out the keys both sides already know, or shorten the 8-byte head prefixes. None of that is done.

## How it is built

| Layer | Where | What it does |
|---|---|---|
| `@ouija/core` | `packages/core` | Entries, signatures, `merge`, `verifyStore`, checkpoints. No I/O. |
| `@ouija/sync` | `packages/sync` | `summarize`/`delta`, frames, tokens. Deals in bytes. |
| `@ouija/transports` | `packages/transports` | `AcousticTransport`: a `Transport` over speaker and microphone (`acousticPair` for tests). |
| app | `src/kinds.ts`, `src/derive.ts` | claim / ack / dispute bodies; derived status and balance (pure). |
| app | `src/wire.ts` | compact entry and head encoding. |
| app | `src/link.ts` | `SoundLink`: reliable blob transfer over any lossy `Transport` (acks as bitmaps, selective replay, polls). |
| app | `src/sync.ts`, `src/report.ts`, `src/token.ts` | the five-message sync, the verification report, checkpoints, copy/paste. |
| app | `src/ledger.ts`, `src/ui.ts`, `src/app/*` | identity, storage, view model, the screens, WebAudio device. |

How a claim becomes `agreed`: a response counts only if it is not from the claim's author and, when the claim names a counterparty key, only if it is from that key. Each person's latest answer to a claim counts, earlier ones stay in the log. Any current dispute makes the claim `disputed`; otherwise any current ack makes it `agreed`.

The build is `build.mjs` (esbuild, same as the other apps in this repo) rather than Vite: no network was needed and the output is one hashed offline bundle plus a service worker stamped with the same hash.

## Tests

`pnpm test` and `pnpm typecheck` from the repo root. Files `test/slice-NN-*.test.ts`, each with a "slice N on top of 1..N-1" section. Slice 6 is the end-to-end run through the real modem in the simulated room with dropped sounds: convergence, tampered entry in the report, checkpoints written.

## Limits

- Sound has only been tested in a simulated room (silence replaced for dropped sounds). It has **not been tested on real phones**: real rooms add echo, noise, volume limits and microphone processing that the simulation does not.
- Half duplex: a phone cannot hear while it plays. Both phones take turns; start **Listen** first.
- A claim can be addressed to one key in the data model; the screen does not offer that yet, so any other person's answer counts.
- Only two-person syncs are tested end to end. Entries by other authors travel along, but the screens assume two parties.
- An entry edited in your own stored log is refused at the next sync or app start and listed in a report; its edited copy is dropped from the working log (the genuine copy is fetched from the other phone if they have it).
