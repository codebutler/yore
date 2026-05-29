// defineApp — pc shell integration for the canvas backend. Mirror of
// pc-ui-dom's defineApp, but the body is a single <canvas> painted by
// Skia (CanvasKit-wasm in the browser; native Skia on a future
// non-browser backend). The reactive widget tree (built by the
// universal Solid renderer in ./renderer.js) is laid out via Yoga then
// painted via Skia on every reactive update.

import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { mountWindow } from "../../app-mount.js";
import { render, setPaintCallback, schedulePaint } from "./renderer.js";
import { activeWin } from "./active-win.js";
import { layout } from "./layout.js";
import { paintTree } from "./paint.js";
import { findHit } from "./hit-test.js";
import { initSkia, loadFont } from "./skia.js";

// Default font set — load once per page so every app shares the same
// typeface cache. Google Fonts URLs match the UI fonts our recipes
// reference; the registry is consulted by paint.js when picking a
// Skia Font per draw call.
const DEFAULT_FONTS = [
  ["VT323", "./vendor/canvaskit/fonts/VT323-Regular.ttf"],
  ["Bitcount Single Ink", "./vendor/canvaskit/fonts/BitcountSingleInk.ttf"],
];

const fontRegistry = new Map();
let fontInitPromise = null;
async function ensureFonts() {
  if (fontInitPromise) return fontInitPromise;
  fontInitPromise = (async () => {
    await initSkia();
    for (const [family, url] of DEFAULT_FONTS) {
      try {
        const tf = await loadFont(family, url);
        if (tf) fontRegistry.set(family, tf);
      } catch (e) {
        // Network/cors hiccup — continue without that face. Skia falls
        // back to its default typeface for text using this family.
        console.warn(`[pc-ui-canvas] failed to load font '${family}':`, e.message);
      }
    }
  })();
  return fontInitPromise;
}

