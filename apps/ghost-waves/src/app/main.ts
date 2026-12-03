/**
 * Browser shell. Plain DOM, no framework. All game and match logic lives in the
 * modules it imports; this file wires them to screens, storage and the keyboard.
 * Untrusted text (tokens, ids) is only ever put into the page with textContent.
 */
import { createIdentity, emptyStore, type Hex, type Identity, type Store } from "@ouija/core";
import { decodeToken, encodeToken, fullMessage } from "@ouija/sync";
import { deriveMatch, MatchError } from "../match/derive.js";
import { appendMatch, appendRun, runBodyFor } from "../match/entries.js";
import { sealMatch } from "../match/seal.js";
import { exportToken, importToken, tokenFromHash, tokenLink, ExchangeError } from "../exchange.js";
import { FIRE, LEFT, RIGHT } from "../sim/inputs.js";
import { H, PLAYING, W, initialState, step, type State } from "../sim/sim.js";
import { InputRecorder, keyBit } from "../ui/input.js";
import { drawFrame, type CanvasLike } from "../ui/render.js";
import { drawGhost, ghostAt, pickGhost, type Ghost } from "../ui/ghost.js";
import { describeArrival, matchIds, opponentHead, resultModel, short, type ResultModel } from "./model.js";

type Screen = "home" | "result" | "send" | "play";

const SECRET_KEY = "ghost-waves/secret";
const STORE_KEY = "ghost-waves/store";
const SCALE = 4;
const TICK_MS = 1000 / 60;

// ---------- identity and storage ----------

const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const fromHex = (s: string) => Uint8Array.from(s.match(/../g) ?? [], (x) => parseInt(x, 16));

function loadIdentity(): Identity {
  let hex = localStorage.getItem(SECRET_KEY);
  if (!hex || !/^[0-9a-f]{64}$/.test(hex)) {
    hex = toHex(crypto.getRandomValues(new Uint8Array(32)));
    localStorage.setItem(SECRET_KEY, hex);
  }
  return createIdentity(fromHex(hex));
}

function loadStore(): Store {
  const t = localStorage.getItem(STORE_KEY);
  if (!t) return emptyStore();
  try {
    return importToken(emptyStore(), t).store;
  } catch {
    return emptyStore();
  }
}

// ---------- app state ----------

const me = loadIdentity();
let store: Store = loadStore();
let screen: Screen = "home";
let matchId: Hex | null = null;
let notice = "";
let play: Playing | null = null;

const hlc = () => ({ wall: Date.now(), counter: 0 });
function setStore(next: Store): void {
  store = next;
  localStorage.setItem(STORE_KEY, encodeToken(fullMessage(store)));
}

// ---------- tiny DOM helper ----------

function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...kids: (Node | string)[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  for (const k of kids) el.append(k);
  return el;
}
const button = (label: string, id: string, on: () => void, cls = "") => {
  const b = h("button", { type: "button", "data-testid": id, ...(cls ? { class: cls } : {}) }, label);
  b.addEventListener("click", on);
  return b;
};

// ---------- actions ----------

function go(s: Screen, msg = ""): void {
  screen = s;
  notice = msg;
  render();

// Offline play. Service workers need https or localhost, so this quietly does nothing from file://.
if ("serviceWorker" in navigator && location.protocol !== "file:") void navigator.serviceWorker.register("./sw.js").catch(() => undefined);
}

function newMatch(rounds: number): void {
  const out = appendMatch(store, me, rounds, hlc());
  setStore(out.store);
  matchId = out.entry.id;
  go("send", "Match created. Send this invite token to your opponent.");
}

function doImport(text: string): void {
  try {
    const before = store;
    const r = importToken(store, text);
    setStore(r.store);
    const ids = matchIds(store);
    if (!matchId || !ids.includes(matchId)) matchId = ids.find((id) => !matchIds(before).includes(id)) ?? ids[0] ?? null;
    const bad = r.rejected.length ? ` ${r.rejected.length} entries were refused.` : "";
    const what = matchId && r.added.length ? describeArrival(before, store, matchId, me.id) : "Nothing new in that token.";
    go(matchId ? "result" : "home", `${what}${bad}`);
  } catch (e) {
    go(screen, e instanceof ExchangeError ? `Could not import: ${e.message}` : "Could not import that text.");
  }
}

function seal(): void {
  if (!matchId) return;
  try {
    setStore(sealMatch(store, me, matchId, hlc()).store);
    go("send", "Sealed. Send your token so your opponent sees your checkpoint.");
  } catch (e) {
    go("result", (e as Error).message);
  }
}

// ---------- play ----------

interface Playing {
  readonly round: number;
  readonly seed: number;
  readonly ghost: Ghost | null;
  readonly rec: InputRecorder;
  state: State;
  raf: number;
  last: number;
  acc: number;
}

function startPlay(round: number): void {
  if (!matchId) return;
  const view = deriveMatch(store, matchId);
  const seed = view.seeds[round];
  if (seed == null) return go("result", "That round is not open yet.");
  play = { round, seed, ghost: pickGhost(store, view, me.id, round), rec: new InputRecorder(), state: initialState(seed), raf: 0, last: 0, acc: 0 };
  go("play");
}

