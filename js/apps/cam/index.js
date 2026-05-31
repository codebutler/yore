// Cam — webcam piped through a selectable retro filter (see filters.js).
// Single-instance window. The output canvas is the same regardless of
// filter; each filter is just a render function we call once per tick.
//
// The camera stream is acquired on first show() (user gesture, so the
// browser prompt fires) and released whenever the window goes
// minimized/closed — keeps the hardware indicator honest.

import { createMutable, createEffect, onCleanup } from "solid-js";
import {
  defineApp,
  VStack,
  Box,
  Slider,
  Canvas,
  Video,
  Toolbar,
  ToolButton,
  MenuButton,
} from "pc-ui";
import { activeWin } from "../../lib/pc-ui-dom/active-win.js";

import { on as busOn } from "../../bus.js";
import { TOPIC_BEFORE_CLOSE } from "../../window-actions.js";
import { openMenu } from "../../menu.js";
import { write as vfsWrite, stat as vfsStat } from "../../vfs/index.js";
import { FILTERS, applyNoBg } from "./filters.js";
import * as seg from "./segmenter.js";

// Cam-specific chrome accents — built from the accent token so light/dark
// flip in lockstep with the OS theme. Kept as plain CSS expressions
// (not vars on the host) so the emotion nested-selector form below stays
// readable.
const CAM_CHROME = "rgb(var(--c-accent) / 0.4)";
const CAM_CHROME_SOFT = "rgb(var(--c-accent) / 0.18)";

const SNAP_DIR = "/Home/Desktop";
const FRAME_INTERVAL_MS = 1000 / 18;
const DEFAULT_FILTER_ID = "ascii";

