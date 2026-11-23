# Design: transports
- `Transport` interface in `packages/transports/src/index.ts`.
- `loopback()` returns a connected pair for tests.
- `token`: text in/out helpers around the sync codec; no async channel needed.
- `qr`: pure functions `framesToQrPayloads` / `qrPayloadToFrame` plus a thin DOM layer (canvas render, camera scan) kept in the apps or an optional entry point.
- `lan`: WebRTC offer/answer exchanged as tokens/QR so no signaling server is needed.
- `TransportClosedError` is the one error every transport's `send` throws once `close()`d; `receive()` instead just ends iteration (`done: true`), including for any call already blocked waiting on a frame when `close()` runs. `close()` itself is idempotent.
- `test/conformance.ts` exports a `conformance(name, makePair)` helper that registers a `describe` block of behavioral tests any `Transport` must pass; later transport tasks (token, QR, LAN) call it once per implementation instead of re-deriving the same tests.
