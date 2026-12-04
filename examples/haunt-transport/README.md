# Haunt Transport

Offline multimedia **send / receive** over **looping animated Halloween QR** —
built *on top of* the Ouija skeleton. The fountain/wire/pack/QR send+scan code now lives in `@ouija/transports`; this app only imports it
(see "Skeleton reuse" below).

## The two modes

| Mode | What it does |
|---|---|
| **SEND** (`Send a haunting`) | Pick any file (image, audio, video). It is packed, split into QR-sized frames, and flashed on a pumpkin-glow canvas in a loop. Stepper + pause included; every payload line is also printed as copy-pasteable text. |
| **RECEIVE** (`Receive a haunting`) | Point the camera at the sender's loop (or paste the payload lines). Frames are caught in any order, duplicates welcome, until the file reassembles — then previewed inline and offered as a download. |

## Run it (fully offline)

```sh
cd examples/haunt-transport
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
2. `src/fountain.ts` cuts it into K chunks and makes **droplets**: the K
   chunks themselves, then repair droplets that are XORs of pseudo-random
   chunk subsets. Any K + ~2 distinct droplets rebuild the blob, in any
   order. A missed spell is replaced by the next droplet, not by a whole
   extra loop (that extra loop was the old p99).
3. `src/wire.ts` writes each droplet as a 13-byte binary header + chunk +
   CRC32, encoded base44 so it is pure QR *alphanumeric* text (5.5 bits per
   character instead of 8; no uuid or text header). Same bytes per spell in
   fewer modules, so the codes are bigger on screen and easier to catch.
4. `src/qr-matrix.ts` renders them through the vendored offline
   `qrcode-generator` (EC level M); `src/send.ts` flashes them with
   `paintHauntQr()` (centered, 4-module white quiet zone).
5. RECEIVE decodes camera pixels with vendored offline `jsQR` and feeds the
   text to `HauntReceiver`, which does incremental GF(2) elimination.
   Misreads fail the CRC and are dropped. Poll loop: self-rescheduling (no
   overlapping decodes on slow phones), black-on-white fast path, zoomed
   region of interest after the first hit.

## Calibration (the starting spell) & catchability

Flaky catching is almost never order — it's sampling. The receiver polls at
100 ms against a 250–500 ms sender flip (polling at the flip period aliases
onto blended mid-flip frames), decodes a centre-cropped frame downscaled to
640 px (full-res jsQR collapses the sample rate), and uses
`inversionAttempts: attemptBoth`. Defaults are chunk 320 / 2 fps.

Before a transfer, calibrate: the sender holds the static **starting spell**
(`HAUNT-CALIBRATION-1` — short text, low-density QR, big modules) while the
receiver's `CalibrationTracker` (`src/calibration.ts`) judges jsQR's corner
locations live — too far / too close / off-centre / hold steady — and only
declares LOCKED after 5 consecutive well-framed decodes. The calibration
payload is not a haunt frame, so `HauntReceiver` swallows it harmlessly if
it is ever scanned mid-transfer.

## Skeleton reuse (no skeleton file modified)

The app now uses only `crc32Hex` from `@ouija/sync` and the `QrCanvas` type from `@ouija/transports`; framing and `Reassembler` were replaced by the fountain code (a lossy looping channel is exactly what plain framing handles worst).


| Skeleton primitive | Used in | For |
|---|---|---|
| `frame`, `Reassembler` (`@ouija/sync`) | `src/haunt.ts` | split / reassemble arbitrary bytes, any order + dups |
| `framesToQrPayloads`, `qrPayloadToFrame`, `QrPayloadError` (`@ouija/transports`) | `src/haunt.ts` | checksummed scannable payloads |
| `QrCanvas` type (`@ouija/transports`) | `src/send.ts`, `src/main.ts` | canvas shape (paint is local: centered + quiet zone, see `paintHauntQr`) |
| `renderQrLoop`/`scanQrLoop` *pattern* | `src/send.ts`, `src/receive.ts` | mirrored (haunt carries files, not sync `Message`s, so it owns the loop with index reporting) |

Verify the hard rule yourself: `git status --short` shows only new files
under `examples/haunt-transport/` — zero modifications to the skeleton.

## Spell designs (sender picks, receiver reads all of them)

`Plain`, `Skeleton head`, `Frankenstein`, `Pumpkin head`. Each character is an
11x11 pixel-art emblem stamped in the centre of the code on a white knockout,
over ordinary square modules, so the scan path and speed are the same as plain:
the data modules are untouched and the ~4% covered by the emblem is repaired by
QR error correction (level M). Pure black on white, `fillRect` only. Small codes
(the calibration spell) never get an emblem.
`test/transport.test.ts` decodes every droplet in every design through the real
jsQR at 4 px per module (a clean raster, not a camera).

## Speed and reliability (measured in `test/transport.test.ts`)

Seeded camera model, 20 KB file, 500 runs per row (a model of sampling phase,
mid-flip blend and shake bursts, not a camera measurement). Old = sequential
loop, byte-mode QR, 2 fps. New = fountain, alphanumeric QR, 4 fps.

| Hand | Old p50 / p99 | New p50 / p99 |
|---|---|---|
| steady | 30.9 s / 31.3 s | 16.4 s / 18.8 s |
| typical | 55.7 s / 92.0 s | 18.3 s / 23.6 s |
| shaky | 90.9 s / 159.4 s | 28.9 s / 45.0 s |

New p99 finishes inside one pass of the stream (two for a shaky hand), with 0
runs that fail to finish. The test also decodes every droplet through the real
vendored qrcode + jsQR at 240/320/420/512 bytes per spell.

## Bandwidth honesty

Animated QR is a ~1.3KB/s candle-lit channel at the default (320 B per spell,
4 fps). Files are capped at 200&nbsp;KB, which would take minutes.

## Tests

`test/haunt.test.ts` and `test/transport.test.ts` run in the repo's `pnpm test`:
envelope, wire, fountain properties (fast-check), real qrcode/jsQR round trips,
scan seams, the camera model. All offline.
