/**
 * Haunt CALIBRATION: the "starting spell".
 *
 * Before any file frames fly, the sender holds ONE static, low-density QR
 * (short text -> small QR version -> big fat modules) and the receiver's
 * camera trains on it. The tracker below turns raw jsQR hits into live
 * human guidance ("move closer", "centre the spell", "hold steady...")
 * and only declares LOCKED after several consecutive well-framed decodes.
 * That proves focus, distance, lighting and aim are all good BEFORE the
 * transfer starts — instead of discovering mid-transfer that nothing
 * was ever going to scan.
 *
 * The calibration payload is deliberately NOT an `OUIJA-QR...` frame, so
 * `HauntReceiver` swallows it as a misread (its checksum/frame parse
 * fails) — calibrating can never corrupt or start a transfer.
 *
 * This module is pure (no DOM/camera): feed it decode results or nulls.
 */

/** The exact text the calibration spell encodes. Short = low-density QR. */
export const CALIBRATION_PAYLOAD = "HAUNT-CALIBRATION-1";

/** Consecutive well-framed decodes required to declare the eye trained. */
export const CALIBRATION_HITS_NEEDED = 5;

export interface QrCorners {
  topLeftCorner: { x: number; y: number };
  topRightCorner: { x: number; y: number };
  bottomRightCorner: { x: number; y: number };
  bottomLeftCorner: { x: number; y: number };
}

export type CalibrationGuidance =
  | "NO_CODE" // nothing decoded lately — aim / light / glare problem
  | "TOO_FAR" // spell too small in frame — move closer or enlarge sender
  | "TOO_CLOSE" // spell overflows frame — back up
  | "OFF_CENTER" // decoded but off-axis — centre it in the target box
  | "HOLD_STEADY" // geometry good — counting stable hits
  | "LOCKED"; // trained: start the sender loop, then start catching

export interface CalibrationState {
  guidance: CalibrationGuidance;
  /** Consecutive well-framed hits (resets on a miss or bad geometry). */
  streak: number;
  hitsNeeded: number;
  locked: boolean;
  /** Spell width as a fraction of frame width (0 when unknown). */
  fillRatio: number;
  /** |spell centre − frame centre| as a fraction of frame width. */
  centerOffset: number;
  /** Lifetime decode stats, for "is the camera seeing anything at all?" */
  attempts: number;
  hits: number;
}

const TOO_FAR_BELOW = 0.35;
const TOO_CLOSE_ABOVE = 0.92;
const OFF_CENTER_ABOVE = 0.16;

/**
 * Pure geometry judgement for one decoded calibration spell.
 * Exported so tests (and future UI) can reason about a single hit.
 */
export function judgeCalibrationHit(
  corners: QrCorners | undefined,
  frameWidth: number,
  frameHeight: number,
): { guidance: Exclude<CalibrationGuidance, "NO_CODE" | "LOCKED">; fillRatio: number; centerOffset: number } {
  if (!corners || frameWidth <= 0 || frameHeight <= 0) {
    return { guidance: "HOLD_STEADY", fillRatio: 0, centerOffset: 0 };
  }
  const xs = [corners.topLeftCorner.x, corners.topRightCorner.x, corners.bottomRightCorner.x, corners.bottomLeftCorner.x];
  const ys = [corners.topLeftCorner.y, corners.topRightCorner.y, corners.bottomRightCorner.y, corners.bottomLeftCorner.y];
  const w = Math.max(...xs) - Math.min(...xs);
  const fillRatio = w / frameWidth;
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
  const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
  const centerOffset = Math.hypot(cx - frameWidth / 2, cy - frameHeight / 2) / frameWidth;
  if (fillRatio < TOO_FAR_BELOW) return { guidance: "TOO_FAR", fillRatio, centerOffset };
  if (fillRatio > TOO_CLOSE_ABOVE) return { guidance: "TOO_CLOSE", fillRatio, centerOffset };
  if (centerOffset > OFF_CENTER_ABOVE) return { guidance: "OFF_CENTER", fillRatio, centerOffset };
  return { guidance: "HOLD_STEADY", fillRatio, centerOffset };
}

/** Human instruction for each guidance state. */
export const CALIBRATION_MESSAGES: Record<CalibrationGuidance, string> = {
  NO_CODE: "No spell seen — aim at the sender's calibration spell, raise screen brightness, avoid glare.",
  TOO_FAR: "Spell too small — move the camera closer, or make the sender's spell bigger.",
  TOO_CLOSE: "Spell overflows the eye — back up a little.",
  OFF_CENTER: "Centre the spell inside the target box.",
  HOLD_STEADY: "Good — hold steady… training the spirit eye.",
  LOCKED: "LOCKED — camera trained. Now start the haunting loop on the sender, then tap Start catching.",
};

/**
 * Stateful calibration tracker. `observe(hit, w, h)` per camera poll;
 * `hit` is the decoded text (must equal CALIBRATION_PAYLOAD to count —
 * transfer spells seen during calibration count as seeing *a* code but
 * not as calibration geometry unless the caller passes their corners)
 * or null when no QR decoded.
 */
export class CalibrationTracker {
  private streak = 0;
  private attempts = 0;
  private hits = 0;
  private last: CalibrationState = {
    guidance: "NO_CODE",
    streak: 0,
    hitsNeeded: CALIBRATION_HITS_NEEDED,
    locked: false,
    fillRatio: 0,
    centerOffset: 0,
    attempts: 0,
    hits: 0,
  };

  observe(data: string | null, corners: QrCorners | undefined, frameWidth: number, frameHeight: number): CalibrationState {
    this.attempts++;
    if (data === null) {
      this.streak = 0;
      this.last = { ...this.last, guidance: "NO_CODE", streak: 0, locked: false, attempts: this.attempts, hits: this.hits };
      return this.last;
    }
    this.hits++;
    if (data !== CALIBRATION_PAYLOAD) {
      // A real transfer spell: the eye works, but geometry training is
      // judged on the calibration spell — keep the streak, stay unlocked.
      this.last = { ...this.last, attempts: this.attempts, hits: this.hits };
      return this.last;
    }
    const judged = judgeCalibrationHit(corners, frameWidth, frameHeight);
    if (judged.guidance === "HOLD_STEADY") {
      this.streak++;
    } else {
      this.streak = 0;
    }
    const locked = this.streak >= CALIBRATION_HITS_NEEDED;
    this.last = {
      guidance: locked ? "LOCKED" : judged.guidance,
      streak: this.streak,
      hitsNeeded: CALIBRATION_HITS_NEEDED,
      locked,
      fillRatio: judged.fillRatio,
      centerOffset: judged.centerOffset,
      attempts: this.attempts,
      hits: this.hits,
    };
    return this.last;
  }

  state(): CalibrationState {
    return this.last;
  }

  reset(): void {
    this.streak = 0;
    this.attempts = 0;
    this.hits = 0;
    this.last = {
      guidance: "NO_CODE",
      streak: 0,
      hitsNeeded: CALIBRATION_HITS_NEEDED,
      locked: false,
      fillRatio: 0,
      centerOffset: 0,
      attempts: 0,
      hits: 0,
    };
  }
}
