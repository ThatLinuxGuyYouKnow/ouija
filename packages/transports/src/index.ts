/** Transports move frames. They know nothing about entries or logs. */
import type { Frame } from "@seance/sync";

export interface Transport {
  send(frame: Frame): Promise<void>;
  receive(): AsyncIterable<Frame>;
  close(): Promise<void>;
}
