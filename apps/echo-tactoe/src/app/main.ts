import { AcousticTransport } from "@ouija/transports";
import { Session, type GameView } from "../session.js";
import { openAudio, type AudioDevice } from "./audio.js";

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const board = $("board");
const status = $("status");
const meter = $<HTMLElement>("meter");
const log = $("log");
const cells = Array.from({ length: 9 }, (_, i) => {
  const b = document.createElement("button");
  b.className = "cell";
  b.setAttribute("aria-label", `cell ${i + 1}`);
  b.addEventListener("click", () => session?.play(i));
  board.appendChild(b);
  return b;
});

let session: Session | null = null;
let audio: AudioDevice | null = null;

function say(text: string): void {
  const li = document.createElement("li");
  li.textContent = text;
  log.prepend(li);
  while (log.children.length > 8) log.lastElementChild?.remove();
}

function describe(v: GameView): string {
  if (v.error) return v.error;
  switch (v.phase) {
    case "idle": return "Choose Host or Join. Put the two phones near each other.";
    case "inviting": return "Calling out… the other phone should press Join.";
    case "listening": return "Listening for the host’s call…";
    case "over":
      return v.outcome === "draw" ? "Draw." : v.outcome === v.me ? "You win!" : "You lose.";
    default:
      if (v.unconfirmed) return "Sending your move… waiting to be heard.";
      return v.turn === v.me ? `Your turn (${v.me}).` : `Listening for ${v.turn}’s move…`;
  }
}

function render(v: GameView): void {
  cells.forEach((c, i) => {
    c.textContent = v.board[i] ?? "";
    c.dataset.mark = v.board[i] ?? "";
    c.classList.toggle("win", v.line?.includes(i) ?? false);
    c.disabled = v.phase !== "playing" || v.turn !== v.me || v.unconfirmed || v.board[i] !== null;
  });
  status.textContent = describe(v);
  $("rematch").hidden = !(v.phase === "over" && v.me === "X");
}

async function start(role: "host" | "join"): Promise<void> {
  try {
    if (!audio) audio = await openAudio();
  } catch (e) {
    status.textContent = e instanceof Error ? e.message : String(e);
    return;
  }
  if (!session) {
    session = new Session(new AcousticTransport(audio), {
      newGameId: () => 1 + Math.floor(Math.random() * 255),
      retryMs: 3500,
      maxRetries: 6,
    });
    session.onChange((v) => {
      render(v);
      if (v.lastHeard) say(v.lastHeard);
    });
  }
  if (role === "host") session.host();
  else session.join();
  $("setup").hidden = true;
  $("game").hidden = false;
}

$("host").addEventListener("click", () => void start("host"));
$("join").addEventListener("click", () => void start("join"));
$("rematch").addEventListener("click", () => session?.host());
$<HTMLInputElement>("volume").addEventListener("input", (e) => audio?.setVolume(Number((e.target as HTMLInputElement).value)));
setInterval(() => {
  meter.style.width = `${Math.min(100, Math.round((audio?.level() ?? 0) * 200))}%`;
}, 100);

if ("serviceWorker" in navigator && location.protocol !== "file:") {
  navigator.serviceWorker.register("./sw.js").catch(() => {});
}
render({ phase: "idle", me: null, board: Array(9).fill(null), turn: "X", outcome: null, line: null, unconfirmed: false, error: null, lastHeard: null });
