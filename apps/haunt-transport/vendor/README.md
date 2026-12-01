# Vendored offline libraries (MIT)

These are third-party builds copied verbatim so the app runs with **zero
network** — no CDN, no package install needed at runtime or to satisfy the
"skeleton untouched" rule (adding npm deps would rewrite the repo lockfile).

| File | Project | Version | License | Role |
|---|---|---|---|---|
| `qrcode.js` | `qrcode-generator` (kazuhikoarase) | 1.4.4 | MIT | QR matrix generation (global `qrcode`) |
| `jsQR.js` | `jsQR` (cozmo) | 1.4.0 | MIT | QR detection from camera pixels (global `jsQR`) |

Sources (downloaded once at build time; not fetched at runtime):
- https://cdnjs.cloudflare.com/ajax/libs/qrcode-generator/1.4.4/qrcode.min.js
- https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.min.js

Only change from upstream: the jsDelivr `sourceMappingURL` comment was
stripped from `jsQR.js` (it pointed at a remote sourcemap service).