function finishRun(): void {
  const p = play;
  if (!p || !matchId || p.rec.ticks === 0) return;
  cancelAnimationFrame(p.raf);
  play = null;
  const view = deriveMatch(store, matchId);
  const body = runBodyFor(matchId, p.round, p.seed, p.rec.runs());
  setStore(appendRun(store, me, body, hlc(), opponentHead(store, view, me.id)).store);
  go("send", `Run saved: ${body.score} points. Send this token to your opponent.`);
}

function loop(ctx: CanvasRenderingContext2D, p: Playing, now: number): void {
  const draw = ctx as unknown as CanvasLike; // we only ever assign colour strings to fillStyle
  if (play !== p) return;
  p.acc += Math.min(now - (p.last || now), TICK_MS * 5);
  p.last = now;
  while (p.acc >= TICK_MS && p.state.phase === PLAYING) {
    p.acc -= TICK_MS;
    p.state = step(p.state, p.rec.sample());
  }
  drawFrame(draw, p.state);
  if (p.ghost) drawGhost(draw, ghostAt(p.ghost.frames, p.state.tick));
  const status = document.querySelector("[data-testid=play-status]");
  if (status) status.textContent = `Round ${p.round + 1} · tick ${p.state.tick} · score ${p.state.score}${p.ghost ? ` · ghost from round ${p.ghost.round + 1}` : ""}`;
  if (p.state.phase !== PLAYING) return finishRun();
  p.raf = requestAnimationFrame((t) => loop(ctx, p, t));
}

window.addEventListener("keydown", (e) => {
  if (!play || !keyBit(e.code)) return;
  e.preventDefault();
  play.rec.keyDown(e.code);
});
window.addEventListener("keyup", (e) => {
  if (play && keyBit(e.code)) play.rec.keyUp(e.code);
});
window.addEventListener("blur", () => play?.rec.releaseAll());

// ---------- screens ----------

function importBox(): HTMLElement {
  const ta = h("textarea", { "data-testid": "import-text", rows: "3", placeholder: "Paste a token here", spellcheck: "false" });
  return h("div", { class: "box" }, h("h3", {}, "Paste a token"), ta, button("Import", "import", () => doImport(ta.value)));
}

function homeScreen(): HTMLElement {
  const rounds = h("select", { "data-testid": "rounds" });
  for (const n of [1, 2, 3, 5]) rounds.append(h("option", { value: String(n), ...(n === 3 ? { selected: "" } : {}) }, `${n} round${n > 1 ? "s" : ""}`));
  const list = h("div", { class: "box" }, h("h3", {}, "Your matches"));
  const ids = matchIds(store);
  if (!ids.length) list.append(h("p", { class: "dim" }, "None yet."));
  for (const id of ids) list.append(button(`Match ${short(id)}`, `open-${short(id)}`, () => { matchId = id; go("result"); }, "link"));
  return h("div", {}, h("div", { class: "box" }, h("h3", {}, "New match"), rounds, button("Create match", "new-match", () => newMatch(Number(rounds.value)))), importBox(), list);
}

function table(m: ResultModel): HTMLElement {
  const t = h("table", { "data-testid": "scores" }, h("tr", {}, h("th", {}, "Round"), h("th", {}, "You"), h("th", {}, "Them"), h("th", {}, "Flags")));
  for (const r of m.rows) {
    const flags = r.flags.map((f) => `${f.who}: ${f.flag}${f.reason ? ` (${f.reason})` : ""}`).join("; ");
    t.append(h("tr", {}, h("td", {}, String(r.round + 1)), h("td", {}, r.mine === null ? "–" : String(r.mine)), h("td", {}, r.theirs === null ? "–" : String(r.theirs)), h("td", {}, flags)));
  }
  t.append(h("tr", { class: "total" }, h("td", {}, "Total"), h("td", {}, String(m.totals.mine)), h("td", {}, String(m.totals.theirs)), h("td", {})));
  return t;
}

function cheaterPanel(m: ResultModel): HTMLElement {
  const box = h("section", { class: "cheater", "data-testid": "cheater" }, h("h2", {}, "CHEATER"));
  for (const c of m.cheaters) {
    box.append(h("p", {}, `${short(c.author)} signed two different entries at seq ${c.seq}. Both are valid signatures. An honest author never does this.`));
    for (const e of c.entries) {
      const detail = e.round !== undefined ? ` · round ${e.round + 1} · score ${e.score}` : "";
      box.append(h("pre", { "data-testid": "cheater-entry" }, `${e.kind}${detail}\nid ${e.id}\nauthor ${e.author}\nseq ${e.seq}`));
    }
  }
  return box;
}

