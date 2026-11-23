# Design: transports
- `Transport` interface in `packages/transports/src/index.ts`.
- `loopback()` returns a connected pair for tests.
- `token`: text in/out helpers around the sync codec; no async channel needed.
- `qr`: pure functions `framesToQrPayloads` / `qrPayloadToFrame` plus a thin DOM layer (canvas render, camera scan) kept in the apps or an optional entry point.
- `lan`: WebRTC offer/answer exchanged as tokens/QR so no signaling server is needed.
