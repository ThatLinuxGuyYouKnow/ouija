# Design: app-ledger
Entry kinds `claim`, `ack`, `dispute`, `checkpoint`. Balance is derived from `agreed` claims only. UI: vanilla TS PWA built with esbuild. Main sync path is sound (`AcousticTransport` via `SoundLink`); copy/paste tokens are the fallback and the default for large logs. QR is not used. See examples/ledger/README.md for the guarantees and measured byte/time costs.
