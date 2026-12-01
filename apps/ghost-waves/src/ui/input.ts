/**
 * Input capture. Turns held keys and on-screen buttons into one mask per tick
 * and records the masks. It knows nothing about the sim beyond the bit values.
 * Events are fed in by the caller (a keydown handler calls `keyDown`), so this
 * file needs no DOM.
 */
import { FIRE, LEFT, MAX_TICKS, RIGHT, rleEncode, type Runs } from "../sim/inputs.js";

const KEYS: Readonly<Record<string, number>> = {
  ArrowLeft: LEFT,
  KeyA: LEFT,
  ArrowRight: RIGHT,
  KeyD: RIGHT,
  Space: FIRE,
  ArrowUp: FIRE,
  KeyW: FIRE,
};

/** Bit for a KeyboardEvent.code, or 0 for keys the game ignores. */
export function keyBit(code: string): number {
  return Object.hasOwn(KEYS, code) ? KEYS[code]! : 0;
}

export class InputRecorder {
  #held = new Set<number>();
  #masks: number[] = [];

  keyDown(code: string): void {
    const b = keyBit(code);
    if (b) this.#held.add(b);
  }
  keyUp(code: string): void {
    const b = keyBit(code);
    if (b) this.#held.delete(b);
  }
  /** On-screen button: pass LEFT, RIGHT or FIRE. */
  press(bit: number, down: boolean): void {
    if (bit !== LEFT && bit !== RIGHT && bit !== FIRE) return;
    if (down) this.#held.add(bit);
    else this.#held.delete(bit);
  }
  /** Window lost focus: release everything so a key can't stick. */
  releaseAll(): void {
    this.#held.clear();
  }
  /** Call once per sim tick. Records and returns the current mask. Stops recording at MAX_TICKS. */
  sample(): number {
    let m = 0;
    for (const b of this.#held) m |= b;
    if (this.#masks.length < MAX_TICKS) this.#masks.push(m);
    return m;
  }
  get ticks(): number {
    return this.#masks.length;
  }
  /** The recorded log, run-length encoded. */
  runs(): Runs {
    return rleEncode(this.#masks);
  }
}
