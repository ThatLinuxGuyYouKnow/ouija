/**
 * Haunt transport UI: two offline modes (SEND / RECEIVE) on one page.
 * No network calls anywhere: file bytes never leave the device except
 * through the animated QR on the send canvas.
 */
import { countHauntFrames, defaultRepair, encodeHauntFile, HauntReceiver, type HauntFile } from "./haunt.js";
import { paintCalibrationQr, QR_STYLES, startHauntSend, type HauntSendHandle, type QrStyle } from "./send.js";
import type { QrCanvas } from "@ouija/transports";
import { addPastedPayloads, startHauntCamera, startHauntCalibration, type HauntCameraHandle } from "./receive.js";
import { CALIBRATION_MESSAGES, type CalibrationState } from "./calibration.js";

const CHUNK_OPTIONS = [240, 320, 420, 512];

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`haunt ui: missing element #${id}`);
  return node as T;
}

function humanBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function showError(box: HTMLElement, e: unknown): void {
  box.textContent = e instanceof Error ? e.message : String(e);
  box.hidden = false;
}

function hideError(box: HTMLElement): void {
  box.hidden = true;
  box.textContent = "";
}

/* ---------------- mode tabs ---------------- */

function initTabs(): void {
  const tabSend = el<HTMLButtonElement>("tab-send");
  const tabReceive = el<HTMLButtonElement>("tab-receive");
  const viewSend = el<HTMLElement>("view-send");
  const viewReceive = el<HTMLElement>("view-receive");
  const show = (which: "send" | "receive") => {
    const send = which === "send";
    viewSend.hidden = !send;
    viewReceive.hidden = send;
    tabSend.classList.toggle("active", send);
    tabReceive.classList.toggle("active", !send);
    tabSend.setAttribute("aria-selected", String(send));
    tabReceive.setAttribute("aria-selected", String(!send));
  };
  tabSend.addEventListener("click", () => show("send"));
  tabReceive.addEventListener("click", () => show("receive"));
}

/* Adapt the real <canvas> to the skeleton's minimal QrCanvas shape
 * (its CanvasLike narrows fillStyle to string; the DOM type is wider). */
function asQrCanvas(c: HTMLCanvasElement): QrCanvas {
  return {
    width: c.width,
    height: c.height,
    getContext(_kind: "2d") {
      const ctx = c.getContext("2d");
      if (!ctx) return null;
      return {
        get fillStyle(): string {
          return String(ctx.fillStyle);
        },
        set fillStyle(v: string) {
          ctx.fillStyle = v;
        },
        fillRect: (x: number, y: number, w: number, h: number): void => {
          ctx.fillRect(x, y, w, h);
        },
      };
    },
  };
}

/* ---------------- SEND ---------------- */

function initSend(): void {
  const fileInput = el<HTMLInputElement>("file-input");
  const meta = el<HTMLElement>("send-meta");
  const chunkSel = el<HTMLSelectElement>("chunk-size");
  const speedSel = el<HTMLSelectElement>("speed");
  const styleSel = el<HTMLSelectElement>("qr-style");
  const canvas = el<HTMLCanvasElement>("send-canvas");
  const spell = el<HTMLElement>("send-spell");
  const bar = el<HTMLElement>("send-progress");
  const btnPlay = el<HTMLButtonElement>("send-play");
  const btnPrev = el<HTMLButtonElement>("send-prev");
  const btnNext = el<HTMLButtonElement>("send-next");
  const errBox = el<HTMLElement>("send-error");
  const pasteOut = el<HTMLTextAreaElement>("send-payloads");

  for (const n of CHUNK_OPTIONS) {
    const o = document.createElement("option");
    o.value = String(n);
    o.textContent =
      n === 240 ? "240 (biggest modules)" : n === 320 ? "320 (reliable — start here)" : n === 420 ? "420 (balanced)" : "512 (dense, needs a steady hand)";
    if (n === 320) o.selected = true;
    chunkSel.appendChild(o);
  }

  let handle: HauntSendHandle | null = null;
  let payloads: string[] = [];
  let paused = false;

  const paintBar = (i: number, total: number) => {
    spell.textContent = `SPELL ${i + 1} / ${total}`;
    bar.style.width = `${((i + 1) / total) * 100}%`;
  };

  const startLoop = () => {
    handle?.stop();
    handle = null;
    if (payloads.length === 0) return;
    const intervalMs = Number(speedSel.value);
    handle = startHauntSend(asQrCanvas(canvas), payloads, { intervalMs, style: QR_STYLES.find((s) => s === styleSel.value) as QrStyle | undefined, onFrame: paintBar });
    paused = false;
    btnPlay.textContent = "Pause haunting";
  };

  const loadFile = async (f: File) => {
    hideError(errBox);
    try {
      const buf = await f.arrayBuffer();
      const file: HauntFile = { name: f.name, mime: f.type, bytes: new Uint8Array(buf) };
      const chunk = Number(chunkSel.value);
      const frames = countHauntFrames(file, chunk);
      const repair = defaultRepair(frames);
      payloads = encodeHauntFile(file, chunk, undefined, repair);
      // A receiver needs about `frames` spells in total, whatever it misses, so that is the transfer time.
      const loopSec = ((frames * Number(speedSel.value)) / 1000).toFixed(1);
      meta.textContent =
        `${file.name} · ${file.mime || "unknown type"} · ${humanBytes(file.bytes.length)} → ` +
        `${frames} QR spell${frames === 1 ? "" : "s"} (+${repair} repair) · ~${loopSec}s to catch`;
      pasteOut.value = payloads.join("\n");
      startLoop();
    } catch (e) {
      payloads = [];
      pasteOut.value = "";
      meta.textContent = "No file loaded.";
      showError(errBox, e);
    }
  };

  fileInput.addEventListener("change", () => {
    const f = fileInput.files?.[0];
    if (f) void loadFile(f);
  });
  chunkSel.addEventListener("change", () => {
    const f = fileInput.files?.[0];
    if (f) void loadFile(f);
  });
  speedSel.addEventListener("change", startLoop);
  styleSel.addEventListener("change", startLoop);
  btnPlay.addEventListener("click", () => {
    if (!handle) return;
    paused = !paused;
    if (paused) {
      handle.pause();
      btnPlay.textContent = "Resume haunting";
    } else {
      handle.resume();
      btnPlay.textContent = "Pause haunting";
    }
  });
  btnPrev.addEventListener("click", () => handle?.stepPrev());
  btnNext.addEventListener("click", () => handle?.stepNext());

  // Calibration: hold the static starting spell while the receiver trains.
  el<HTMLButtonElement>("send-calib").addEventListener("click", () => {
    hideError(errBox);
    handle?.stop();
    handle = null;
    try {
      paintCalibrationQr(asQrCanvas(canvas));
      spell.textContent = "CALIBRATION SPELL — hold still until the receiver says LOCKED";
      bar.style.width = "100%";
      meta.textContent = "Calibration spell held. Receiver: run Calibrate until LOCKED, then start the loop here.";
    } catch (e) {
      showError(errBox, e);
    }
  });
  el<HTMLButtonElement>("send-start-loop").addEventListener("click", () => {
    if (payloads.length === 0) {
      showError(errBox, new Error("Pick a file first, then start the haunting loop."));
      return;
    }
    hideError(errBox);
    startLoop();
  });
}