function Cam() {
  const state = createMutable({
    filterIdx: Math.max(
      0,
      FILTERS.findIndex((f) => f.id === DEFAULT_FILTER_ID),
    ),
    noBg: false,
    detail: 96,
    status: "CAMERA OFF",
    /** @type {"" | "no-signal"} */
    overlayState: "",
    overlayMsg: "NO SIGNAL",
    fps: 0,
  });

  // Imperative refs to the DOM nodes that the render loop / camera
  // lifecycle touches directly. Going through reactive props here would
  // mean a Solid effect per frame, which is exactly the kind of work the
  // canvas pipeline already does for the same nodes.
  /** @type {HTMLCanvasElement | null} */
  let canvasEl = null;
  /** @type {HTMLVideoElement | null} */
  let videoEl = null;
  /** @type {HTMLDivElement | null} */
  let viewEl = null;
  /** @type {CanvasRenderingContext2D | null} */
  let ctx2d = null;
  /** @type {{ canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D }} */
  const sampler = (() => {
    const c = document.createElement("canvas");
    return { canvas: c, ctx: /** @type {any} */ (c.getContext("2d", { willReadFrequently: true })) };
  })();

  /** @type {MediaStream | null} */
  let stream = null;
  /** @type {ReturnType<typeof setInterval> | null} */
  let timerId = null;
  let lastFrameAt = 0;

  const win = activeWin.current;

  function isWinVisible() {
    return win && !win.classList.contains("minimized") && !win.dataset.closed;
  }

  function currentFilter() {
    return FILTERS[state.filterIdx];
  }

  function setStatus(msg) {
    state.status = msg;
  }

  function setNoSignal(msg) {
    state.overlayState = "no-signal";
    state.overlayMsg = msg;
    setStatus(msg);
  }

  function clearNoSignal() {
    state.overlayState = "";
  }

  // ── Stream lifecycle ────────────────────────────────────────────────

  async function startStream() {
    if (stream) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      setNoSignal("NO CAMERA API");
      return;
    }
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 320 }, height: { ideal: 240 } },
        audio: false,
      });
      if (!videoEl) return;
      videoEl.srcObject = stream;
      await new Promise((resolve) => {
        if (videoEl && videoEl.readyState >= 2) return resolve(null);
        videoEl?.addEventListener("loadeddata", () => resolve(null), { once: true });
      });
      try {
        await videoEl.play();
      } catch {
        /* overlay handles surfacing */
      }
      clearNoSignal();
      syncSegmenter();
    } catch (err) {
      console.warn("[cam] getUserMedia failed:", err);
      const reason =
        /** @type {any} */ (err)?.name === "NotAllowedError"
          ? "PERMISSION DENIED"
          : /** @type {any} */ (err)?.name === "NotFoundError"
            ? "NO CAMERA FOUND"
            : "NO SIGNAL";
      setNoSignal(reason);
    }
  }

  function stopStream() {
    if (stream) {
      for (const t of stream.getTracks()) t.stop();
      stream = null;
    }
    if (videoEl) videoEl.srcObject = null;
    seg.stop();
    setStatus("CAMERA OFF");
  }

  // ── Render loop ─────────────────────────────────────────────────────

  function startLoop() {
    if (timerId) return;
    timerId = setInterval(tick, FRAME_INTERVAL_MS);
  }

  function stopLoop() {
    if (timerId) {
      clearInterval(timerId);
      timerId = null;
    }
  }

  function tick() {
    if (!isWinVisible()) return;
    if (!stream || !videoEl || !videoEl.videoWidth || !canvasEl || !ctx2d) return;
    const filter = currentFilter();
    const out = { canvas: canvasEl, ctx: ctx2d };
    try {
      filter.render(out, sampler, videoEl, state.detail);
    } catch (err) {
      console.warn("[cam] filter render failed:", filter.id, err);
    }
    if (state.noBg) {
      const mask = seg.getMask();
      if (mask) {
        try {
          applyNoBg(out, mask);
        } catch (err) {
          console.warn("[cam] no-bg composite failed:", err);
        }
      }
    }
    updateFps();
    const tag = state.noBg ? (seg.getMask() ? "NO BG · " : "NO BG LOADING · ") : "";
    setStatus(`${tag}${canvasEl.width}×${canvasEl.height} · ${state.fps}fps`);
  }

  function updateFps() {
    const now = performance.now();
    if (lastFrameAt) {
      const dt = now - lastFrameAt;
      if (dt > 0) {
        const inst = 1000 / dt;
        state.fps = Math.round(state.fps ? state.fps * 0.8 + inst * 0.2 : inst);
      }
    }
    lastFrameAt = now;
  }

  // ── Controls ────────────────────────────────────────────────────────

  function selectFilter(idx) {
    state.filterIdx = idx;
    if (stream && videoEl?.videoWidth) tick();
  }

  function toggleNoBg() {
    state.noBg = !state.noBg;
    syncSegmenter();
    if (stream && videoEl?.videoWidth) tick();
  }

  function syncSegmenter() {
    if (state.noBg && stream && videoEl) seg.start(videoEl);
    else if (seg.isActive()) seg.stop();
  }

  function openFilterMenu(anchor) {
    /** @type {any[]} */
    const items = FILTERS.map((f, i) => ({
      label: f.label,
      indicator: "radio",
      current: i === state.filterIdx,
      action: () => selectFilter(i),
    }));
    items.push({ separator: true });
    items.push({
      label: "NO BG",
      indicator: "check",
      current: state.noBg,
      action: () => toggleNoBg(),
    });
    const r = anchor.getBoundingClientRect();
    openMenu({ x: r.left, y: r.bottom, items });
  }

  // ── Snapshot ────────────────────────────────────────────────────────

  async function snapshot() {
    if (!stream || !videoEl?.videoWidth) {
      setStatus("NO SIGNAL — CAN’T SNAP");
      return;
    }
    // Make sure the canvas has the current frame before grabbing bytes —
    // tick() runs at 18fps, so we may be up to ~55ms stale otherwise.
    tick();
    const stamp = timestampName();
    const filePath = await uniquePath(`${SNAP_DIR}/Snap-${stamp}.jpg`);
    const body = canvasEl?.toDataURL("image/jpeg", 0.9);
    await vfsWrite(filePath, { type: "image", creator: "paint", body });
    setStatus(`SAVED ${pathBase(filePath)}`);
  }

  async function uniquePath(path) {
    const existing = await vfsStat(path).catch(() => null);
    if (!existing) return path;
    const dot = path.lastIndexOf(".");
    const base = dot > 0 ? path.slice(0, dot) : path;
    const ext = dot > 0 ? path.slice(dot) : "";
    for (let i = 2; i < 1000; i++) {
      const candidate = `${base}-${i}${ext}`;
      const hit = await vfsStat(candidate).catch(() => null);
      if (!hit) return candidate;
    }
    return path;
  }

  function pathBase(path) {
    return path.slice(path.lastIndexOf("/") + 1);
  }

  function timestampName() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  }

  // ── Lifecycle ──────────────────────────────────────────────────────

  // Stop on window close (matches the pre-port TOPIC_BEFORE_CLOSE +
  // pagehide wiring). The Solid root only disposes on full quit, so the
  // close-while-app-still-running case needs an explicit handler.
  const unsubClose = busOn(TOPIC_BEFORE_CLOSE, (closingWin) => {
    if (closingWin === win) {
      stopLoop();
      stopStream();
    }
  });
  const onPageHide = () => {
    stopLoop();
    stopStream();
  };
  window.addEventListener("pagehide", onPageHide);

  onCleanup(() => {
    stopLoop();
    stopStream();
    unsubClose?.();
    window.removeEventListener("pagehide", onPageHide);
  });

  // After the view mounts: pixelated overlay reflects the current filter.
  createEffect(() => {
    if (!viewEl) return;
    const f = currentFilter();
    if (f.pixelated) viewEl.setAttribute("data-pixelated", "");
    else viewEl.removeAttribute("data-pixelated");
  });

  // First-frame kickoff: as soon as the canvas + video are wired, fetch
  // the stream and start the render loop. Subsequent show()s (singleton
  // window) bring it back via the visibility check inside tick().
  queueMicrotask(async () => {
    await startStream();
    startLoop();
  });

  // ── Tree ───────────────────────────────────────────────────────────

  return VStack(
    // Cam body — grid: toolbar / view (1fr) / status. Filling cb-body
    // (the shadow flex slot) so resizes grow the layout; the min-*
    // values double as the initial size since cb-window shrink-to-fits
    // when no explicit width is seeded.
    {
      style: {
        display: "grid",
        gridTemplateRows: "auto 1fr auto",
        width: "100%",
        height: "100%",
        minWidth: "420px",
        minHeight: "320px",
        background: "var(--bg-window)",
        boxSizing: "border-box",
      },
    },
    // Toolbar — wrap the pc-ui Toolbar widget in a Box so we can inline
    // the cam-specific chrome accents (border + button color overrides)
    // via nested `& .cb-toolbar-btn` selectors. The widget itself
    // doesn't accept a style prop without losing its own class stamping,
    // so the wrapper keeps the two concerns separate: Toolbar owns its
    // baseline `.pcui-toolbar` styling and event delegation, our Box
    // owns the per-app chrome.
    Box(
      {
        style: {
          // Cam chrome accent: re-tint the toolbar's bottom border and
          // its background; the `& .pcui-toolbar` selector lets us
          // reach into the child Toolbar's host element.
          "& .pcui-toolbar": {
            borderBottomColor: CAM_CHROME,
            background: "var(--bg-button)",
          },
          "& .cb-toolbar-btn": {
            borderColor: CAM_CHROME,
            background: "var(--bg-window)",
            color: "rgb(var(--c-accent))",
          },
          "& .cb-toolbar-btn:hover:not(:disabled)": { background: CAM_CHROME_SOFT },
          "& .cb-toolbar-btn:active:not(:disabled)": {
            background: CAM_CHROME,
            color: "var(--bg-window)",
          },
          // The filter MenuButton sits open-state-styled when its menu
          // is up — the widget toggles `aria-expanded="true"` then.
          '& [aria-expanded="true"]': {
            background: CAM_CHROME,
            color: "var(--bg-window)",
          },
        },
      },
      Toolbar(
        {
          onAction: (act) => {
            if (act === "snapshot") snapshot();
          },
        },
        MenuButton(
          {
            title: "Filter",
            onClick: (e) => openFilterMenu(/** @type {HTMLElement} */ (e.currentTarget)),
            // MenuButton uses className internally; passing `style` would
            // clobber it, so the min-width/justify are pushed through
            // className with a one-off `cam-filter` class declared at
            // the start of the toolbar wrapper above. Simpler: skip the
            // overrides — the default toolbar-btn layout reads fine.
          },
          () => currentFilter().label,
        ),
        ToolButton({ act: "snapshot", title: "Save snapshot to Desktop" }, "SNAP"),
        Box({ style: { flex: "1 1 auto" } }),
        Box(
          // Density (detail) slider — VT323/13 + accent-tinted, sits in
          // its own inline group so the label + slider can be styled
          // independently from the toolbar buttons.
          {
            title: "Detail",
            style: {
              display: "inline-flex",
              alignItems: "center",
              gap: "6px",
              fontFamily: "'VT323', monospace",
              fontSize: "13px",
              letterSpacing: "0.04em",
              color: "rgb(var(--c-accent) / 0.85)",
              "& input": { width: "80px" },
            },
          },
          // "DETAIL" caption — Box (primitive) takes inline style + plain
          // text child; Label widget doesn't accept inline `style:` yet.
          Box({}, "DETAIL"),
          Slider({
            // .cb-slider — accent track color comes from base.css's
            // global slider rule. Keep the className for that legacy hook.
            className: "cb-slider",
            min: 40,
            max: 160,
            step: 4,
            value: () => state.detail,
            onInput: (v) => {
              state.detail = v || 96;
            },
            ariaLabel: "Detail",
          }),
        ),
      ),
    ),
    Box(
      // Camera view — relative for absolute children, hidden overflow,
      // pure black backplate. `data-pixelated` set by the createEffect
      // below switches `image-rendering: pixelated` on the canvas for
      // chunky filters (ASCII / BLOCKS / DITHER / GAMEBOY).
      // `data-state="no-signal"` flips the overlay visible.
      {
        "data-state": () => state.overlayState,
        ref: (el) => {
          viewEl = el;
        },
        style: {
          position: "relative",
          overflow: "hidden",
          background: "#000",
          "&[data-pixelated] canvas": { imageRendering: "pixelated" },
          '&[data-state="no-signal"] [data-cam="overlay"]': { display: "flex" },
        },
      },
      Canvas({
        // Output canvas — fills the view, contain-fit so aspect stays.
        style: {
          position: "absolute",
          inset: 0,
          width: "100%",
          height: "100%",
          objectFit: "contain",
          background: "#000",
          imageRendering: "auto",
        },
        ref: (el) => {
          canvasEl = /** @type {any} */ (el);
          ctx2d = canvasEl.getContext("2d");
        },
      }),
      Video({
        // Hidden but laid out so frame delivery doesn't pause. Source
        // for all filters; never shown directly. opacity:0 +
        // pointer-events:none rather than display:none so getUserMedia
        // keeps producing frames against a real element.
        style: {
          position: "absolute",
          inset: 0,
          width: "100%",
          height: "100%",
          objectFit: "cover",
          background: "#000",
          opacity: 0,
          pointerEvents: "none",
        },
        autoplay: true,
        muted: true,
        playsinline: true,
        ref: (el) => {
          videoEl = /** @type {any} */ (el);
        },
      }),
      Box(
        // NO SIGNAL overlay — scanlines backdrop + centered label. The
        // view's `&[data-state="no-signal"] [data-cam="overlay"]`
        // selector above flips display from none to flex.
        {
          "data-cam": "overlay",
          style: {
            position: "absolute",
            inset: 0,
            display: "none",
            alignItems: "center",
            justifyContent: "center",
            background:
              "repeating-linear-gradient(0deg, #111 0 2px, #1a1a1a 2px 4px), #000",
            color: "#888",
            font: "700 14px monospace",
            letterSpacing: "0.15em",
            pointerEvents: "none",
          },
        },
        Box({}, () => state.overlayMsg),
      ),
    ),
    Box(
      // Status strip — VT323/14, accent-tinted, sits along the bottom.
      // Not a cb-statusbar because cam wants the cam-specific chrome
      // accent (border-top + bg-button) rather than the shared default.
      {
        style: {
          padding: "3px 8px",
          borderTop: `1px solid ${CAM_CHROME}`,
          background: "var(--bg-button)",
          fontFamily: "'VT323', monospace",
          fontSize: "14px",
          color: "rgb(var(--c-accent) / 0.85)",
          letterSpacing: "0.02em",
        },
      },
      () => state.status,
    ),
  );
}

export const { create } = defineApp({
  id: "cam",
  title: "Cam",
  noMaximize: true,
  component: Cam,
});
