// defineApp — pc shell integration for the canvas backend. Mirror of
// pc-ui-dom's defineApp, but the body is a single <canvas>; the
// reactive widget tree (built by the universal Solid renderer in
// ./renderer.js) is laid out + painted into that canvas on every
// reactive update. Styling comes from theme.json (theme.js); no CSS.

import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { mountWindow } from "../../app-mount.js";
import { render, setPaintCallback, schedulePaint } from "./renderer.js";
import { extendTheme } from "./theme.js";
import { activeWin } from "./active-win.js";
import { layout } from "./layout.js";
import { paintTree } from "./paint.js";
import { findHit } from "./hit-test.js";

export function defineApp(cfg) {
  // App theme extensions register at module-evaluation time (before any
  // window opens) so the active theme is consistent across all instances.
  if (cfg.theme) extendTheme(cfg.theme);

  return {
    create() {
      let win = /** @type {HTMLElement|null} */ (null);
      let canvas = /** @type {HTMLCanvasElement|null} */ (null);
      let ctx = /** @type {CanvasRenderingContext2D|null} */ (null);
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

      function isVisible() {
        return !!(win && win.isConnected && !win.classList.contains("minimized"));
      }

      function sizeCanvas(w, h) {
        if (!canvas || !ctx) return;
        const dpr = window.devicePixelRatio || 1;
        canvas.width = Math.max(1, Math.floor(w * dpr));
        canvas.height = Math.max(1, Math.floor(h * dpr));
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        logicalW = w;
        logicalH = h;
      }

      function repaint() {
        if (!canvas || !ctx || !rootNode || logicalW === 0) return;
        const userTree = rootNode.children[0];
        if (!userTree) return;
        layout(userTree, { x: 0, y: 0, w: logicalW, h: logicalH });
        paintTree(ctx, rootNode, logicalW, logicalH);
      }

      function pointInCanvas(ev) {
        const rect = canvas.getBoundingClientRect();
        return { x: ev.clientX - rect.left, y: ev.clientY - rect.top };
      }

      async function show() {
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
          // Canvas backend doesn't adopt CSS into the cb-body shadow:
          // styling lives in theme.json. cb-window chrome (titlebar,
          // borders) is system-wide CSS, loaded by the host page.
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
            ctx = canvas.getContext("2d");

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

            // Live light/dark switching — theme.js's activePalette() reads
            // matchMedia on every resolveColor, but a re-paint must be
            // explicitly scheduled when the preference flips.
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
        showWindowGroup(win);
      }

      function hide() {
        if (win) hideWindowGroup(win);
      }

      function onQuit() {
        if (ro) ro.disconnect();
        if (mq && onThemeChange) mq.removeEventListener("change", onThemeChange);
        if (dispose) dispose();
        dispose = null;
        ro = null;
        mq = null;
        onThemeChange = null;
        setPaintCallback(null);
        win = null;
        canvas = null;
        ctx = null;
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
