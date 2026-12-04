# Tasks: transports
Each task ships with `test/slice-NN-*.test.ts` that also re-tests slices 1..N-1 (see steering: slice-testing).

- [x] 1. Loopback transport + conformance test suite every transport must pass
- [x] 2. Token transport helpers
- [x] 3. QR payload encoding (pure) + test with shuffled/dup frames
- [x] 4. QR render/scan DOM layer
- [x] 5. LAN transport (WebRTC, token-based signaling)
- [x] 8. Acoustic transport (speaker to microphone, MFSK modem) + conformance
