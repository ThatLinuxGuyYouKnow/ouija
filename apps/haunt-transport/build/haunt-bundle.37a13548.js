"use strict";
(() => {
  // ../../packages/core/src/encoding.ts
  var enc = new TextEncoder();
  var dec = new TextDecoder("utf-8", { fatal: true });

  // ../../packages/sync/src/message.ts
  var PROTOCOL_VERSION = 1;

  // ../../packages/sync/src/frame.ts
  function frame(blob, maxPayload, msgId) {
    if (maxPayload < 1) throw new RangeError("maxPayload must be at least 1");
    const total = Math.max(1, Math.ceil(blob.length / maxPayload));
    const frames = [];
    for (let index = 0; index < total; index++) {
      const start = index * maxPayload;
      frames.push({ msgId, index, total, payload: blob.slice(start, start + maxPayload) });
    }
    return frames;
  }
  var FrameError = class extends RangeError {
    constructor(message) {
      super(message);
      this.name = "FrameError";
    }
  };
  var Reassembler = class {
    pending = /* @__PURE__ */ new Map();
    totals = /* @__PURE__ */ new Map();
    add(f) {
      if (!Number.isInteger(f.total) || f.total < 1) throw new FrameError("Frame.total must be a positive integer");
      if (!Number.isInteger(f.index) || f.index < 0 || f.index >= f.total) {
        throw new FrameError("Frame.index must be in [0, total)");
      }
      const knownTotal = this.totals.get(f.msgId);
      if (knownTotal !== void 0 && knownTotal !== f.total) {
        throw new FrameError(`frame for msgId ${JSON.stringify(f.msgId)} disagrees on total: had ${knownTotal}, got ${f.total}`);
      }
      this.totals.set(f.msgId, f.total);
      let parts = this.pending.get(f.msgId);
      if (!parts) {
        parts = /* @__PURE__ */ new Map();
        this.pending.set(f.msgId, parts);
      }
      parts.set(f.index, f.payload);
      if (parts.size < f.total) return null;
      const chunks = [];
      for (let i = 0; i < f.total; i++) {
        const chunk = parts.get(i);
        if (!chunk) return null;
        chunks.push(chunk);
      }
      this.pending.delete(f.msgId);
      this.totals.delete(f.msgId);
      const length = chunks.reduce((n, c) => n + c.length, 0);
      const out = new Uint8Array(length);
      let offset = 0;
      for (const chunk of chunks) {
        out.set(chunk, offset);
        offset += chunk.length;
      }
      return out;
    }
  };

  // ../../packages/sync/src/base64url.ts
  var CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  var CHAR_INDEX = new Map(Array.from(CHARS, (c, i) => [c, i]));
  function toBase64Url(bytes) {
    let out = "";
    for (let i = 0; i < bytes.length; i += 3) {
      const b0 = bytes[i];
      const b1 = bytes[i + 1];
      const b2 = bytes[i + 2];
      out += CHARS[b0 >> 2];
      out += CHARS[(b0 & 3) << 4 | (b1 ?? 0) >> 4];
      if (b1 !== void 0) out += CHARS[(b1 & 15) << 2 | (b2 ?? 0) >> 6];
      if (b2 !== void 0) out += CHARS[b2 & 63];
    }
    return out;
  }
  function fromBase64Url(text) {
    const clean = text.replace(/=+$/, "");
    const out = [];
    let buffer = 0;
    let bits = 0;
    for (const ch of clean) {
      const value = CHAR_INDEX.get(ch);
      if (value === void 0) throw new Error(`invalid base64url character: ${JSON.stringify(ch)}`);
      buffer = buffer << 6 | value;
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        out.push(buffer >> bits & 255);
      }
    }
    return Uint8Array.from(out);
  }

  // ../../packages/sync/src/crc32.ts
  var TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 3988292384 ^ c >>> 1 : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();
  function crc32(bytes) {
    let crc = 4294967295;
    for (const b of bytes) crc = TABLE[(crc ^ b) & 255] ^ crc >>> 8;
    return (crc ^ 4294967295) >>> 0;
  }
  function crc32Hex(bytes) {
    return crc32(bytes).toString(16).padStart(8, "0");
  }

  // ../../packages/sync/src/token.ts
  var TOKEN_PREFIX = `OUIJA${PROTOCOL_VERSION}`;

  // ../../packages/transports/src/qr.ts
  var QR_PREFIX = "OUIJA-QR";
  var QrPayloadError = class extends Error {
    constructor(message, options) {
      super(message, options);
      this.name = "QrPayloadError";
    }
  };
  function framesToQrPayloads(frames) {
    return frames.map((f) => {
      const body = `${QR_PREFIX}.${f.msgId}.${f.index}.${f.total}.${toBase64Url(f.payload)}`;
      return `${body}.${crc32Hex(new TextEncoder().encode(body))}`;
    });
  }
  function qrPayloadToFrame(payload) {
    const lastDot = payload.lastIndexOf(".");
    if (lastDot === -1) throw new QrPayloadError("malformed QR payload: no checksum separator found");
    const body = payload.slice(0, lastDot);
    const checksum = payload.slice(lastDot + 1);
    let expectedChecksum;
    try {
      expectedChecksum = crc32Hex(new TextEncoder().encode(body));
    } catch (cause) {
      throw new QrPayloadError("could not checksum payload", { cause });
    }
    if (checksum !== expectedChecksum) {
      throw new QrPayloadError("checksum mismatch: QR scan is corrupted or misread");
    }
    const parts = body.split(".");
    if (parts.length < 5) {
      throw new QrPayloadError(`malformed QR payload: expected at least 5 dot-separated header parts, got ${parts.length}`);
    }
    const prefix = parts[0];
    const payloadText = parts.at(-1);
    const totalText = parts.at(-2);
    const indexText = parts.at(-3);
    const msgId = parts.slice(1, -3).join(".");
    if (prefix !== QR_PREFIX) throw new QrPayloadError(`unrecognized QR payload prefix: ${JSON.stringify(prefix)}`);
    const index = Number(indexText);
    const total = Number(totalText);
    if (!Number.isInteger(index) || !Number.isInteger(total)) {
      throw new QrPayloadError("QR payload index/total must be integers");
    }
    let bytes;
    try {
      bytes = fromBase64Url(payloadText);
    } catch (cause) {
      throw new QrPayloadError("invalid base64url QR payload", { cause });
    }
    return { msgId, index, total, payload: bytes };
  }

  // src/haunt.ts
  var HauntError = class extends Error {
    constructor(message, options) {
      super(message, options);
      this.name = "HauntError";
    }
  };
  var HAUNT_MAGIC = "HAUNT1";
  var MAGIC_BYTES = new TextEncoder().encode(HAUNT_MAGIC);
  var MAX_HAUNT_BYTES = 2e5;
  var MIN_PAYLOAD_BYTES = 16;
  function newMsgId() {
    try {
      const c = globalThis.crypto;
      if (c && typeof c.randomUUID === "function") return c.randomUUID();
    } catch {
    }
    const hex = "0123456789abcdef";
    let out = "";
    for (let i = 0; i < 32; i++) out += hex[Math.floor(Math.random() * 16)];
    return `${out.slice(0, 8)}-${out.slice(8, 12)}-${out.slice(12, 16)}-${out.slice(16, 20)}-${out.slice(20)}`;
  }
  function packHauntFile(file) {
    if (file.name.length === 0) throw new HauntError("file name must not be empty");
    if (file.name.length > 255) throw new HauntError("file name too long (max 255 chars)");
    if (file.mime.length > 128) throw new HauntError("mime type too long (max 128 chars)");
    if (file.bytes.length > MAX_HAUNT_BYTES) {
      throw new HauntError(`file too large for animated QR (${file.bytes.length} bytes > ${MAX_HAUNT_BYTES})`);
    }
    const header = JSON.stringify({ n: file.name, t: file.mime });
    const headerBytes = new TextEncoder().encode(header);
    const out = new Uint8Array(MAGIC_BYTES.length + 4 + headerBytes.length + file.bytes.length);
    out.set(MAGIC_BYTES, 0);
    const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
    view.setUint32(MAGIC_BYTES.length, headerBytes.length, false);
    out.set(headerBytes, MAGIC_BYTES.length + 4);
    out.set(file.bytes, MAGIC_BYTES.length + 4 + headerBytes.length);
    return out;
  }
  function unpackHauntFile(blob) {
    if (blob.length < MAGIC_BYTES.length + 4) throw new HauntError("blob too short to be a haunt file");
    for (let i = 0; i < MAGIC_BYTES.length; i++) {
      if (blob[i] !== MAGIC_BYTES[i]) throw new HauntError("not a haunt file (bad magic)");
    }
    const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
    const headerLen = view.getUint32(MAGIC_BYTES.length, false);
    if (headerLen > 1024) throw new HauntError("haunt header implausibly large");
    const headerStart = MAGIC_BYTES.length + 4;
    if (blob.length < headerStart + headerLen) throw new HauntError("haunt blob truncated in header");
    let header;
    try {
      header = JSON.parse(new TextDecoder().decode(blob.slice(headerStart, headerStart + headerLen)));
    } catch (cause) {
      throw new HauntError("haunt header is not valid JSON", { cause });
    }
    if (typeof header !== "object" || header === null) throw new HauntError("haunt header must be an object");
    const n = header.n;
    const t = header.t;
    if (typeof n !== "string" || n.length === 0 || n.length > 255) throw new HauntError("haunt header has a bad file name");
    if (typeof t !== "string" || t.length > 128) throw new HauntError("haunt header has a bad mime type");
    return { name: n, mime: t, bytes: blob.slice(headerStart + headerLen) };
  }
  function encodeHauntFile(file, maxPayloadBytes, msgId) {
    if (!Number.isInteger(maxPayloadBytes) || maxPayloadBytes < MIN_PAYLOAD_BYTES) {
      throw new HauntError(`maxPayloadBytes must be an integer >= ${MIN_PAYLOAD_BYTES}`);
    }
    const id = msgId ?? newMsgId();
    const frames = frame(packHauntFile(file), maxPayloadBytes, id);
    return framesToQrPayloads(frames);
  }
  function countHauntFrames(file, maxPayloadBytes) {
    return Math.max(1, Math.ceil(packHauntFile(file).length / maxPayloadBytes));
  }
  var HauntReceiver = class {
    re = new Reassembler();
    seen = /* @__PURE__ */ new Map();
    addPayload(text) {
      let f;
      try {
        f = qrPayloadToFrame(text);
      } catch (e) {
        if (e instanceof QrPayloadError) return null;
        throw e;
      }
      const blob = this.re.add(f);
      if (blob === null) {
        let rec = this.seen.get(f.msgId);
        if (!rec) {
          rec = { total: f.total, idx: /* @__PURE__ */ new Set() };
          this.seen.set(f.msgId, rec);
        }
        rec.idx.add(f.index);
        return null;
      }
      this.seen.delete(f.msgId);
      return unpackHauntFile(blob);
    }
    /** Best-effort progress of the most complete in-flight transfer, or null when idle. */
    progress() {
      let best = null;
      for (const [msgId, rec] of this.seen) {
        const cand = { msgId, received: rec.idx.size, total: rec.total };
        if (!best || cand.received / cand.total > best.received / best.total) best = cand;
      }
      return best;
    }
    reset() {
      this.re = new Reassembler();
      this.seen.clear();
    }
  };

  // src/qr-matrix.ts
  function globalFactory() {
    const g = globalThis;
    return typeof g.qrcode === "function" ? g.qrcode : null;
  }
  function encodeQrMatrix(text, factory) {
    const make = factory ?? globalFactory();
    if (!make) throw new Error("qr-matrix: qrcode library not loaded (vendor/qrcode.js must load before the bundle)");
    const qr = make(0, "M");
    qr.addData(text);
    qr.make();
    const n = qr.getModuleCount();
    const matrix = [];
    for (let r = 0; r < n; r++) {
      const row = [];
      for (let c = 0; c < n; c++) row.push(qr.isDark(r, c));
      matrix.push(row);
    }
    return matrix;
  }

  // src/calibration.ts
  var CALIBRATION_PAYLOAD = "HAUNT-CALIBRATION-1";
  var CALIBRATION_HITS_NEEDED = 5;
  var TOO_FAR_BELOW = 0.35;
  var TOO_CLOSE_ABOVE = 0.92;
  var OFF_CENTER_ABOVE = 0.16;
  function judgeCalibrationHit(corners, frameWidth, frameHeight) {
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
  var CALIBRATION_MESSAGES = {
    NO_CODE: "No spell seen \u2014 aim at the sender's calibration spell, raise screen brightness, avoid glare.",
    TOO_FAR: "Spell too small \u2014 move the camera closer, or make the sender's spell bigger.",
    TOO_CLOSE: "Spell overflows the eye \u2014 back up a little.",
    OFF_CENTER: "Centre the spell inside the target box.",
    HOLD_STEADY: "Good \u2014 hold steady\u2026 training the spirit eye.",
    LOCKED: "LOCKED \u2014 camera trained. Now start the haunting loop on the sender, then tap Start catching."
  };
  var CalibrationTracker = class {
    streak = 0;
    attempts = 0;
    hits = 0;
    last = {
      guidance: "NO_CODE",
      streak: 0,
      hitsNeeded: CALIBRATION_HITS_NEEDED,
      locked: false,
      fillRatio: 0,
      centerOffset: 0,
      attempts: 0,
      hits: 0
    };
    observe(data, corners, frameWidth, frameHeight) {
      this.attempts++;
      if (data === null) {
        this.streak = 0;
        this.last = { ...this.last, guidance: "NO_CODE", streak: 0, locked: false, attempts: this.attempts, hits: this.hits };
        return this.last;
      }
      this.hits++;
      if (data !== CALIBRATION_PAYLOAD) {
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
        hits: this.hits
      };
      return this.last;
    }
    state() {
      return this.last;
    }
    reset() {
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
        hits: 0
      };
    }
  };

  // src/send.ts
  function paintCalibrationQr(canvas) {
    paintHauntQr(canvas, encodeQrMatrix(CALIBRATION_PAYLOAD));
  }
  var HAUNT_QUIET_MODULES = 4;
  function paintHauntQr(canvas, matrix) {
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("haunt send: canvas 2D context unavailable");
    const n = matrix.length;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    if (n === 0) return;
    const span = n + HAUNT_QUIET_MODULES * 2;
    const cell = Math.max(1, Math.floor(Math.min(canvas.width, canvas.height) / span));
    const total = cell * span;
    const ox = Math.floor((canvas.width - total) / 2) + HAUNT_QUIET_MODULES * cell;
    const oy = Math.floor((canvas.height - total) / 2) + HAUNT_QUIET_MODULES * cell;
    ctx.fillStyle = "#000";
    for (let y = 0; y < n; y++) {
      const row = matrix[y];
      for (let x = 0; x < row.length; x++) {
        if (row[x]) ctx.fillRect(ox + x * cell, oy + y * cell, cell, cell);
      }
    }
  }
  function startHauntSend(canvas, payloads, options, setIntervalFn = setInterval, clearIntervalFn = clearInterval) {
    if (payloads.length === 0) throw new Error("haunt send: nothing to send (empty payload list)");
    const intervalMs = options?.intervalMs ?? 250;
    const onFrame = options?.onFrame;
    let i = 0;
    let timer = null;
    const paint = () => {
      paintHauntQr(canvas, encodeQrMatrix(payloads[i % payloads.length]));
      onFrame?.(i % payloads.length, payloads.length);
    };
    const tick = () => {
      i = (i + 1) % payloads.length;
      paint();
    };
    paint();
    timer = setIntervalFn(tick, intervalMs);
    return {
      total: payloads.length,
      stop: () => {
        if (timer !== null) clearIntervalFn(timer);
        timer = null;
      },
      pause: () => {
        if (timer !== null) clearIntervalFn(timer);
        timer = null;
      },
      resume: () => {
        if (timer !== null) return;
        timer = setIntervalFn(tick, intervalMs);
      },
      stepNext: () => tick(),
      stepPrev: () => {
        i = (i - 1 + payloads.length) % payloads.length;
        paint();
      }
    };
  }

  // src/receive.ts
  function globalJsQr() {
    const g = globalThis;
    return typeof g.jsQR === "function" ? g.jsQR : null;
  }
  var DECODE_OPTIONS = { inversionAttempts: "attemptBoth" };
  var SCAN_MAX_DIM = 640;
  function computeFrameCrop(width, height, maxDim = SCAN_MAX_DIM) {
    const side = Math.min(width, height);
    const sx = Math.floor((width - side) / 2);
    const sy = Math.floor((height - side) / 2);
    const scale = side > maxDim ? maxDim / side : 1;
    const out = Math.max(1, Math.round(side * scale));
    return { sx, sy, sw: side, sh: side, outW: out, outH: out };
  }
  function scanPixels(pixels, width, height, receiver, decode2) {
    const fn = decode2 ?? globalJsQr();
    if (!fn) throw new Error("haunt receive: jsQR library not loaded (vendor/jsQR.js must load before the bundle)");
    let hit;
    try {
      hit = fn(pixels, width, height, DECODE_OPTIONS);
    } catch {
      return null;
    }
    if (!hit) return null;
    return receiver.addPayload(hit.data);
  }
  function scanCalibrationPixels(pixels, width, height, tracker, decode2) {
    const fn = decode2 ?? globalJsQr();
    if (!fn) throw new Error("haunt receive: jsQR library not loaded (vendor/jsQR.js must load before the bundle)");
    let hit = null;
    try {
      hit = fn(pixels, width, height, DECODE_OPTIONS);
    } catch {
      hit = null;
    }
    return tracker.observe(hit?.data ?? null, hit?.location, width, height);
  }
  async function openCameraSession(video, scratch, facingMode) {
    if (!("mediaDevices" in navigator) || !navigator.mediaDevices?.getUserMedia) {
      throw new Error("camera unavailable: this browser/context exposes no getUserMedia (try localhost, or paste mode below)");
    }
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode, width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false
    });
    video.setAttribute("playsinline", "true");
    video.srcObject = stream;
    await video.play();
    const ctx = scratch.getContext("2d", { willReadFrequently: true });
    if (!ctx) {
      stream.getTracks().forEach((t) => t.stop());
      throw new Error("haunt receive: 2d canvas context unavailable");
    }
    return {
      stream,
      ctx,
      grab() {
        const w = video.videoWidth;
        const h = video.videoHeight;
        if (w <= 0 || h <= 0) return null;
        const crop = computeFrameCrop(w, h);
        if (scratch.width !== crop.outW || scratch.height !== crop.outH) {
          scratch.width = crop.outW;
          scratch.height = crop.outH;
        }
        ctx.drawImage(video, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, crop.outW, crop.outH);
        const img = ctx.getImageData(0, 0, crop.outW, crop.outH);
        return { data: img.data, width: crop.outW, height: crop.outH };
      },
      stop() {
        stream.getTracks().forEach((t) => t.stop());
        video.srcObject = null;
      }
    };
  }
  async function startHauntCamera(video, scratch, events, options) {
    const pollMs = options?.pollMs ?? 100;
    const session = await openCameraSession(video, scratch, options?.facingMode ?? "environment");
    const receiver = options?.receiver ?? new HauntReceiver();
    let stopped = false;
    const poll = () => {
      if (stopped) return;
      try {
        const frame2 = session.grab();
        if (!frame2) return;
        const file = scanPixels(frame2.data, frame2.width, frame2.height, receiver);
        if (file) {
          events.onFile(file);
          receiver.reset();
        } else {
          const p = receiver.progress();
          if (p) events.onProgress?.(p.received, p.total);
        }
      } catch (e) {
        events.onError?.(e);
      }
    };
    const timer = setInterval(poll, pollMs);
    return {
      stop: () => {
        stopped = true;
        clearInterval(timer);
        session.stop();
      }
    };
  }
  async function startHauntCalibration(video, scratch, events, options) {
    const pollMs = options?.pollMs ?? 100;
    const session = await openCameraSession(video, scratch, options?.facingMode ?? "environment");
    const tracker = new CalibrationTracker();
    let stopped = false;
    const poll = () => {
      if (stopped) return;
      try {
        const frame2 = session.grab();
        if (!frame2) return;
        events.onState(scanCalibrationPixels(frame2.data, frame2.width, frame2.height, tracker));
      } catch (e) {
        events.onError?.(e);
      }
    };
    const timer = setInterval(poll, pollMs);
    events.onState(tracker.state());
    return {
      stop: () => {
        stopped = true;
        clearInterval(timer);
        session.stop();
      }
    };
  }
  function addPastedPayloads(text, receiver, events) {
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 0);
    if (lines.length === 0) throw new Error("paste box is empty");
    let done = null;
    try {
      for (const line of lines) {
        const file = receiver.addPayload(line);
        if (file) {
          done = file;
          receiver.reset();
          break;
        }
      }
    } catch (e) {
      events.onError?.(e);
      throw e;
    }
    const p = receiver.progress();
    if (p) events.onProgress?.(p.received, p.total);
    if (done) events.onFile(done);
    return done;
  }

  // src/main.ts
  var CHUNK_OPTIONS = [320, 512, 768];
  function el(id) {
    const node = document.getElementById(id);
    if (!node) throw new Error(`haunt ui: missing element #${id}`);
    return node;
  }
  function humanBytes(n) {
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  }
  function showError(box, e) {
    box.textContent = e instanceof Error ? e.message : String(e);
    box.hidden = false;
  }
  function hideError(box) {
    box.hidden = true;
    box.textContent = "";
  }
  function initTabs() {
    const tabSend = el("tab-send");
    const tabReceive = el("tab-receive");
    const viewSend = el("view-send");
    const viewReceive = el("view-receive");
    const show = (which) => {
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
  function asQrCanvas(c) {
    return {
      width: c.width,
      height: c.height,
      getContext(_kind) {
        const ctx = c.getContext("2d");
        if (!ctx) return null;
        return {
          get fillStyle() {
            return String(ctx.fillStyle);
          },
          set fillStyle(v) {
            ctx.fillStyle = v;
          },
          fillRect: (x, y, w, h) => {
            ctx.fillRect(x, y, w, h);
          }
        };
      }
    };
  }
  function initSend() {
    const fileInput = el("file-input");
    const meta = el("send-meta");
    const chunkSel = el("chunk-size");
    const speedSel = el("speed");
    const canvas = el("send-canvas");
    const spell = el("send-spell");
    const bar = el("send-progress");
    const btnPlay = el("send-play");
    const btnPrev = el("send-prev");
    const btnNext = el("send-next");
    const errBox = el("send-error");
    const pasteOut = el("send-payloads");
    for (const n of CHUNK_OPTIONS) {
      const o = document.createElement("option");
      o.value = String(n);
      o.textContent = n === 320 ? "320 (reliable \u2014 start here)" : n === 512 ? "512 (balanced)" : "768 (dense, hard to catch)";
      if (n === 320) o.selected = true;
      chunkSel.appendChild(o);
    }
    let handle = null;
    let payloads = [];
    let paused = false;
    const paintBar = (i, total) => {
      spell.textContent = `SPELL ${i + 1} / ${total}`;
      bar.style.width = `${(i + 1) / total * 100}%`;
    };
    const startLoop = () => {
      handle?.stop();
      handle = null;
      if (payloads.length === 0) return;
      const intervalMs = Number(speedSel.value);
      handle = startHauntSend(asQrCanvas(canvas), payloads, { intervalMs, onFrame: paintBar });
      paused = false;
      btnPlay.textContent = "Pause haunting";
    };
    const loadFile = async (f) => {
      hideError(errBox);
      try {
        const buf = await f.arrayBuffer();
        const file = { name: f.name, mime: f.type, bytes: new Uint8Array(buf) };
        const chunk = Number(chunkSel.value);
        payloads = encodeHauntFile(file, chunk);
        const frames = countHauntFrames(file, chunk);
        const loopSec = (frames * Number(speedSel.value) / 1e3).toFixed(1);
        meta.textContent = `${file.name} \xB7 ${file.mime || "unknown type"} \xB7 ${humanBytes(file.bytes.length)} \u2192 ${frames} QR spell${frames === 1 ? "" : "s"} \xB7 ~${loopSec}s per loop`;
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
    el("send-calib").addEventListener("click", () => {
      hideError(errBox);
      handle?.stop();
      handle = null;
      try {
        paintCalibrationQr(asQrCanvas(canvas));
        spell.textContent = "CALIBRATION SPELL \u2014 hold still until the receiver says LOCKED";
        bar.style.width = "100%";
        meta.textContent = "Calibration spell held. Receiver: run Calibrate until LOCKED, then start the loop here.";
      } catch (e) {
        showError(errBox, e);
      }
    });
    el("send-start-loop").addEventListener("click", () => {
      if (payloads.length === 0) {
        showError(errBox, new Error("Pick a file first, then start the haunting loop."));
        return;
      }
      hideError(errBox);
      startLoop();
    });
  }
  function renderPreview(box, file) {
    box.innerHTML = "";
    const url = URL.createObjectURL(new Blob([file.bytes], { type: file.mime || "application/octet-stream" }));
    box.dataset["url"] = url;
    let node;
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
      p.textContent = "No inline preview for this file type \u2014 use Download below.";
      node = p;
    }
    box.appendChild(node);
  }
  function initReceive() {
    const video = el("cam-video");
    const scratch = el("cam-scratch");
    const btnStart = el("cam-start");
    const btnStop = el("cam-stop");
    const status = el("cam-status");
    const bar = el("recv-progress");
    const spell = el("recv-spell");
    const pasteBox = el("paste-box");
    const btnAdd = el("paste-add");
    const resultName = el("result-name");
    const resultMeta = el("result-meta");
    const preview = el("result-preview");
    const download = el("result-download");
    const errBox = el("recv-error");
    const receiver = new HauntReceiver();
    let cam = null;
    const paintProgress = (received, total) => {
      spell.textContent = `CAUGHT ${received} / ${total} SPELLS`;
      bar.style.width = `${received / total * 100}%`;
    };
    const onFile = (file) => {
      hideError(errBox);
      const old = preview.dataset["url"];
      if (old) URL.revokeObjectURL(old);
      resultName.textContent = file.name;
      resultMeta.textContent = `${file.mime || "unknown type"} \xB7 ${humanBytes(file.bytes.length)}`;
      renderPreview(preview, file);
      const url = preview.dataset["url"];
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
      onError: (e) => showError(errBox, e)
    };
    const calibGuide = el("calib-guide");
    const calibBar = el("calib-progress");
    const calibStats = el("calib-stats");
    const btnCalib = el("calib-start");
    const btnCatch = el("calib-catch");
    let calib = null;
    let calibrated = false;
    const paintCalibration = (s) => {
      calibGuide.textContent = CALIBRATION_MESSAGES[s.guidance];
      calibGuide.classList.toggle("locked", s.locked);
      calibBar.style.width = `${s.streak / s.hitsNeeded * 100}%`;
      calibStats.textContent = `Training ${Math.min(s.streak, s.hitsNeeded)} / ${s.hitsNeeded} \xB7 decoded ${s.hits}/${s.attempts} polls` + (s.fillRatio > 0 ? ` \xB7 spell fills ${Math.round(s.fillRatio * 100)}% of frame width` : "");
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
      calibGuide.textContent = "Opening the spirit eye for calibration\u2026";
      startHauntCalibration(video, scratch, {
        onState: paintCalibration,
        onError: (e) => showError(errBox, e)
      }).then((h) => {
        calib = h;
        btnCalib.disabled = true;
        btnStart.disabled = true;
        btnStop.disabled = false;
        status.textContent = "Calibrating \u2014 sender must hold the CALIBRATION SPELL (Send tab \u2192 Show calibration spell).";
      }).catch((e) => {
        showError(errBox, e);
        status.textContent = "Camera failed \u2014 paste mode below still works fully offline.";
      });
    });
    btnCatch.addEventListener("click", () => {
      stopAllCameras();
      btnStart.click();
    });
    btnStart.addEventListener("click", () => {
      hideError(errBox);
      calib?.stop();
      calib = null;
      btnCalib.disabled = false;
      status.textContent = "Opening the spirit eye\u2026";
      startHauntCamera(video, scratch, { ...events, onProgress: paintProgress }, { receiver }).then((h) => {
        cam = h;
        btnStart.disabled = true;
        btnStop.disabled = false;
        status.textContent = calibrated ? "Eye trained \u2014 catching spells. Any order works; duplicates are fine, the loop repeats." : "Watching for haunted QR\u2026 (tip: calibrate first for far fewer misses)";
      }).catch((e) => {
        showError(errBox, e);
        status.textContent = "Camera failed \u2014 paste mode below still works fully offline.";
      });
    });
    btnStop.addEventListener("click", () => {
      stopAllCameras();
      status.textContent = "Eye closed.";
    });
    el("paste-add").addEventListener("click", () => {
      hideError(errBox);
      try {
        addPastedPayloads(pasteBox.value, receiver, events);
      } catch (e) {
        showError(errBox, e);
      }
    });
    el("paste-clear").addEventListener("click", () => {
      pasteBox.value = "";
      receiver.reset();
      spell.textContent = "CAUGHT 0 SPELLS";
      bar.style.width = "0%";
    });
  }
  document.addEventListener("DOMContentLoaded", () => {
    initTabs();
    initSend();
    initReceive();
    initServiceWorker();
  });
  function initServiceWorker() {
    if (!("serviceWorker" in navigator)) return;
    const banner = el("update-banner");
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (hadController) banner.hidden = false;
    });
    el("update-reload").addEventListener("click", () => {
      window.location.reload();
    });
    navigator.serviceWorker.register("./sw.js").then((reg) => {
      const check = () => {
        reg.update().catch(() => {
        });
      };
      document.addEventListener("visibilitychange", () => {
        if (!document.hidden) check();
      });
      setInterval(check, 15 * 60 * 1e3);
      check();
    }).catch(() => {
    });
  }
})();
