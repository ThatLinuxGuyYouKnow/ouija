/** Browser plumbing every Ouija PWA repeats: element lookup, canvas adapter, service worker. */
import type { QrCanvas } from "./qr-dom.js";

/** `document.getElementById` that throws when the element is missing instead of returning null. */
export function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`missing element #${id}`);
  return node as T;
}

/** Adapts a real `<canvas>` to the minimal `QrCanvas` shape (the DOM's `fillStyle` type is wider than ours). */
export function toQrCanvas(c: HTMLCanvasElement): QrCanvas {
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

export interface ServiceWorkerOptions {
  /** Called when a new worker takes over a page that already had one (a release was installed). */
  onUpdate?: () => void;
  /** Re-check for a new release every this many ms, and whenever the tab becomes visible. Omit to skip. */
  checkEveryMs?: number;
}

/**
 * Registers `./sw.js` so the app works offline and updates itself. Quietly does nothing where service
 * workers are unavailable (file://, plain http off localhost): the app still works, just not cached.
 */
export function registerServiceWorker(options: ServiceWorkerOptions = {}): void {
  if (!("serviceWorker" in navigator) || location.protocol === "file:") return;
  const sw = navigator.serviceWorker;
  const hadController = !!sw.controller;
  if (options.onUpdate) {
    const onUpdate = options.onUpdate;
    sw.addEventListener("controllerchange", () => {
      if (hadController) onUpdate();
    });
  }
  sw.register("./sw.js")
    .then((reg) => {
      const every = options.checkEveryMs;
      if (every === undefined) return;
      const check = () => {
        reg.update().catch(() => {
          /* offline: the cached shell keeps working; check again later */
        });
      };
      document.addEventListener("visibilitychange", () => {
        if (!document.hidden) check();
      });
      setInterval(check, every);
      check();
    })
    .catch(() => {
      /* registration failed: the app is still fully usable */
    });
}
