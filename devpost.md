# Ouija

Tamper-evident, offline-first shared truth — two phones, zero servers. Signed logs that sync over sound, animated QR, or copy/paste, and merge without conflicts.

## Inspiration

Most "offline" apps are just online apps with a waiting room: sooner or later they phone home to resolve conflicts, verify identity, or keep the lights on. We wanted the opposite — software that treats the network as an untrusted stranger and still lets two people agree on what happened. A market trader and a customer settling a 5000-unit debt with no signal. A field team handing over incident evidence across an air gap. The inspiration was to make *agreement* a property of the data, not of the connection: sign everything, sync over whatever physical channel is in the room (a speaker, a screen, a clipboard), and let the math sort out the truth.

## What it does

Ouija is a skeleton (signed hash-chained logs, merge, verification) with two working apps on top:

**Ouija Ledger** — a zero-trust micro-merchant ledger. Alice signs a claim ("5000 for 10 units delivered"). It sits at *pending* until Bob taps Acknowledge or Dispute from his own phone. Nothing is ever deleted; every entry is Ed25519-signed, forks are kept as evidence naming the equivocator, and after each sync both sides counter-sign each other's newest entry so rewritten history gets caught in the next verification report. Balances count agreed claims only.

![Ledger showing an agreed claim and mirrored balance](https://raw.githubusercontent.com/ThatLinuxGuyYouKnow/ouija/main/screenshots/ledger-agreed.png)

**Haunt Transport** — the same sync idea, but for files instead of ledger entries, wrapped in a Halloween skin. Pick any file (image, audio, video); it is packed, fountain-coded into droplets, and flashed as a looping animated QR "spell" the other phone catches with its camera — in any order, duplicates welcome, until the file reassembles and previews inline.

![Haunt Transport sender looping a file as animated QR spells](https://raw.githubusercontent.com/ThatLinuxGuyYouKnow/ouija/main/screenshots/haunt-send.png)

![Haunt Transport receiver after catching every spell](https://raw.githubusercontent.com/ThatLinuxGuyYouKnow/ouija/main/screenshots/haunt-captured.png)

Both flows are demoed end-to-end on video (desktop + mobile, narrated): `sync-demo-vo-kokoro.mp4` for the ledger, `haunt-vo-kokoro.mp4` for the QR transfer.

## How we built it

Three packages, two apps, one rule: **transports move frames and know nothing about entries or logs.**

- `@ouija/core` — entries, signatures, `merge`, `verifyStore`, checkpoints. Pure logic, no I/O.
- `@ouija/sync` — `summarize`/`delta` protocol, frames, token codec. Deals in bytes.
- `@ouija/transports` — every physical channel behind one `Transport` interface (`send` / `receive` / `close`): an MFSK acoustic modem (~100 bit/s over speaker and mic), a reliable `SoundLink` that cuts blobs into frames and replays only what bitmap acks say is missing, fountain-coded QR send/receive with camera calibration, copy/paste tokens, a LAN adapter, and an in-memory loopback so every demo and test runs on a real `Transport` with no hardware.

What the transport layer gives both apps is the same deal: the app hands down bytes and gets back bytes, plus progress callbacks — everything lossy-channel-specific (dropped sounds, missed QR frames, duplicate pastes) is absorbed below the app line. So the Ledger's five-message sound sync and Haunt's animated-QR loop are both thin scripts over shared machinery: frame → droplet → tone/QR/paste-line → ack → reassemble → verify. The apps keep only their own logic — claim/ack/dispute derivation and verification reports on one side, file packing and the spell loop on the other.

Everything is a PWA built with esbuild into one hashed offline bundle plus a same-hash service worker, so updates install themselves with a "Reload to update" banner and never need a reinstall. No CDN, no telemetry, no accounts; keys are generated on-device and never leave it.

## Challenges we ran into

Sound is a *candle-lit channel, not fiber*: at ~100 bit/s, a single claim costs ~13 seconds of audio, and a full claim-plus-ack session runs about two minutes — we measured it in a simulated room with 20% of sounds dropped and had to stop promising "one quick chirp" in our own demo script. Headless browsers can't hear anything, so our demo videos sync the two phones through the copy/paste token path instead, which carries the whole compressed log. On the QR side, phone cameras are flaky readers, so we added a calibration ritual (train on the starting spell until LOCKED) plus fountain repair droplets — any K+2 distinct droplets rebuild the file, and a missed spell is replaced by the next droplet rather than a rewind. And the build had to stay fully offline (PWA install from `localhost`, vendored QR libraries) while still producing cache-busting hashed bundles.

## Accomplishments that we're proud of

- Two genuinely serverless apps that agree on shared state with phones in flight mode — proven on camera, not just in tests.
- A transport layer both apps share without knowing about each other: the ledger's sound sync and the haunt QR loop speak the same `Frame` language.
- Honest guarantees: tamper-evidence, attribution, equivocation evidence, and counter-signed checkpoints — with the limits (no real-world time, no pre-share rewrite protection, no secrecy) written into the UI instead of the fine print.
- 500+ tests passing, typecheck clean, and every demo reproducible from a seed (`node scripts/demo.mjs`).

## How I used Kiro

*(Author to fill in.)*

## Feedback for Kiro

*(Author to fill in.)*