export function defineApp(cfg) {
  return {
    create() {
      let win = /** @type {HTMLElement|null} */ (null);
      let canvas = /** @type {HTMLCanvasElement|null} */ (null);
      let skSurface = /** @type {any} */ (null);
      let host = /** @type {HTMLElement|null} */ (null);
      let rootNode = /** @type {any} */ (null);
      let dispose = /** @type {(() => void)|null} */ (null);
      let ro = /** @type {ResizeObserver|null} */ (null);
      let mq = /** @type {MediaQueryList|null} */ (null);
      let onThemeChange = /** @type {(() => void)|null} */ (null);
      let logicalW = 0;
      let logicalH = 0;
      let pressed = /** @type {any} */ (null);
      let hovered = /** @type {any} */ (null);
      let skReady = false;

      function isVisible() {
        return !!(win && win.isConnected && !win.classList.contains("minimized"));
      }

      function makeSurface() {
        const ck = /** @type {any} */ (window).__pcuiCanvasKit;
        if (!canvas || !ck) return;
        if (skSurface) {
          skSurface.delete();
          skSurface = null;
        }
        // Try GPU-backed (WebGL) first; fall back to CPU.
        skSurface = ck.MakeWebGLCanvasSurface(canvas) || ck.MakeCanvasSurface(canvas);
      }

      function sizeCanvas(w, h) {
        if (!canvas) return;
        const dpr = window.devicePixelRatio || 1;
        canvas.width = Math.max(1, Math.floor(w * dpr));
        canvas.height = Math.max(1, Math.floor(h * dpr));
        logicalW = w;
        logicalH = h;
        // The surface is tied to the canvas's backing-store size; if
        // dims changed we need a fresh one.
        makeSurface();
      }

      function repaint() {
        if (!skReady || !skSurface || !rootNode || logicalW === 0) return;
        const userTree = rootNode.children[0];
        if (!userTree) return;
        layout(userTree, { x: 0, y: 0, w: logicalW, h: logicalH });

        const ck = /** @type {any} */ (window).__pcuiCanvasKit;
        const skCanvas = skSurface.getCanvas();
        skCanvas.save();
        const dpr = window.devicePixelRatio || 1;
        skCanvas.scale(dpr, dpr);
        paintTree(skCanvas, rootNode, logicalW, logicalH, fontRegistry);
        skCanvas.restore();
        skSurface.flush();
        // Reference ck so linter doesn't complain about unused import.
        void ck;
      }

      function pointInCanvas(ev) {
        const rect = canvas.getBoundingClientRect();
        return { x: ev.clientX - rect.left, y: ev.clientY - rect.top };
      }

      async function show() {
        // Kick off Skia + font init in parallel with mountWindow. Both
        // are independent; we wait for Skia before the first paint.
        const skInit = ensureFonts().then(async () => {
          const ck = await initSkia();
          /** @type {any} */ (window).__pcuiCanvasKit = ck;
          skReady = true;
        });

        await mountWindow({
          app: cfg.id,
          title: cfg.title,
          singleton: true,
          minimized: true,
          noResize: cfg.noResize ?? true,
          noMaximize: cfg.noMaximize ?? true,
          noMinimize: cfg.noMinimize,
          utility: cfg.utility,
          minWidth: cfg.minWidth,
          minHeight: cfg.minHeight,
          isolated: true,
          width: cfg.size?.[0],
          height: cfg.size?.[1],
          body: () => {
            host = document.createElement("div");
            host.style.cssText = "display: block; width: 100%; height: 100%;";
            canvas = document.createElement("canvas");
            canvas.style.cssText = "display: block; width: 100%; height: 100%;";
            host.appendChild(canvas);
            return host;
          },
          setup: (w) => {
            win = w;

            rootNode = { type: "root", props: {}, children: [], _parent: null };
            setPaintCallback(repaint);

            activeWin.current = w;
            try {
              dispose = render(() => cfg.component(), rootNode);
            } finally {
              activeWin.current = null;
            }

            ro = new ResizeObserver((entries) => {
              for (const e of entries) {
                const { width, height } = e.contentRect;
                if (width > 0 && height > 0 && (width !== logicalW || height !== logicalH)) {
                  sizeCanvas(width, height);
                  schedulePaint();
                }
              }
            });
            ro.observe(host);

            mq = window.matchMedia("(prefers-color-scheme: dark)");
            onThemeChange = () => schedulePaint();
            mq.addEventListener("change", onThemeChange);

            canvas.addEventListener("mousedown", (e) => {
              const { x, y } = pointInCanvas(e);
              pressed = findHit(rootNode, x, y);
              if (pressed) {
                pressed.props._press = true;
                schedulePaint();
              }
            });
            canvas.addEventListener("mouseup", () => {
              if (pressed) {
                pressed.props._press = false;
                schedulePaint();
              }
              pressed = null;
            });
            canvas.addEventListener("mouseleave", () => {
              if (pressed) {
                pressed.props._press = false;
                pressed = null;
              }
              if (hovered) {
                hovered.props._hover = false;
                hovered = null;
              }
              schedulePaint();
            });
            canvas.addEventListener("mousemove", (e) => {
              const { x, y } = pointInCanvas(e);
              const hit = findHit(rootNode, x, y);
              if (hit !== hovered) {
                if (hovered) hovered.props._hover = false;
                if (hit) hit.props._hover = true;
                hovered = hit;
                schedulePaint();
              }
            });
            canvas.addEventListener("click", (e) => {
              const { x, y } = pointInCanvas(e);
              const hit = findHit(rootNode, x, y);
              if (hit && hit.type === "button" && typeof hit.props.onClick === "function") {
                hit.props.onClick();
              }
            });
          },
        });

        // Once Skia is ready, also (re)create the surface — the first
        // sizeCanvas() from the ResizeObserver may have run before
        // Skia loaded.
        skInit.then(() => {
          if (logicalW > 0) makeSurface();
          schedulePaint();
        });

        showWindowGroup(win);
      }

      function hide() {
        if (win) hideWindowGroup(win);
      }

      function onQuit() {
        if (ro) ro.disconnect();
        if (mq && onThemeChange) mq.removeEventListener("change", onThemeChange);
        if (dispose) dispose();
        if (skSurface) skSurface.delete();
        dispose = null;
        ro = null;
        mq = null;
        onThemeChange = null;
        skSurface = null;
        setPaintCallback(null);
        win = null;
        canvas = null;
        host = null;
        rootNode = null;
        pressed = null;
        hovered = null;
        logicalW = 0;
        logicalH = 0;
      }

      return { show, hide, isVisible, onQuit };
    },
  };
}
