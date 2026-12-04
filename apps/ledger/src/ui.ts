/**
 * What the screens show, as plain data. The DOM code in app/main.ts only
 * draws these; the rules (who may ack, how a status reads, how long a message
 * takes in sound) live here where tests can reach them.
 */
import { acousticDuration } from "@ouija/transports";
import { frame } from "@ouija/sync";
import type { Hex } from "@ouija/core";
import type { ClaimStatus } from "./derive.js";
import type { Ledger } from "./ledger.js";
import { GAP_SEC } from "./sim.js";
import type { LinkProgress } from "@ouija/transports";
import { describe, type SyncReport } from "./report.js";

export interface ClaimRow {
  id: Hex;
  who: string;
  amount: number;
  note: string;
  status: ClaimStatus;
  statusLabel: string;
  /** Reasons given by people who disputed it. */
  disputes: string[];
  canAck: boolean;
  canDispute: boolean;
}

const STATUS_LABEL: Record<ClaimStatus, string> = {
  pending: "Pending: waiting for the other person",
  agreed: "Agreed: both sides signed",
  disputed: "Disputed: the other person disagrees",
};

/** Newest first. Nothing is hidden; disputed and pending claims stay in the list. */
export function claimRows(l: Ledger): ClaimRow[] {
  const me = l.identity.id;
  return l
    .claims()
    .map((c) => {
      const mine = c.author === me;
      const mayAnswer = !mine && (c.to === null || c.to === me);
      return {
        id: c.id,
        who: mine ? "You" : l.label(c.author),
        amount: c.amount,
        note: c.note,
        status: c.status,
        statusLabel: STATUS_LABEL[c.status],
        disputes: c.disputedBy.map((d) => d.reason),
        canAck: mayAnswer && !c.ackedBy.includes(me),
        canDispute: mayAnswer && !c.disputedBy.some((d) => d.author === me),
      };
    })
    .reverse();
}

export function balanceLines(l: Ledger): { total: string; peers: string[] } {
  const b = l.balance();
  const sign = (n: number) => (n > 0 ? `+${n}` : String(n));
  return {
    total: `Balance ${sign(b.net)} (agreed claims only)`,
    peers: Object.entries(b.byPeer)
      .filter(([, n]) => n !== 0)
      .map(([k, n]) => `${l.label(k)}: ${n > 0 ? "owes you" : "you owe"} ${Math.abs(n)}`),
  };
}

/** Seconds of sound `bytes` will take, counting the pauses between sounds, for a progress hint. */
export function estimateSeconds(bytes: number, payloadBytes = 96): number {
  return Math.round(frame(new Uint8Array(bytes), payloadBytes, "d1").reduce((s, f) => s + acousticDuration(f) + GAP_SEC, 0));
}

export function progressText(p: LinkProgress): string {
  switch (p.type) {
    case "send":
      return `Playing part ${p.frames} of ${p.total}${p.round > 0 ? " (again)" : ""}`;
    case "acked":
      return p.have === p.total ? "The other phone has everything" : `The other phone has ${p.have} of ${p.total} parts, sending the rest`;
    case "poll":
      return `No answer yet, asking again (${p.polls})`;
    case "receive":
      return `Heard ${p.have} of ${p.total} parts`;
    case "sent":
      return "Sent";
    case "received":
      return "Received";
  }
}

export interface ReportView {
  title: string;
  clean: boolean;
  lines: string[];
  summary: string[];
}

/** What a sync report says, in sentences. A clean report states what it cannot show. */
export function reportView(r: SyncReport, l: Ledger): ReportView {
  const label = (k: Hex) => l.label(k);
  const lines = r.findings.map((f) => describe(f, label));
  const summary = [
    `${r.added} new ${r.added === 1 ? "entry" : "entries"} from ${r.peer.name}`,
    r.checkpoints.length > 0 ? "You counter-signed their latest entry." : "Nothing new of theirs to counter-sign.",
    r.counterSigned.length > 0 ? "They counter-signed yours." : "They have not counter-signed your latest entry yet.",
    `${r.bytesSent} bytes sent, ${r.bytesReceived} received (about ${estimateSeconds(r.bytesSent)} s of sound out)`,
  ];
  return {
    title: `Sync with ${r.peer.name}`,
    clean: r.findings.length === 0,
    lines: lines.length > 0 ? lines : ["No altered or conflicting entries found. This cannot show that someone rewrote their own log before you first saw it."],
    summary,
  };
}
