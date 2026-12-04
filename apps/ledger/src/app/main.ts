import { AcousticTransport } from "@ouija/transports";
import { Ledger, type KeyValue } from "../ledger.js";
import { SoundLink } from "../link.js";
import { soundSync } from "../sync.js";
import { importToken, offerChunks, offerToken, TokenReader } from "../token.js";
import { balanceLines, claimRows, estimateSeconds, progressText, reportView } from "../ui.js";
import { openAudio, type AudioDevice } from "./audio.js";

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const kv: KeyValue = localStorage;
const now = (): number => Date.now(); // informational clock only; never trusted
const randomBytes = (n: number): Uint8Array => crypto.getRandomValues(new Uint8Array(n));

let ledger: Ledger | null = null;
let audio: AudioDevice | null = null;
let link: SoundLink | null = null;
let transport: AcousticTransport | null = null;
let busy = false;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = "", cls = ""): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (text) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}

function render(): void {
  if (!ledger) return;
  const l = ledger;
  $("me-name").textContent = l.name;
  $("me-key").textContent = l.identity.id.slice(0, 8);
  const b = balanceLines(l);
  $("balance").textContent = b.total;
  const peers = $("peers");
  peers.replaceChildren(...b.peers.map((p) => el("li", p)));

  const list = $("claims");
  list.replaceChildren(
    ...claimRows(l).map((r) => {
      const li = el("li", "", `claim ${r.status}`);
      const top = el("div", "", "top");
      top.append(el("span", `${r.who}: ${r.amount}${r.note ? " · " + r.note : ""}`), el("span", r.statusLabel, "badge"));
      li.append(top);
      for (const d of r.disputes) li.append(el("p", `Reason given: ${d || "(none)"}`, "reason"));
      if (r.canAck || r.canDispute) {
        const acts = el("div", "", "acts");
        if (r.canAck) {
          const a = el("button", "Acknowledge");
          a.addEventListener("click", () => act(() => l.ack(r.id)));
          acts.append(a);
        }
        if (r.canDispute) {
          const d = el("button", "Dispute");
          d.addEventListener("click", () => {
            const reason = prompt("Why do you dispute this claim? (it stays on the list)") ?? null;
            if (reason !== null) act(() => l.dispute(r.id, reason));
          });
          acts.append(d);
        }
        li.append(acts);
      }
      return li;
    }),
  );

  $("reports").replaceChildren(
    ...l.reports.map((r) => {
      const v = reportView(r, l);
      const li = el("li", "", `report ${v.clean ? "ok" : "bad"}`);
      li.append(el("b", v.title));
      const ul = el("ul");
      for (const s of v.summary) ul.append(el("li", s));
      li.append(ul);
      const found = el("ul");
      for (const s of v.lines) found.append(el("li", s, v.clean ? "" : "finding"));
      li.append(found);
      return li;
    }),
  );
}

function act(f: () => void): void {
  try {
    f();
    ledger!.save(kv);
  } catch (e) {
    $("claim-error").textContent = e instanceof Error ? e.message : String(e);
  }
}

function show(tab: "ledger" | "sync"): void {
  $("view-ledger").hidden = tab !== "ledger";
  $("view-sync").hidden = tab !== "sync";
  $("tab-ledger").classList.toggle("on", tab === "ledger");
  $("tab-sync").classList.toggle("on", tab === "sync");
}

function start(l: Ledger): void {
  ledger = l;
  l.onChange(render);
  $("setup").hidden = true;
  $("app").hidden = false;
  render();
}

async function runSync(role: "initiator" | "responder"): Promise<void> {
  if (busy || !ledger) return;
  const status = $("sync-status");
  try {
    audio ??= await openAudio();
    audio.setVolume(Number($<HTMLInputElement>("volume").value));
    if (!transport) {
      transport = new AcousticTransport(audio);
      const t = setInterval(() => {
        $("meter").style.width = `${Math.min(100, Math.round((audio?.level() ?? 0) * 140))}%`;
      }, 100);
      void t;
    }
    link?.close();
    link = new SoundLink(transport, {
      onProgress: (p) => {
        status.textContent = progressText(p);
      },
    });
    link.reset();
  } catch (e) {
    status.textContent = e instanceof Error ? e.message : String(e);
    return;
  }
  busy = true;
  $("cancel").hidden = false;
  status.textContent =
    role === "initiator"
      ? `Sending. Each message takes roughly ${estimateSeconds(120)} s or more of sound.`
      : "Listening for the other phone…";
  try {
    const result = await soundSync(role, link, ledger);
    ledger.adopt(result);
    ledger.save(kv);
    status.textContent = result.report.findings.length === 0 ? "Synced. See the report below." : "Synced, but the report found problems. See below.";
  } catch (e) {
    status.textContent = `${e instanceof Error ? e.message : String(e)} Move the phones closer, raise the volume, or use copy and paste.`;
  } finally {
    busy = false;
    $("cancel").hidden = true;
  }
}

function cancelSync(): void {
  link?.close();
  link = null;
  busy = false;
  $("cancel").hidden = true;
  $("sync-status").textContent = "Stopped.";
}

function boot(): void {
  $("setup-form").addEventListener("submit", (ev) => {
    ev.preventDefault();
    const l = Ledger.create(randomBytes, $<HTMLInputElement>("name").value, now);
    l.save(kv);
    start(l);
  });
  $("claim-form").addEventListener("submit", (ev) => {
    ev.preventDefault();
    $("claim-error").textContent = "";
    const amount = Number($<HTMLInputElement>("amount").value);
    const note = $<HTMLInputElement>("note").value;
    act(() => ledger!.claim(amount, note));
    if (!$("claim-error").textContent) ($("claim-form") as HTMLFormElement).reset();
  });
  $("tab-ledger").addEventListener("click", () => show("ledger"));
  $("tab-sync").addEventListener("click", () => show("sync"));
  $("send").addEventListener("click", () => void runSync("initiator"));
  $("listen").addEventListener("click", () => void runSync("responder"));
  $("cancel").addEventListener("click", cancelSync);
  $("volume").addEventListener("input", () => audio?.setVolume(Number($<HTMLInputElement>("volume").value)));

  $("make-token").addEventListener("click", async () => {
    if (!ledger) return;
    const whole = offerToken(ledger);
    const text = whole.length > 1800 ? offerChunks(ledger, 1500).join("\n") : whole;
    $<HTMLTextAreaElement>("token-out").value = text;
    try {
      await navigator.clipboard.writeText(text);
      $("token-status").textContent = "Copied. Send it to the other phone.";
    } catch {
      $("token-status").textContent = "Select the text above and copy it.";
    }
  });
  $("use-token").addEventListener("click", () => {
    if (!ledger) return;
    try {
      const reader = new TokenReader();
      const text = $<HTMLTextAreaElement>("token-in").value;
      let msg = null;
      for (const line of text.split(/\s+/).filter(Boolean)) msg = reader.add(line);
      if (!msg) throw new Error("That is only part of a token. Paste all the pieces.");
      ledger.adopt(importToken(ledger, msg, text.length));
      ledger.save(kv);
      $("token-status").textContent = "Merged. See the report below. Copy your token again so they get your checkpoint.";
      $<HTMLTextAreaElement>("token-in").value = "";
    } catch (e) {
      $("token-status").textContent = e instanceof Error ? e.message : String(e);
    }
  });

  const saved = Ledger.load(kv, now);
  if (saved) start(saved);
  else $("setup").hidden = false;
  if ("serviceWorker" in navigator) void navigator.serviceWorker.register("./sw.js").catch(() => {});
}

boot();
