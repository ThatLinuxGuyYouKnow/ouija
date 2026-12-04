import { registerServiceWorker, byId } from "@ouija/transports";
import { emptyStore, type Store } from "@ouija/core";
import { addNote, identityFromSeed, listNotes, offer, receive } from "../notes.js";

const $ = byId;
const KEY = "template.seed";
const LOG = "template.log";

// The seed is this device's secret key. It stays in localStorage and is never sent.
let seedHex = localStorage.getItem(KEY);
if (!seedHex) {
  seedHex = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, "0")).join("");
  localStorage.setItem(KEY, seedHex);
}
const me = identityFromSeed(Uint8Array.from(seedHex.match(/../g)!, (h) => parseInt(h, 16)));

let store: Store = emptyStore();
try {
  const saved = localStorage.getItem(LOG);
  if (saved) store = receive(store, saved).store;
} catch {
  /* a damaged saved log starts empty */
}

function render(): void {
  $("me-key").textContent = me.id.slice(0, 8);
  $("notes").replaceChildren(
    ...listNotes(store).map((n) => {
      const li = document.createElement("li");
      li.textContent = n.text;
      const who = document.createElement("small");
      who.textContent = n.author === me.id ? "you" : n.author.slice(0, 8);
      li.append(who);
      return li;
    }),
  );
  localStorage.setItem(LOG, offer(store));
}

$("note-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const input = $("note") as HTMLInputElement;
  store = addNote(store, me, input.value, Date.now()); // informational clock only
  input.value = "";
  render();
});
$("copy").addEventListener("click", async () => {
  await navigator.clipboard.writeText(offer(store));
  $("status").textContent = "Token copied.";
});
$("import").addEventListener("click", () => {
  try {
    const r = receive(store, ($("paste") as HTMLTextAreaElement).value);
    store = r.store;
    $("status").textContent = `Merged. ${r.rejected.length} refused, ${r.problems.length} problems.`;
    render();
  } catch (err) {
    $("status").textContent = String(err instanceof Error ? err.message : err);
  }
});

render();
registerServiceWorker();