/* ---------------- RECEIVE ---------------- */

function renderPreview(box: HTMLElement, file: HauntFile): void {
  box.innerHTML = "";
  const url = URL.createObjectURL(new Blob([file.bytes as BlobPart], { type: file.mime || "application/octet-stream" }));
  box.dataset["url"] = url;
  let node: HTMLElement;
  if (file.mime.startsWith("image/")) {
    const img = document.createElement("img");
    img.src = url;
    img.alt = file.name;
    node = img;
  } else if (file.mime.startsWith("audio/")) {
    const a = document.createElement("audio");
    a.src = url;
    a.controls = true;
    node = a;
  } else if (file.mime.startsWith("video/")) {
    const v = document.createElement("video");
    v.src = url;
    v.controls = true;
    v.setAttribute("playsinline", "true");
    node = v;
  } else {
    const p = document.createElement("p");
    p.textContent = "No inline preview for this file type — use Download below.";
    node = p;
  }
  box.appendChild(node);
}

function initReceive(): void {
  const video = el<HTMLVideoElement>("cam-video");
  const scratch = el<HTMLCanvasElement>("cam-scratch");
  const btnStart = el<HTMLButtonElement>("cam-start");
  const btnStop = el<HTMLButtonElement>("cam-stop");
  const status = el<HTMLElement>("cam-status");
  const bar = el<HTMLElement>("recv-progress");
  const spell = el<HTMLElement>("recv-spell");
  const pasteBox = el<HTMLTextAreaElement>("paste-box");
  const btnAdd = el<HTMLButtonElement>("paste-add");
  const resultName = el<HTMLElement>("result-name");
  const resultMeta = el<HTMLElement>("result-meta");
  const preview = el<HTMLElement>("result-preview");
  const download = el<HTMLAnchorElement>("result-download");
  const errBox = el<HTMLElement>("recv-error");

  const receiver = new HauntReceiver();
  let cam: HauntCameraHandle | null = null;

  const paintProgress = (received: number, total: number) => {
    spell.textContent = `CAUGHT ${received} / ${total} SPELLS`;
    bar.style.width = `${(received / total) * 100}%`;
  };

  const onFile = (file: HauntFile) => {
    hideError(errBox);
    const old = preview.dataset["url"];
    if (old) URL.revokeObjectURL(old);
    resultName.textContent = file.name;
    resultMeta.textContent = `${file.mime || "unknown type"} · ${humanBytes(file.bytes.length)}`;
    renderPreview(preview, file);
    const url = preview.dataset["url"] as string;
    download.href = url;
    download.download = file.name;
    download.hidden = false;
    status.textContent = "Spirit captured. It loops no more.";
    spell.textContent = "CAUGHT THEM ALL";
    bar.style.width = "100%";
  };

  const events = {
    onFile,
    onProgress: paintProgress,
    onError: (e: unknown) => showError(errBox, e),
  };

  /* ---- calibration: train the eye on the sender's starting spell ---- */
  const calibGuide = el<HTMLElement>("calib-guide");
  const calibBar = el<HTMLElement>("calib-progress");
  const calibStats = el<HTMLElement>("calib-stats");
  const btnCalib = el<HTMLButtonElement>("calib-start");
  const btnCatch = el<HTMLButtonElement>("calib-catch");
  let calib: HauntCameraHandle | null = null;
  let calibrated = false;

  const paintCalibration = (s: CalibrationState) => {
    calibGuide.textContent = CALIBRATION_MESSAGES[s.guidance];
    calibGuide.classList.toggle("locked", s.locked);
    calibBar.style.width = `${(s.streak / s.hitsNeeded) * 100}%`;
    calibStats.textContent =
      `Training ${Math.min(s.streak, s.hitsNeeded)} / ${s.hitsNeeded} · decoded ${s.hits}/${s.attempts} polls` +
      (s.fillRatio > 0 ? ` · spell fills ${Math.round(s.fillRatio * 100)}% of frame width` : "");
    if (s.locked && !calibrated) {
      calibrated = true;
      btnCatch.disabled = false;
    }
  };

  const stopAllCameras = () => {
    calib?.stop();
    calib = null;
    cam?.stop();
    cam = null;
    btnStart.disabled = false;
    btnStop.disabled = true;
    btnCalib.disabled = false;
  };

  btnCalib.addEventListener("click", () => {
    hideError(errBox);
    stopAllCameras();
    calibrated = false;
    btnCatch.disabled = true;
    calibGuide.textContent = "Opening the spirit eye for calibration…";
    startHauntCalibration(video, scratch, {
      onState: paintCalibration,
      onError: (e: unknown) => showError(errBox, e),
    })
      .then((h) => {
        calib = h;
        btnCalib.disabled = true;
        btnStart.disabled = true;
        btnStop.disabled = false;
        status.textContent = "Calibrating — sender must hold the CALIBRATION SPELL (Send tab → Show calibration spell).";
      })
      .catch((e: unknown) => {
        showError(errBox, e);
        status.textContent = "Camera failed — paste mode below still works fully offline.";
      });
  });

  btnCatch.addEventListener("click", () => {
    // Eye is trained: swap calibration for catching on the same video feed.
    stopAllCameras();
    btnStart.click();
  });

  btnStart.addEventListener("click", () => {
    hideError(errBox);
    calib?.stop();
    calib = null;
    btnCalib.disabled = false;
    status.textContent = "Opening the spirit eye…";
    startHauntCamera(video, scratch, { ...events, onProgress: paintProgress }, { receiver })
      .then((h) => {
        cam = h;
        btnStart.disabled = true;
        btnStop.disabled = false;
        status.textContent = calibrated
          ? "Eye trained — catching spells. Any order works; duplicates are fine, the loop repeats."
          : "Watching for haunted QR… (tip: calibrate first for far fewer misses)";
      })
      .catch((e: unknown) => {
        showError(errBox, e);
        status.textContent = "Camera failed — paste mode below still works fully offline.";
      });
  });
  btnStop.addEventListener("click", () => {
    stopAllCameras();
    status.textContent = "Eye closed.";
  });

  el<HTMLButtonElement>("paste-add").addEventListener("click", () => {
    hideError(errBox);
    try {
      addPastedPayloads(pasteBox.value, receiver, events);
    } catch (e) {
      showError(errBox, e);
    }
  });
  el<HTMLButtonElement>("paste-clear").addEventListener("click", () => {
    pasteBox.value = "";
    receiver.reset();
    spell.textContent = "CAUGHT 0 SPELLS";
    bar.style.width = "0%";
  });
  void btnAdd;
}

