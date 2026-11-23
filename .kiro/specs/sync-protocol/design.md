# Design: sync-protocol
- Binary message encoded with the core canonical encoder, then `fflate` deflate, then base64url.
- Token format: `SEANCE1.<base64url(payload)>.<crc32>`.
- Flow over one-way channels: A→B `summary` ; B→A `delta+summary` ; A→B `delta`. Over a live channel this is one round trip.
- Framing is the only thing transports see. QR uses small frames (~300-800 B); fountain/XOR parity frames can be added in the framer without changing the `Transport` interface.
