/**
 * Framing is the only thing transports see (see design.md): a `Frame` is a
 * numbered chunk of an opaque byte blob, small enough for a QR code or a
 * single LAN packet. The framer/reassembler themselves are implemented in
 * a later slice (task 3); this type is declared now because `@ouija/transports`
 * depends on the shape of a frame without depending on how framing works.
 */
export interface Frame {
  /** Identifies which blob this frame belongs to; frames from different msgIds never mix. */
  msgId: string;
  /** 0-based position of this frame among `total`. */
  index: number;
  /** Total number of frames the blob was split into. */
  total: number;
  payload: Uint8Array;
}