document.addEventListener("DOMContentLoaded", () => {
  initTabs();
  initSend();
  initReceive();
  initServiceWorker();
});

/* ---------------- Service worker: no-reinstall updates ----------------
 * Registers ./sw.js so the app is installable and works from cache, while
 * updates flow automatically: the SW precaches versioned assets, the shell
 * (index.html) is network-first, and the JS bundle filename is
 * content-hashed — so a fresh release is picked up on the next visit.
 * `controllerchange` fires when a new worker takes over; the banner offers
 * a one-tap reload. The user never deletes/reinstalls anything.
 */
function initServiceWorker(): void {
  if (!("serviceWorker" in navigator)) return;
  const banner = el<HTMLElement>("update-banner");
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (hadController) banner.hidden = false;
  });
  el<HTMLButtonElement>("update-reload").addEventListener("click", () => {
    window.location.reload();
  });
  navigator.serviceWorker
    .register("./sw.js")
    .then((reg) => {
      const check = () => {
        reg.update().catch(() => {
          /* offline — the cached shell keeps working; check again later */
        });
      };
      document.addEventListener("visibilitychange", () => {
        if (!document.hidden) check();
      });
      setInterval(check, 15 * 60 * 1000);
      check();
    })
    .catch(() => {
      /* SW unavailable (e.g. file://) — the app is still fully usable offline. */
    });
}