function resultScreen(): HTMLElement {
  const root = h("div", {});
  if (!matchId) return h("p", {}, "No match yet.");
  let m: ResultModel;
  try {
    m = resultModel(store, matchId, me.id);
  } catch (e) {
    return h("p", {}, e instanceof MatchError ? "That match is not in your store." : "Could not read the match.");
  }
  if (m.cheaters.length) root.append(cheaterPanel(m));
  const n = m.next;
  const status =
    n.kind === "play" ? `Round ${n.round + 1}: your move.`
    : n.kind === "wait" ? `Round ${n.round + 1}: waiting for your opponent's run.`
    : n.kind === "seal" ? "Match finished. Seal it with a counter-signed checkpoint."
    : n.kind === "done" ? "Match finished and sealed by you."
    : "You are watching this match.";
  root.append(h("div", { class: "box" }, h("h3", {}, `Match ${short(m.matchId)}`), h("p", { "data-testid": "status" }, status), table(m)));
  if (m.winner) {
    const w = m.winner === "me" ? "You win" : m.winner === "them" ? "They win" : "Tie";
    root.append(h("p", { class: "winner", "data-testid": "winner" }, `${w}. Seals: you ${m.sealed.mine ? "yes" : "no"}, them ${m.sealed.theirs ? "yes" : "no"}.`));
  }
  const actions = h("div", { class: "row" });
  if (n.kind === "play") actions.append(button(`Play round ${n.round + 1}`, "play", () => startPlay(n.round)));
  if (n.kind === "seal") actions.append(button("Seal match", "seal", seal));
  root.append(actions);
  if (m.evidence.length) {
    const ev = h("div", { class: "box", "data-testid": "evidence" }, h("h3", {}, "Evidence"));
    for (const e of m.evidence) ev.append(h("p", { class: "ev" }, e.text));
    root.append(ev);
  }
  return root;
}

function sendScreen(): HTMLElement {
  const token = exportToken(store, me.id);
  const ta = h("textarea", { "data-testid": "token", readonly: "", rows: "6", spellcheck: "false" });
  ta.value = token;
  const link = tokenLink(location.href, token);
  const copy = button("Copy", "copy", () => {
    ta.select();
    void navigator.clipboard?.writeText(token).catch(() => undefined);
  });
  // A link opens the app and imports the token in one tap, so the opponent skips copy and paste.
  const copyLink = button("Copy link", "copy-link", () => void navigator.clipboard?.writeText(link).catch(() => undefined));
  const row = h("div", { class: "row" }, copy, copyLink);
  if (typeof navigator.share === "function") row.append(button("Share", "share", () => void navigator.share({ title: "Ghost Waves", url: link }).catch(() => undefined)));
  return h("div", {}, h("div", { class: "box" }, h("h3", {}, "Your token"), h("p", { class: "dim" }, `${token.length} characters. It holds every entry you have signed. Send the token or the link by any channel.`), ta, row), importBox());
}

function playScreen(): HTMLElement {
  const p = play!;
  const canvas = h("canvas", { width: String(W * SCALE), height: String(H * SCALE), "data-testid": "canvas" });
  const ctx = canvas.getContext("2d")!;
  ctx.scale(SCALE, SCALE);
  ctx.font = "8px monospace";
  const hold = (label: string, bit: number) => {
    const b = h("button", { type: "button", class: "pad", "data-testid": `pad-${label}` }, label);
    const set = (d: boolean) => () => p.rec.press(bit, d);
    b.addEventListener("pointerdown", set(true));
    for (const ev of ["pointerup", "pointercancel", "pointerleave"]) b.addEventListener(ev, set(false));
    return b;
  };
  requestAnimationFrame((t) => loop(ctx, p, t));
  return h(
    "div", {},
    h("p", { "data-testid": "play-status", class: "dim" }, ""),
    canvas,
    h("div", { class: "row pads" }, hold("◀", LEFT), hold("FIRE", FIRE), hold("▶", RIGHT)),
    button("Finish run", "finish", finishRun),
  );
}

function render(): void {
  const app = document.getElementById("app")!;
  app.replaceChildren();
  const nav = h("nav", {}, button("Home", "nav-home", () => go("home")));
  if (matchId && screen !== "play") nav.append(button("Match", "nav-result", () => go("result")), button("Send / receive", "nav-send", () => go("send")));
  app.append(nav);
  if (notice) app.append(h("p", { class: "notice", "data-testid": "notice" }, notice));
  app.append(screen === "home" ? homeScreen() : screen === "result" ? resultScreen() : screen === "send" ? sendScreen() : playScreen());
}

// Re-open the page on the first stored match, if any.
const known = matchIds(store);
if (known.length) {
  matchId = known[0]!;
  screen = "result";
}
render();

// Opened from a shared link: import its token, then drop the fragment so a reload does not repeat it.
const linked = tokenFromHash(location.hash);
if (linked) {
  history.replaceState(null, "", location.pathname + location.search);
  doImport(linked);
}

// Offline play. Service workers need https or localhost, so this quietly does nothing from file://.
if ("serviceWorker" in navigator && location.protocol !== "file:") void navigator.serviceWorker.register("./sw.js").catch(() => undefined);
