# Design: sync-protocol
- Binary message encoded with the core canonical encoder, then `fflate` deflate, then base64url.
- Token format: `OUIJA1.<base64url(payload)>.<crc32>`.
- Flow over one-way channels: A→B `summary` ; B→A `delta+summary` ; A→B `delta`. Over a live channel this is one round trip.
- Framing is the only thing transports see. QR uses small frames (~300-800 B); fountain/XOR parity frames can be added in the framer without changing the `Transport` interface.
- `Reassembler` tracks each in-flight `msgId`'s declared `total` and throws `FrameError` (a `RangeError`) if a later frame for the same `msgId` disagrees — a corrupt or malicious frame can never shrink/grow `total` mid-stream to trigger early or wrong completion. This bookkeeping is evicted together with the reassembled parts once a message completes, so re-using a `msgId` for an unrelated later message (same channel, id reused after completion) is not mistaken for a conflict.
- `assertMessage` rejects `null` (and anything else not `typeof "object"`) with its own `TypeError("message must be an object")` before touching any property, rather than letting the check happen to be covered by an incidental "Cannot read properties of null" from a later property access.
