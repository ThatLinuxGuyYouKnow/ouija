/** Seance sync: summary/delta protocol, codec, framing. Transport-agnostic. */
export const PROTOCOL_VERSION = 1;

export interface Frame {
  msgId: string;
  index: number;
  total: number;
  payload: Uint8Array;
}
