# Haunt Transport

Offline multimedia **send / receive** over **looping animated Halloween QR** —
built *on top of* the Ouija skeleton, which is **byte-for-byte untouched**
(see "Skeleton reuse" below).

## The two modes

| Mode | What it does |
|---|---|
| **SEND** (`Send a haunting`) | Pick any file (image, audio, video). It is packed, split into QR-sized frames, and flashed on a pumpkin-glow canvas in a loop. Stepper + pause included; every payload line is also printed as copy-pasteable text. |
| **RECEIVE** (`Receive a haunting`) | Point the camera at the sender's loop (or paste the payload lines). Frames are caught in any order, duplicates welcome, until the file reassembles — then previewed inline and offered as a download. |

## Run it (fully offline)

```sh
cd apps/haunt-transport
python3 -m http.server 8080   # any static server; still offline
# open http://localhost:8080/index.html
# installable as a PWA from the browser menu (see below)
```

- No CDN, no fetch, no telemetry: `index.html` loads only `./styles.css`,
  `./vendor/qrcode.js`, `./vendor/jsQR.js`, `./build/haunt-bundle.js`.
- Camera needs a secure context (`localhost` qualifies; `file://` does not) —
  from `file://`, SEND plus paste-mode RECEIVE still work.
- Rebuild the bundle (also offline — uses the repo's existing esbuild):

```sh
node build.mjs
```

## Updates without reinstall (PWA)

The app is an installable PWA (`manifest.webmanifest` + `sw.js`), but updates
never need a delete/reinstall cycle:

- `node build.mjs` names the bundle by **content hash**
  (`haunt-bundle.<8hex>.js`) and rewrites the `<script>` tag, so no cache can
  serve stale code after a release.
- The same build stamps `sw.js` with `HAUNT_RELEASE = "<version>+<hash>"`,
  so the worker's bytes change on every real release → the browser
  auto-installs it, it `skipWaiting()` + `clients.claim()`s, purges the old
  `haunt-*` cache, and the page shows a **"Reload to update"** banner
  (via `controllerchange`; update checks also run on tab-focus + every 15 min).
- Cache policy: navigations (`index.html`) are **network-first** with cache
  fallback for true offline; versioned assets are **stale-while-revalidate**.

Release checklist: bump `version` in `package.json`, run `node build.mjs`,
commit. `test/pwa.test.ts` fails the build if the bundle reference, SW stamp,
or manifest/icons ever drift out of sync.

## How a file becomes ghosts

1. `src/haunt.ts` packs `{name, mime, bytes}` into one blob
   (`HAUNT1 | u32 headerLen | JSON | raw bytes`).
2. The **skeleton** splits it: `frame()` from `@ouija/sync`.
3. The **skeleton** wraps each frame: `framesToQrPayloads()` from
   `@ouija/transports` (per-payload CRC32, survives misreads/shuffle/dups).
4. `src/qr-matrix.ts` renders each payload through the vendored offline
   `qrcode-generator` (`typeNumber 0` = smallest fitting version, EC level M);
   `src/send.ts` flashes them with `paintHauntQr()` — centered, with a
   4-module white quiet zone (the skeleton's `drawQrMatrix()` is edge-to-edge
   with no quiet zone, unscannable against our dark stage).
5. RECEIVE decodes camera pixels with vendored offline `jsQR`, feeds text to
   the skeleton's `qrPayloadToFrame()` + `Reassembler` (via `HauntReceiver`),
   and unpacks the envelope. Noise returns `null` and waits for the next loop;
   conflicting totals surface as errors — exactly the skeleton's contract.

## Skeleton reuse (no skeleton file modified)

| Skeleton primitive | Used in | For |
|---|---|---|
| `frame`, `Reassembler` (`@ouija/sync`) | `src/haunt.ts` | split / reassemble arbitrary bytes, any order + dups |
| `framesToQrPayloads`, `qrPayloadToFrame`, `QrPayloadError` (`@ouija/transports`) | `src/haunt.ts` | checksummed scannable payloads |
| `QrCanvas` type (`@ouija/transports`) | `src/send.ts`, `src/main.ts` | canvas shape (paint is local: centered + quiet zone, see `paintHauntQr`) |
| `renderQrLoop`/`scanQrLoop` *pattern* | `src/send.ts`, `src/receive.ts` | mirrored (haunt carries files, not sync `Message`s, so it owns the loop with index reporting) |

Verify the hard rule yourself: `git status --short` shows only new files
under `apps/haunt-transport/` — zero modifications to the skeleton.

## Bandwidth honesty

Animated QR is a ~2KB/s candle-lit channel: a 20&nbsp;KB image ≈ 40 frames ≈
10&nbsp;s per loop at 4&nbsp;fps. Chunk sizes: **320** (reliable, big modules),
**512** (balanced), **768** (dense, faster loops, needs a steady hand).
Files are capped at 200&nbsp;KB — beyond that, use the spell-scroll… or a ghost.

## Tests

`test/haunt.test.ts` (runs in the repo's `pnpm test`): envelope round-trips,
shuffle+duplicate reassembly, corrupted-scan tolerance, progress, matrix seam,
send-loop controls, pixel-scan seam — 14 tests, all offline.
An end-to-end rasterize→`jsQR`→reassemble proof (real QR matrices, all chunk
sizes) passes; see the build notes in this folder's history if curious.
