// MS Paint, Win95-style. Two canvases stacked: `base` holds the committed
// pixels, `preview` shows the in-progress shape while the user is dragging
// (so we can rubber-band a rectangle/ellipse/line without disturbing what's
// already drawn). On pointerup the preview is composited into the base and
// cleared.
//
// Left mouse paints with the foreground color; right mouse paints with the
// background — same convention as Win95 Paint. Picker swaps fg/bg the same
// way. Undo keeps a small history of full-canvas ImageData snapshots.
//
// File-bound: each opened image gets its own window keyed by VFS path.
// Saves are debounced PNG data-URL writes, flushed on close and pagehide
// so the latest pixels survive a crash/reload.
//
// Real-port to pc-ui: defineApp is singleton-only and doesn't fit a
// multi-instance document app, so Paint drives mountWindow directly per
// file but builds each window's body declaratively via the pc-ui widget catalog (Container /
// Statusbar. Reactive state (createMutable on the entry) drives the tool
// palette is-active flags, brush-size pips, current swatch colors, and
// the statusbar's status/coords text. The drawing canvas + preview +
// cursor overlay + resize handles are captured via ref callbacks (their
// API is the imperative 2D context + pointer-capture surface).

import { createMutable, createEffect } from "solid-js";
import { importCss, styled, Statusbar, Box, Text, Canvas, ShareStatus } from "pc-ui";
import { render } from "../../lib/pc-ui-dom/renderer.js";
import { activeWin } from "../../lib/pc-ui-dom/active-win.js";
import { activeCss } from "../../lib/pc-ui-dom/active-emotion.js";
import { makeEmotionInstance } from "../../lib/pc-ui-dom/emotion-css.js";

// pc-ui's body wrapper sheet (defineApp's default; multi-instance apps
// can't use defineApp, but they still want the same `.pcui-app-body`
// reset/flex column behavior since the body component uses it).
const appBodySheet = importCss(import.meta.url, "../../lib/pc-ui-styles/app-body.css");

import { tooltip } from "../../tooltip.js";
import { showWindowGroup, hideWindowGroup, TOPIC_BEFORE_CLOSE } from "../../window-actions.js";
import { on as busOn } from "../../bus.js";
import { activateWindow } from "../../windows.js";
import { isTextInput } from "../../keyboard.js";
import { mountWindow, getAllInstanceWindows } from "../../app-mount.js";
import { makeShareInfo } from "../../collab/share-dialogs.js";
import { buildJoinUrl } from "../../collab/invite.js";
import { markDocumentEdited } from "../../document-window.js";
import { createHistory, historyKeydown } from "../../undo-history.js";
import { followById } from "../../follow-by-id.js";
import {
  stat as vfsStat,
  mkdir as vfsMkdir,
  readById,
  writeById,
  write as vfsWrite,
  isWritablePath,
} from "../../vfs/index.js";
import {
  stampLine,
  strokeRect,
  strokeEllipse,
  floodFill as floodFillCtx,
  pickColorAt as pickColorAtCtx,
} from "../../pixel-draw.js";
import { PALETTE } from "./palette.js";
import { newStrokeId } from "./strokes.js";

const SAVE_DEBOUNCE_MS = 600;
const UNDO_LIMIT = 24;

// Tool palette spec — drives the toolbox grid. Each tool maps to an SVG
// glyph (paint's own bespoke icons; not yet promoted to the shared px-
// set) and a one-letter keyboard shortcut handled by onKey().
const TOOL_BTNS = [
  {
    id: "pencil",
    title: "Pencil",
    path: "M2 14h2l8-8-2-2-8 8v2zm9-9 2 2 1.5-1.5-2-2L11 5z",
  },
  {
    id: "brush",
    title: "Brush",
    path: "M2 13c0-2 2-2 3-3l5-5 3 3-5 5c-1 1-1 3-3 3-1.5 0-3-1-3-3zm10-9 2-2 2 2-2 2z",
  },
  {
    id: "eraser",
    title: "Eraser",
    path: "M3 11 8 6l5 5-3 3H5zm6-6 3-3 3 3-3 3z",
  },
  {
    id: "fill",
    title: "Fill",
    path: "M7 2 3 6l5 5 5-5zM8 4.4 11.6 8 8 11.6 4.4 8zM14 11c-1 1-2 2-2 3 0 1 1 2 2 2s2-1 2-2c0-1-1-2-2-3z",
  },
  {
    id: "picker",
    title: "Pick color",
    path: "m11 1 4 4-3 3-1-1-5 5-3 1 1-3 5-5-1-1z",
  },
  {
    id: "line",
    title: "Line",
    path: "m2 13 11-11 1 1L3 14z",
  },
  {
    id: "rect",
    title: "Rectangle",
    path: "M2 3v10h12V3zm1 1h10v8H3z",
  },
  {
    id: "ellipse",
    title: "Ellipse",
    path: "M8 3c-3 0-6 1.8-6 4s3 4 6 4 6-1.8 6-4-3-4-6-4zm0 1c2.5 0 5 1.5 5 3s-2.5 3-5 3-5-1.5-5-3 2.5-3 5-3z",
  },
];

// Brush sizes (pixel diameter). The pencil ignores this and always stamps
// 1px; brush/eraser pick up the active size.
const SIZE_PIPS = [
  { size: 1, title: "Thin", indicator: 2 },
  { size: 3, title: "Medium", indicator: 4 },
  { size: 5, title: "Thick", indicator: 6 },
  { size: 8, title: "Extra thick", indicator: 9 },
];

// Resize-handle edges (right, bottom, bottom-right corner — MS Paint
// convention). Per-edge tooltip + cursor live with the rule.
const HANDLE_EDGES = [
  { edge: "right", tooltip: "Resize width" },
  { edge: "bottom", tooltip: "Resize height" },
  { edge: "corner", tooltip: "Resize canvas" },
];

// mkdir each segment of the parent chain so a lazy-created file can
// land in a nested folder that doesn't exist yet. Idempotent.
async function ensureParentFolders(path) {
  const parts = path.split("/").slice(1, -1);
  let cur = "";
  for (const seg of parts) {
    cur += "/" + seg;
    if (cur === "/Home") continue;
    try {
      await vfsMkdir(cur);
    } catch (err) {
      if (err?.code !== "EEXIST" && err?.code !== "EISDIR") throw err;
    }
  }
}

function livePaints() {
  return getAllInstanceWindows("paint");
}
function isWinVisible(win) {
  return !win.classList.contains("minimized") && !win.dataset.closed;
}

function pathLabel(path) {
  if (!path) return "Paint";
  const base = path.slice(path.lastIndexOf("/") + 1);
  return base.replace(/\.[^.]+$/, "") || "Paint";
}

export function create() {
  const paintDocumentCfg = {
    type: "image",
    appLabel: "Paint",
    fileIcon: "px-image",
    folderIcon: "px-paint-brush",
    draftBody: { type: "image", creator: "paint", body: "" },
    open: (p) => show(p),
    exporter: {
      formats: ["pdf", "png"],
      async build(win, format) {
        const base = win._instance?.base;
        if (!base) return null;
        if (format === "png") return base.toDataURL("image/png");
        const { pdfFromImageSources } = await import("../../export-pdf.js");
        return pdfFromImageSources([{ img: base, width: base.width, height: base.height }]);
      },
    },
    extraMenuItems: (win) => [
      { type: "separator" },
      {
        label: win._instance?.share ? "Stop Collab" : "Collab…",
        action: () => onShareClick(win._instance),
      },
    ],
  };

  // Sharing module is lazy — the network stack stays offline until the
  // user actually clicks Share. Cached after the first import within
  // this instance's lifetime.
  let _share = null;
  async function shareModule() {
    if (!_share) _share = await import("./share.js");
    return _share;
  }

  // Host flow: mint an invite link and show the dialog.
  async function onShareClick(entry) {
    if (!entry) return;
    if (entry.share) {
      const mod = await shareModule();
      await mod.stopSharing(entry);
      return;
    }
    const link = await beginSharingHost(entry, shareModule);
    if (link) {
      entry.shareInfo = makeShareInfo({
        app: "paint",
        role: "host",
        link,
        parentWin: entry.win,
        onStop: () => entry.shareMod?.stopSharing(entry),
      });
      entry.shareInfo.open();
    }
  }

  // Peer flow: join an existing board in a fresh transient window so the
  // user's own files are never touched (mirrors Text's peer windows). The
  // window is shown immediately; its in-window chrome (share-status chip +
  // read-only canvas) narrates connecting / connected / disconnected, so
  // there's no separate connecting dialog. `descriptor` is
  // { roomId, secret, hostPubkey }.
  async function mountPeerWindow(descriptor) {
    const win = await mountWindow({
      app: "paint",
      title: "paint-peer:" + (descriptor.hostPubkey?.slice(0, 8) || "session"),
      label: "Connecting…",
      minimized: true,
      minWidth: 360,
      minHeight: 260,
      width: 580,
      height: 440,
      isolated: true,
      styles: [appBodySheet],
      body: () => {
        const container = document.createElement("div");
        container.classList.add("pcui-app-body");
        return container;
      },
      setup: (mountedWin, root) => {
        const entry = makeEntry(mountedWin, root, { id: null, path: null, isPeer: true });
        entry.readOnly = true; // view-only until a host is present
        mountedWin._instance = entry;
        mountBody(entry);
        entry.shareInfo = makeShareInfo({
          app: "paint",
          role: "peer",
          parentWin: entry.win,
          link: buildJoinUrl({
            scheme: "paint",
            secret: descriptor.secret,
            hostPubkey: descriptor.hostPubkey,
          }),
          onStop: () => entry.shareMod?.stopSharing(entry),
        });
        entry.ready = wirePaintWindow(entry)
          .then(() => beginSharingPeer(entry, descriptor, shareModule))
          .catch((e) => console.error("[paint] peer join failed:", e));
      },
    });
    // Show right away — the connecting state lives in the window chrome.
    showWindowGroup(win);
  }

  async function openUrl(url) {
    if (!(url instanceof URL)) return;
    const { parseJoinParams, roomIdForSecret } = await import("../../collab/invite.js");
    const params = parseJoinParams(url);
    if (!params) return;
    const roomId = await roomIdForSecret(params.secret);
    await mountPeerWindow({ roomId, secret: params.secret, hostPubkey: params.hostPubkey });
  }

  function isVisible() {
    return livePaints().some(isWinVisible);
  }

  let beforeCloseUnsub = null;
  const onPageHide = () => {
    for (const win of livePaints()) flushSave(win._instance);
  };

  function bindLifecycleListeners() {
    if (beforeCloseUnsub) return;
    beforeCloseUnsub = busOn(TOPIC_BEFORE_CLOSE, (win) => {
      const entry = win._instance;
      if (!entry || win.getAttribute("app") !== "paint") return;
      if (entry.share && entry.shareMod) entry.shareMod.stopSharing(entry);
      flushSave(entry);
      entry.unfollow?.();
      if (entry.saveTimer) {
        clearTimeout(entry.saveTimer);
        entry.saveTimer = null;
      }
      // Tear down the Solid root so reactive bindings / effects are GC'd
      // along with the cb-window.
      try {
        entry.disposeRoot?.();
      } catch {}
      entry.disposeRoot = null;
    });
    window.addEventListener("pagehide", onPageHide);
  }

  async function show(path) {
    bindLifecycleListeners();
    let target = path;
    if (!target) {
      const { restoreDrafts, createDraft } = await import("../../document-window.js");
      if (getAllInstanceWindows("paint").length === 0) {
        const opened = await restoreDrafts(paintDocumentCfg);
        if (opened > 0) return;
      }
      target = await createDraft(paintDocumentCfg);
    }
    let entryStat = await vfsStat(target).catch(() => null);
    if (!entryStat) {
      if (!isWritablePath(target)) {
        console.warn("[paint] cannot open missing read-only file:", target);
        return;
      }
      await ensureParentFolders(target).catch(() => null);
      const created = await vfsWrite(target, { type: "image", creator: "paint", body: "" });
      entryStat = created;
    }
    const id = entryStat.id;
    const win = await mountWindow({
      app: "paint",
      instanceKey: id,
      title: "paint:" + id,
      label: pathLabel(entryStat.path),
      document: paintDocumentCfg,
      minimized: true,
      minWidth: 360,
      minHeight: 260,
      width: 580,
      height: 440,
      isolated: true,
      styles: [appBodySheet],
      body: () => {
        const container = document.createElement("div");
        container.classList.add("pcui-app-body");
        return container;
      },
      setup: (mountedWin, root) => {
        const entry = makeEntry(mountedWin, root, { id, path: entryStat.path });
        mountedWin._instance = entry;
        mountBody(entry);
        entry.ready = wirePaintWindow(entry);
      },
    });
    await win._instance.ready;
    showWindowGroup(win);
  }

  function hide() {
    for (const win of livePaints()) {
      if (isWinVisible(win)) {
        flushSave(win._instance);
        hideWindowGroup(win);
      }
    }
  }

  // File-opener entry point. Called by file-opener.js when an `image` type
  // (or a file with creator='paint') is double-clicked.
  function openFile(entry) {
    if (entry?.path) show(entry.path);
  }

  function onQuit() {
    for (const win of livePaints()) {
      const entry = win._instance;
      if (!entry) continue;
      if (entry.saveTimer) {
        clearTimeout(entry.saveTimer);
        entry.saveTimer = null;
      }
      if (entry.share && entry.shareMod) {
        try {
          entry.shareMod.stopSharing(entry);
        } catch {}
      }
    }
    try {
      beforeCloseUnsub?.();
    } catch {}
    beforeCloseUnsub = null;
    window.removeEventListener("pagehide", onPageHide);
  }

  return { show, hide, isVisible, openFile, openUrl, onQuit };
}

// Construct the per-window state container. Reactive bits go into
// `state`; imperative refs (canvas, palette host, share-status chip)
// are populated via ref callbacks from the declarative body.
function makeEntry(win, root, { id, path, isPeer = false }) {
  const state = createMutable({
    /** @type {string|null} */
    path,
    // Tool/color state (per-window so two paintings can carry different
    // tool selections without stepping on each other).
    tool: "pencil",
    size: 1,
    fg: "#000000",
    bg: "#ffffff",
    // Status text + live coordinates.
    statusText: "Pencil",
    coordsText: "",
  });
  return {
    win,
    // Shadow root of this window's cb-body — captured in setup. All body
    // queries go through this (the window is isolated), never
    // `entry.win.querySelector`.
    root,
    state,
    id,
    // Canvas refs filled in via ref callbacks during mountBody.
    base: null,
    baseCtx: null,
    preview: null,
    previewCtx: null,
    cursors: null,
    canvasWrapEl: null,
    resizeOutlineEl: null,
    handleEls: [],
    paletteEl: null,
    shareStatusEl: null,
    // Drag state.
    drawing: false,
    button: 0,
    startX: 0,
    startY: 0,
    lastX: 0,
    lastY: 0,
    // Stroke envelope being assembled while pointer is down (shared mode
    // only). Populated by onPointerDown, broadcast on pointerup.
    draft: null,
    // Undo history (entry.history) is created in wirePaintWindow once the
    // canvas + any loaded pixels exist; see createHistory there.
    history: null,
    saveTimer: null,
    disposeRoot: null,
    unfollow: null,
    // Set by share.js when this entry is the active shared canvas.
    share: null,
    // Holds the lazily-loaded share module while sharing is active so
    // module-level drawing helpers (broadcastDraft, clearAll, etc.) can
    // call it without a module-global reference.
    shareMod: null,
    shareInfo: null,
    // Transient peer windows (joined someone else's board) have no file
    // and go read-only whenever the host isn't present.
    isPeer,
    readOnly: false,
    // Path accessor — `state.path` is the source of truth; some callers
    // (e.g. flushSave) read entry.path so expose it through a getter.
    get path() {
      return state.path;
    },
    set path(v) {
      state.path = v;
    },
  };
}

// Render the declarative body into the .pcui-app-body container. The
// active emotion css instance lives on the per-window shadow root so
// emotion's generated classes land in the right sheet.
function mountBody(entry) {
  const prevWin = activeWin.current;
  const prevCss = activeCss.current;
  activeWin.current = entry.win;
  activeCss.current = makeEmotionInstance(/** @type {any} */ (entry.win).$root);
  try {
    const container = entry.root.querySelector(".pcui-app-body");
    entry.disposeRoot = render(() => PaintBody(entry), container);
  } finally {
    activeWin.current = prevWin;
    activeCss.current = prevCss;
  }
}

// ── styled() bake-ins for repeating shapes ────────────────────────────
// CSS custom properties used across the body. Defined on the root Box so
// every nested element can reference them — keeps the bevel/chrome alpha
// values DRY without an app sheet.
const PAINT_VARS = {
  "--paint-toolbox-w": "56px",
  "--paint-canvas-w": "480px",
  "--paint-canvas-h": "320px",
  "--paint-chrome": "rgb(var(--c-accent) / 0.4)",
  "--paint-chrome-soft": "rgb(var(--c-accent) / 0.18)",
};

// Tool palette button. Faux-3D bevel via inset shadows so it reads as
// pressed/unpressed against both light and dark backgrounds. `state:
// "active"` (set by the renderer when the prop is "active") drives the
// `&.is-active` invert.
const ToolBtn = styled(Box, {
  appearance: "none",
  background: "var(--bg-button)",
  border: "1px solid var(--paint-chrome)",
  boxShadow:
    "inset 1px 1px 0 rgb(var(--c-accent) / 0.05), inset -1px -1px 0 rgb(var(--c-accent) / 0.3)",
  width: "22px",
  height: "22px",
  padding: 0,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  cursor: "var(--cursor-pointer)",
  color: "rgb(var(--c-fg) / 0.85)",
  "& svg": { width: "14px", height: "14px", fill: "currentColor" },
  "&:hover": { background: "rgb(var(--c-accent) / 0.1)" },
  "&.is-active": {
    background: "rgb(var(--c-accent) / 0.22)",
    boxShadow:
      "inset 1px 1px 0 rgb(var(--c-accent) / 0.45), inset -1px -1px 0 rgb(var(--c-accent) / 0.05)",
  },
});

// Brush-size pip. Slim rectangular control housing a center bar whose
// height encodes the brush thickness.
const SizeBtn = styled(Box, {
  appearance: "none",
  background: "var(--bg-window)",
  border: "1px solid var(--paint-chrome)",
  height: "14px",
  padding: "0 4px",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  cursor: "var(--cursor-pointer)",
  "&:hover": { background: "rgb(var(--c-accent) / 0.08)" },
  "&.is-active": { background: "rgb(var(--c-accent) / 0.22)" },
});

// Canvas resize handle — small filled square. Visible only when the
// pointer is near (`is-near`) or the wrap is mid-resize. JS toggles the
// classes as the pointer moves / a drag starts.
const Handle = styled(Box, {
  position: "absolute",
  width: "7px",
  height: "7px",
  background: "rgb(var(--c-fg) / 0.85)",
  border: "1px solid var(--bg-window)",
  boxSizing: "content-box",
  zIndex: 5,
  touchAction: "none",
  opacity: 0,
  pointerEvents: "none",
  transition: "opacity 80ms linear",
  "&.is-near": { opacity: 1, pointerEvents: "auto" },
  '&[data-edge="right"]': { cursor: "var(--cursor-ew-resize)" },
  '&[data-edge="bottom"]': { cursor: "var(--cursor-ns-resize)" },
  '&[data-edge="corner"]': { cursor: "var(--cursor-nwse-resize)" },
});

// ── declarative body component ────────────────────────────────────────
// Toolbox + canvas-wrap + palette row stacked above a Statusbar. The
// drawing canvas + handles + palette swatches are captured via ref
// callbacks (their APIs are imperative); the tool palette buttons, size
// pips, current swatches, and statusbar text are reactive on `entry.state`.
function PaintBody(entry) {
  const state = entry.state;
  return Box(
    {
      style: {
        ...PAINT_VARS,
        display: "flex",
        flexDirection: "column",
        background: "var(--bg-window)",
        width: "100%",
        height: "100%",
        boxSizing: "border-box",
      },
    },
    Box(
      {
        style: {
          flex: "1 1 auto",
          minHeight: 0,
          display: "grid",
          gridTemplateColumns: "var(--paint-toolbox-w) minmax(0, 1fr)",
          gridTemplateRows: "minmax(0, 1fr) auto",
          gridTemplateAreas: '"toolbox canvas" "toolbox palette"',
          gap: "6px",
          padding: "8px",
          boxSizing: "border-box",
        },
      },
      // ── Toolbox ─────────────────────────────────────────────────────
      Box(
        {
          style: {
            gridArea: "toolbox",
            display: "flex",
            flexDirection: "column",
            gap: "6px",
            border: "1px solid var(--paint-chrome)",
            background: "var(--bg-button)",
            padding: "4px",
            boxSizing: "border-box",
          },
        },
        Box(
          {
            style: {
              display: "grid",
              gridTemplateColumns: "repeat(2, 1fr)",
              gap: "2px",
            },
          },
          ...TOOL_BTNS.map((spec) => toolBtn(entry, spec)),
        ),
        Box(
          {
            style: {
              display: "flex",
              flexDirection: "column",
              gap: "2px",
              borderTop: "1px solid var(--paint-chrome-soft)",
              paddingTop: "4px",
            },
          },
          ...SIZE_PIPS.map((spec) => sizeBtn(entry, spec)),
        ),
      ),
      // ── Canvas wrap ────────────────────────────────────────────────
      Box(
        {
          style: {
            gridArea: "canvas",
            position: "relative",
            // Fill the canvas grid cell at whatever size the window grants
            // us — small windows scroll the bitmap, large windows show
            // empty paper around it. The bitmap dimensions live inline on
            // the canvas element itself (set by loadInto() per-file).
            width: "100%",
            height: "100%",
            minWidth: 0,
            minHeight: 0,
            boxSizing: "border-box",
            overflow: "auto",
            // Beveled inset frame around the canvas — top-left dark,
            // bottom-right light = the classic "sunken" Win95
            // client-area look.
            borderTop: "1px solid rgb(var(--c-accent) / 0.55)",
            borderLeft: "1px solid rgb(var(--c-accent) / 0.55)",
            borderRight: "1px solid rgb(var(--c-accent) / 0.15)",
            borderBottom: "1px solid rgb(var(--c-accent) / 0.15)",
            boxShadow: "inset 1px 1px 0 rgb(var(--c-accent) / 0.25)",
            // Window bg, not white — the canvas itself paints its own
            // paper. Putting white here made scrollbar gutters and any
            // padding outside the canvas read as "broken white frame".
            background: "var(--bg-window)",
          },
          ref: (el) => {
            entry.canvasWrapEl = el;
          },
        },
        Canvas({
          style: () => ({
            position: "absolute",
            top: "1px",
            left: "1px",
            display: "block",
            imageRendering: "pixelated",
            touchAction: "none",
            cursor:
              state.tool === "fill"
                ? "var(--cursor-cell)"
                : state.tool === "picker"
                  ? "var(--cursor-copy)"
                  : state.tool === "eraser"
                    ? "var(--cursor-not-allowed)"
                    : "var(--cursor-crosshair)",
          }),
          width: 480,
          height: 320,
          ref: (el) => {
            entry.base = /** @type {HTMLCanvasElement} */ (el);
            entry.baseCtx = entry.base.getContext("2d");
          },
        }),
        Canvas({
          style: {
            position: "absolute",
            top: "1px",
            left: "1px",
            display: "block",
            imageRendering: "pixelated",
            pointerEvents: "none",
          },
          width: 480,
          height: 320,
          ref: (el) => {
            entry.preview = /** @type {HTMLCanvasElement} */ (el);
            entry.previewCtx = entry.preview.getContext("2d");
          },
        }),
        // Cursor overlay for shared sessions. Hidden until Share is on;
        // kept in the DOM so its size/position track the canvas layer.
        Canvas({
          style: {
            position: "absolute",
            top: "1px",
            left: "1px",
            display: "block",
            imageRendering: "pixelated",
            pointerEvents: "none",
          },
          width: 480,
          height: 320,
          hidden: true,
          ref: (el) => {
            entry.cursors = /** @type {HTMLCanvasElement} */ (el);
          },
        }),
        // Dashed outline shown while dragging a handle to preview the
        // new canvas size before commit.
        Box({
          style: {
            position: "absolute",
            top: "1px",
            left: "1px",
            border: "1px dashed rgb(var(--c-accent))",
            boxSizing: "border-box",
            pointerEvents: "none",
            zIndex: 4,
            "&[hidden]": { display: "none" },
          },
          hidden: true,
          ref: (el) => {
            entry.resizeOutlineEl = /** @type {HTMLDivElement} */ (el);
          },
        }),
        ...HANDLE_EDGES.map((spec) => handleEl(entry, spec)),
      ),
      // ── Palette row ─────────────────────────────────────────────────
      Box(
        {
          style: {
            gridArea: "palette",
            display: "flex",
            alignItems: "stretch",
            gap: "8px",
            border: "1px solid var(--paint-chrome)",
            background: "var(--bg-button)",
            padding: "4px 6px",
            minHeight: "36px",
            boxSizing: "border-box",
          },
        },
        Box(
          {
            style: {
              display: "flex",
              alignItems: "center",
              gap: "6px",
              flex: "0 0 auto",
            },
          },
          // fg/bg overlay swatch, like Win95 Paint's selected-color
          // indicator. Click swaps fg ↔ bg.
          Box(
            {
              style: {
                position: "relative",
                width: "26px",
                height: "26px",
                flex: "0 0 auto",
              },
              onClick: () => swapSwatches(entry),
            },
            // Reactive backgrounds: capture the element via ref and write
            // `style.background` directly inside a createEffect (avoids
            // re-rebuilding the emotion class every signal tick).
            Box({
              style: {
                position: "absolute",
                width: "16px",
                height: "16px",
                border: "1px solid rgb(0 0 0 / 0.6)",
                boxShadow: "inset 1px 1px 0 rgb(255 255 255 / 0.25)",
                right: 0,
                bottom: 0,
                background: "#ffffff",
              },
              ref: (el) => createEffect(() => (el.style.background = state.bg)),
            }),
            Box({
              style: {
                position: "absolute",
                width: "16px",
                height: "16px",
                border: "1px solid rgb(0 0 0 / 0.6)",
                boxShadow: "inset 1px 1px 0 rgb(255 255 255 / 0.25)",
                left: 0,
                top: 0,
                background: "#000000",
                zIndex: 1,
              },
              ref: (el) => createEffect(() => (el.style.background = state.fg)),
            }),
          ),
          Box({
            style: {
              display: "grid",
              gridTemplateRows: "repeat(2, 1fr)",
              gridAutoFlow: "column",
              gridAutoColumns: "14px",
              gap: "2px",
              "& button": {
                appearance: "none",
                width: "14px",
                height: "14px",
                padding: 0,
                border: "1px solid rgb(0 0 0 / 0.55)",
                cursor: "var(--cursor-pointer)",
              },
              "& button:hover": {
                outline: "1px solid rgb(var(--c-accent) / 0.6)",
                outlineOffset: "1px",
              },
            },
            ref: (el) => {
              entry.paletteEl = /** @type {HTMLDivElement} */ (el);
              buildPaletteInto(el);
            },
          }),
        ),
      ),
    ),
    Statusbar(
      { style: { gap: "10px" } },
      Text(
        { color: "rgb(var(--c-fg) / 0.85)", minWidth: "60px" },
        () => state.statusText,
      ),
      Text(
        {
          color: "rgb(var(--c-fg) / 0.55)",
          fontVariantNumeric: "tabular-nums",
          minWidth: "70px",
        },
        () => state.coordsText,
      ),
      Box({ style: { flex: "1 1 auto" } }),
      ShareStatus({
        hidden: true,
        ref: (el) => {
          entry.shareStatusEl = el;
          el.addEventListener("click", () => entry.shareInfo?.toggle());
        },
      }),
    ),
  );
}

function toolBtn(entry, { id, title, path }) {
  return ToolBtn(
    {
      "data-tool": id,
      // state ride inside style so writeStyleProp sees it (passthrough
      // splitting in primitives.js doesn't lift `state` out of the rest
      // bag). Reactive on entry.state.tool so the `is-active` flips
      // live as the user changes tools.
      style: () => ({
        state: entry.state.tool === id ? "active" : null,
      }),
      ref: (el) => {
        tooltip(el, title);
        el.addEventListener("click", () => {
          activateWindow(entry.win);
          setTool(entry, id);
        });
      },
    },
    svgPath(path),
  );
}

function sizeBtn(entry, { size, title, indicator }) {
  return SizeBtn(
    {
      "data-size": size,
      style: () => ({
        state: entry.state.size === size ? "active" : null,
      }),
      ref: (el) => {
        tooltip(el, title);
        el.addEventListener("click", () => {
          activateWindow(entry.win);
          setSize(entry, size);
        });
      },
    },
    // Center bar — height encodes brush thickness, width fills 80% of
    // the button's content area. (The legacy `.paint-size span` CSS
    // rule was a dead selector because the inner element was a `div`,
    // not a `span` — the supplied baseline PNG shows visible bars, so
    // we restore that intent here in the inline style.)
    Box({
      style: {
        display: "block",
        width: "80%",
        background: "rgb(var(--c-fg) / 0.85)",
        borderRadius: "1px",
        height: indicator + "px",
      },
    }),
  );
}

function handleEl(entry, { edge, tooltip: tip }) {
  return Handle({
    "data-edge": edge,
    ref: (el) => {
      tooltip(el, tip);
      entry.handleEls.push(/** @type {HTMLDivElement} */ (el));
      wireResizeHandle(entry, /** @type {HTMLDivElement} */ (el), edge);
    },
  });
}

// Inline SVG glyph for a tool button. The icons are bespoke to Paint
// (not part of any registered set), so we keep them inline here rather
// than promoting to css/icons.css.
function svgPath(d) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", d);
  svg.appendChild(path);
  return svg;
}

// Build the Win95 28-color palette into `root`. Click handler is wired
// once on the parent; left-click sets fg, right-click sets bg.
function buildPaletteInto(root) {
  for (const [dark, light] of PALETTE) {
    for (const color of [dark, light]) {
      const b = document.createElement("button");
      b.type = "button";
      b.style.background = color;
      b.title = color;
      b.dataset.color = color;
      root.appendChild(b);
    }
  }
}

function swapSwatches(entry) {
  const t = entry.state.fg;
  setFg(entry, entry.state.bg);
  setBg(entry, t);
}

// ── Window wiring ─────────────────────────────────────────────────────
// Called from show()'s setup callback after mountWindow has stamped the
// cb-window body AND the declarative tree has populated the canvas/
// palette refs. Sharing is triggered from the document-window menu
// (paintDocumentCfg.extraMenuItems), not from here.
async function wirePaintWindow(entry) {
  const win = entry.win;
  if (!entry.base || !entry.baseCtx || !entry.preview || !entry.previewCtx) {
    throw new Error("[paint] canvas refs missing after mount");
  }
  entry.baseCtx.imageSmoothingEnabled = false;
  entry.previewCtx.imageSmoothingEnabled = false;

  // White ground so saves/picks see solid pixels (and the eraser has
  // something to overwrite to). Replaced by loadInto if the file
  // already has bytes.
  entry.baseCtx.fillStyle = entry.state.bg;
  entry.baseCtx.fillRect(0, 0, entry.base.width, entry.base.height);

  // Peer windows have no backing file — sync brings down the board.
  if (!entry.isPeer) await loadInto(entry);

  // Per-window undo history over the base bitmap. Snapshots are full
  // ImageData; restore blits them back. Disabled for read-only/peer
  // windows and while sharing — a local snapshot restore wouldn't
  // propagate to peers and would desync the shared board.
  entry.history = createHistory({
    snapshot: () => entry.baseCtx.getImageData(0, 0, entry.base.width, entry.base.height),
    restore: (img) => {
      entry.baseCtx.putImageData(img, 0, 0);
      clearPreview(entry);
      scheduleSave(entry);
    },
    max: UNDO_LIMIT,
    enabled: () => !entry.readOnly && !entry.share,
  });
  entry.win._history = entry.history;

  // Color palette — single delegated listener on the parent so we don't
  // pay per-swatch handlers. mousedown so right-click → bg works (the
  // browser's contextmenu fires on right mousedown).
  const palette = entry.paletteEl;
  if (palette) {
    palette.addEventListener("mousedown", (e) => {
      const target = /** @type {HTMLElement} */ (e.target);
      const b = target.closest("button[data-color]");
      if (!b) return;
      e.preventDefault();
      activateWindow(win);
      const color = /** @type {HTMLElement} */ (b).dataset.color;
      if (e.button === 2) setBg(entry, color);
      else setFg(entry, color);
    });
    palette.addEventListener("contextmenu", (e) => e.preventDefault());
  }

  // Canvas drawing
  entry.base.addEventListener("pointerdown", (e) => {
    activateWindow(win);
    onPointerDown(entry, e);
  });
  entry.base.addEventListener("pointermove", (e) => onPointerMove(entry, e));
  entry.base.addEventListener("pointerup", (e) => onPointerUp(entry, e));
  entry.base.addEventListener("pointercancel", (e) => onPointerUp(entry, e));
  entry.base.addEventListener("contextmenu", (e) => e.preventDefault());

  wireHandleProximity(entry);
  positionHandles(entry);

  win.setKeyHandler((e) => onKey(entry, e));

  // Follow rename/move from any source (menu, Filer, peer sync) so the
  // visible label and the path we save to both stay in sync. onGone
  // closes the now-orphaned window. Peer windows have no file to follow.
  if (!entry.isPeer) {
    entry.unfollow = followById(
      entry.id,
      /** @type {any} */ ({
        onPath: (newPath) => {
          entry.state.path = newPath;
          updateTitle(entry);
        },
        onGone: () => {
          entry.unfollow?.();
          hideWindowGroup(entry.win);
        },
      }),
    );
  }
}

function updateTitle(entry) {
  entry.win.setTitle(pathLabel(entry.state.path));
}

// ── Persistence ──────────────────────────────────────────────────────
async function loadInto(entry) {
  let body = "";
  try {
    const rec = await readById(entry.id);
    body = rec?.body || "";
  } catch {
    body = "";
  }
  if (!body) return;
  // Data URL → Image → drawImage. Resize the canvas to match the source
  // before drawing so larger files (Cam snapshots, imports) aren't cut
  // off at the legacy 480×320 default. Wait for decode so the canvas
  // isn't blank on the first paint.
  await new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        resizeCanvas(entry, img.naturalWidth, img.naturalHeight);
        // Setting width/height on a canvas clears it — repaint the
        // background swatch first so any transparency in the source
        // doesn't bleed through to a black void.
        entry.baseCtx.fillStyle = entry.state.bg;
        entry.baseCtx.fillRect(0, 0, entry.base.width, entry.base.height);
        entry.baseCtx.drawImage(img, 0, 0);
      } catch (err) {
        console.error("[paint] draw failed:", err);
      }
      resolve(null);
    };
    img.onerror = () => resolve(null);
    img.src = body;
  });
}

// Set the base + preview canvases to the given pixel dimensions. The wrap
// stays at its grid-cell size — when the cell is smaller than the canvas
// the wrap's overflow:auto scrolls; when larger, empty paper shows around
// the canvas. Clears the undo stack — the prior snapshots are stale at
// the new size.
function resizeCanvas(entry, w, h) {
  if (entry.base.width !== w) entry.base.width = w;
  if (entry.base.height !== h) entry.base.height = h;
  if (entry.preview.width !== w) entry.preview.width = w;
  if (entry.preview.height !== h) entry.preview.height = h;
  entry.baseCtx.imageSmoothingEnabled = false;
  entry.previewCtx.imageSmoothingEnabled = false;
  // Prior snapshots are stale at the new dimensions — putImageData can't
  // re-blit them cleanly, so drop the history.
  entry.history?.clear();
  positionHandles(entry);
}

// Resize the canvas while preserving existing pixels — new area is
// painted with the current background color (MS Paint convention), and
// pixels beyond the new dims are cropped. Pushes an undo snapshot first
// so the user can revert.
function preserveResize(entry, w, h) {
  if (entry.readOnly) return;
  pushUndo(entry);
  // Stash the existing pixels at their current dims; setting canvas.width
  // clears the bitmap, so we have to capture first and re-stamp after.
  const oldW = entry.base.width;
  const oldH = entry.base.height;
  const stash = entry.baseCtx.getImageData(0, 0, oldW, oldH);
  resizeCanvas(entry, w, h);
  // Paint the whole new surface with bg first so any newly-revealed
  // area (when growing) isn't transparent.
  entry.baseCtx.fillStyle = entry.state.bg;
  entry.baseCtx.fillRect(0, 0, w, h);
  entry.baseCtx.putImageData(stash, 0, 0);
  scheduleSave(entry);
}

// Inset constant — matches the canvas's CSS top:1px / left:1px so the
// handles and outline preview align with the actual canvas edges.
const CANVAS_INSET = 1;
const HANDLE_HALF = 4; // half of handle box (7px + 1px border) ~ 4

function positionHandles(entry) {
  if (!entry.handleEls.length) return;
  const w = entry.base.width;
  const h = entry.base.height;
  for (const handle of entry.handleEls) {
    const edge = handle.dataset.edge;
    if (edge === "right") {
      handle.style.left = CANVAS_INSET + w - HANDLE_HALF + "px";
      handle.style.top = CANVAS_INSET + Math.round(h / 2) - HANDLE_HALF + "px";
    } else if (edge === "bottom") {
      handle.style.left = CANVAS_INSET + Math.round(w / 2) - HANDLE_HALF + "px";
      handle.style.top = CANVAS_INSET + h - HANDLE_HALF + "px";
    } else if (edge === "corner") {
      handle.style.left = CANVAS_INSET + w - HANDLE_HALF + "px";
      handle.style.top = CANVAS_INSET + h - HANDLE_HALF + "px";
    }
  }
}

function showResizeOutline(entry, w, h) {
  const o = entry.resizeOutlineEl;
  if (!o) return;
  o.hidden = false;
  o.style.width = w + "px";
  o.style.height = h + "px";
}
function hideResizeOutline(entry) {
  if (entry.resizeOutlineEl) entry.resizeOutlineEl.hidden = true;
}

const MIN_CANVAS_DIM = 8;
const MAX_CANVAS_DIM = 4000;
function clampDim(v) {
  return Math.max(MIN_CANVAS_DIM, Math.min(MAX_CANVAS_DIM, Math.round(v)));
}

// Show handles only when the pointer comes within HANDLE_NEAR_PX of one
// of them. Without this they'd appear whenever the user hovers anywhere
// inside the canvas wrap — distracting while drawing in open paper away
// from the edges.
const HANDLE_NEAR_PX = 28;
// While the user is mid-drag the wrap carries an internal "resizing" flag
// (used to mute pointer-proximity updates so a flailing pointer doesn't
// hide the handle being dragged). Lives as an element-private field so we
// don't pollute the DOM with a marker class.
function wireHandleProximity(entry) {
  const wrap = entry.canvasWrapEl;
  if (!wrap || !entry.handleEls.length) return;
  const handles = entry.handleEls;
  const update = (cx, cy) => {
    for (const handle of handles) {
      const r = handle.getBoundingClientRect();
      const hx = r.left + r.width / 2;
      const hy = r.top + r.height / 2;
      const dx = cx - hx;
      const dy = cy - hy;
      handle.classList.toggle(
        "is-near",
        dx * dx + dy * dy < HANDLE_NEAR_PX * HANDLE_NEAR_PX,
      );
    }
  };
  wrap.addEventListener("pointermove", (e) => {
    if (wrap._paintResizing) return;
    update(e.clientX, e.clientY);
  });
  wrap.addEventListener("pointerleave", () => {
    if (wrap._paintResizing) return;
    for (const handle of handles) handle.classList.remove("is-near");
  });
}

function wireResizeHandle(entry, handle, edge) {
  handle.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    activateWindow(entry.win);
    handle.setPointerCapture(e.pointerId);
    const wrap = entry.canvasWrapEl;
    if (wrap) wrap._paintResizing = true;
    // Force ALL handles visible during the drag — the canvas's two extra
    // edge handles should stay visible even as the dragged one moves
    // away from the pointer. (Replaces the legacy
    // `.paint-canvas-wrap.is-resizing .paint-handle { opacity: 1 }` rule.)
    for (const h of entry.handleEls) h.classList.add("is-near");
    const startW = entry.base.width;
    const startH = entry.base.height;
    const startX = e.clientX;
    const startY = e.clientY;
    let newW = startW;
    let newH = startH;
    showResizeOutline(entry, newW, newH);

    const onMove = (ev) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (edge === "right" || edge === "corner") newW = clampDim(startW + dx);
      if (edge === "bottom" || edge === "corner") newH = clampDim(startH + dy);
      showResizeOutline(entry, newW, newH);
      setCoords(entry, newW, newH);
    };
    const onUp = (ev) => {
      handle.removeEventListener("pointermove", onMove);
      handle.removeEventListener("pointerup", onUp);
      handle.removeEventListener("pointercancel", onUp);
      handle.releasePointerCapture?.(ev.pointerId);
      if (wrap) wrap._paintResizing = false;
      hideResizeOutline(entry);
      if (newW !== startW || newH !== startH) {
        preserveResize(entry, newW, newH);
      }
    };
    handle.addEventListener("pointermove", onMove);
    handle.addEventListener("pointerup", onUp);
    handle.addEventListener("pointercancel", onUp);
  });
}

function flushSave(entry) {
  if (!entry) return;
  if (entry.saveTimer) {
    clearTimeout(entry.saveTimer);
    entry.saveTimer = null;
  }
  if (!entry.base || !entry.state.path) return;
  if (!isWritablePath(entry.state.path)) return;
  // While the canvas is shared the bits don't belong to one file — peers'
  // strokes would overwrite the user's local image. Saves resume once
  // they Leave the board.
  if (entry.share) return;
  const body = entry.base.toDataURL("image/png");
  writeById(entry.id, { type: "image", creator: "paint", body }).catch((err) => {
    console.error("[paint] save failed:", err);
  });
}

function scheduleSave(entry) {
  if (entry.share) return;
  markDocumentEdited(entry.win);
  if (entry.saveTimer) clearTimeout(entry.saveTimer);
  entry.saveTimer = setTimeout(() => flushSave(entry), SAVE_DEBOUNCE_MS);
}

// ── Coordinate helpers ───────────────────────────────────────────────
// Canvas dimensions adapt to whatever file is loaded (default 480×320,
// but Cam snapshots and imports can be anything). The rect/intrinsic
// ratio handles either case; we still floor to integer pixels so the
// crisp-pixel look isn't ruined by half-lit edges.
function px(entry, e) {
  const r = entry.base.getBoundingClientRect();
  return {
    x: Math.floor(((e.clientX - r.left) * entry.base.width) / r.width),
    y: Math.floor(((e.clientY - r.top) * entry.base.height) / r.height),
  };
}

function activeColor(entry) {
  return entry.button === 2 ? entry.state.bg : entry.state.fg;
}

function setStatus(entry, text) {
  entry.state.statusText = text;
}
function setCoords(entry, x, y) {
  entry.state.coordsText = `${x}, ${y}`;
}

// ── Undo ─────────────────────────────────────────────────────────────
// Every drawing operation calls pushUndo first (records the pre-op
// bitmap), so this is also the single funnel for "the canvas changed" —
// schedule a debounced save here too.
function pushUndo(entry) {
  entry.history?.record();
  scheduleSave(entry);
}
function clearAll(entry) {
  if (entry.readOnly) return;
  pushUndo(entry);
  entry.baseCtx.fillStyle = entry.state.bg;
  entry.baseCtx.fillRect(0, 0, entry.base.width, entry.base.height);
  if (entry.share && entry.shareMod) {
    entry.shareMod.broadcastStroke(entry, {
      strokeId: newStrokeId(),
      tool: "clear",
      color: "#ffffff",
      size: 1,
    });
  }
}

// ── Drawing primitives ───────────────────────────────────────────────
// stampLine / strokeRect / strokeEllipse / floodFillCtx / pickColorAtCtx
// come from drawing.js. They're also called from strokes.js when
// replaying peer strokes in shared mode.

function clearPreview(entry) {
  entry.previewCtx.clearRect(0, 0, entry.preview.width, entry.preview.height);
}

// ── Pointer handling ─────────────────────────────────────────────────
function startDraft(entry, tool, color, size) {
  if (!entry.share) return null;
  return { strokeId: newStrokeId(), tool, color, size };
}

function onPointerDown(entry, e) {
  if (entry.readOnly) return; // peer with no host present — view only
  if (e.button !== 0 && e.button !== 2) return;
  entry.base.setPointerCapture(e.pointerId);
  entry.drawing = true;
  entry.button = e.button;
  const { x, y } = px(entry, e);
  entry.startX = entry.lastX = x;
  entry.startY = entry.lastY = y;

  const color = activeColor(entry);

  if (entry.state.tool === "picker") {
    const c = pickColorAtCtx(entry.baseCtx, x, y);
    if (entry.button === 2) setBg(entry, c);
    else setFg(entry, c);
    entry.drawing = false;
    return;
  }

  if (entry.state.tool === "fill") {
    pushUndo(entry);
    floodFillCtx(entry.baseCtx, x, y, color);
    entry.drawing = false;
    if (entry.share) {
      // Fill is one-shot — broadcast a single-point envelope so peers
      // replay the same flood from the same seed pixel.
      broadcastDraft(entry, { tool: "fill", color, size: 1, point: { x, y } });
    }
    return;
  }

  // Stroke tools: snapshot once at the start so the whole drag is one
  // undoable step. Pencil/brush/eraser draw onto the base immediately;
  // shape tools draw onto the preview and only commit on pointerup.
  pushUndo(entry);
  const tool = entry.state.tool;
  if (tool === "pencil" || tool === "brush" || tool === "eraser") {
    const size = tool === "pencil" ? 1 : entry.state.size;
    const c = tool === "eraser" ? entry.state.bg : color;
    stampLine(entry.baseCtx, x, y, x, y, c, size);
    if (entry.share) {
      // Eraser is wire-coded as a tool with color=white (applyStroke
      // honors that). entry.state.bg is forced white at the start of
      // sharing so the local and remote pixels stay in lockstep.
      entry.draft = startDraft(
        entry,
        tool,
        tool === "eraser" ? "#ffffff" : color,
        size,
      );
      if (entry.draft) entry.draft.points = [{ x, y }];
    }
    return;
  }

  if (tool === "line" || tool === "rect" || tool === "ellipse") {
    if (entry.share) {
      entry.draft = startDraft(entry, tool, color, entry.state.size);
      if (entry.draft) {
        entry.draft.start = { x, y };
        entry.draft.end = { x, y };
      }
    }
  }
}

function onPointerMove(entry, e) {
  const { x, y } = px(entry, e);
  setCoords(entry, x, y);

  // Throttled cursor pulse — always while sharing, even if we're not
  // mid-stroke, so peers can see us hovering.
  if (entry.share && entry.shareMod) entry.shareMod.broadcastCursor(entry, x, y);

  if (!entry.drawing) return;

  const color = activeColor(entry);
  const tool = entry.state.tool;

  if (tool === "pencil" || tool === "brush" || tool === "eraser") {
    const size = tool === "pencil" ? 1 : entry.state.size;
    const c = tool === "eraser" ? entry.state.bg : color;
    stampLine(entry.baseCtx, entry.lastX, entry.lastY, x, y, c, size);
    if (entry.draft) entry.draft.points.push({ x, y });
    entry.lastX = x;
    entry.lastY = y;
    return;
  }

  // Shape tools — repaint the preview from scratch each frame.
  clearPreview(entry);
  if (tool === "line") {
    stampLine(entry.previewCtx, entry.startX, entry.startY, x, y, color, entry.state.size);
  } else if (tool === "rect") {
    strokeRect(entry.previewCtx, entry.startX, entry.startY, x, y, color, entry.state.size);
  } else if (tool === "ellipse") {
    strokeEllipse(entry.previewCtx, entry.startX, entry.startY, x, y, color, entry.state.size);
  }
  if (entry.draft) entry.draft.end = { x, y };
}

function onPointerUp(entry, e) {
  if (!entry.drawing) return;
  entry.drawing = false;
  entry.base.releasePointerCapture?.(e.pointerId);

  // Commit any pending shape preview to the base canvas, then wipe it.
  const tool = entry.state.tool;
  if (tool === "line" || tool === "rect" || tool === "ellipse") {
    entry.baseCtx.drawImage(entry.preview, 0, 0);
    clearPreview(entry);
    // Shape drag mutated only the preview during move; commit means the
    // base now differs from the last undo snapshot — schedule a save.
    scheduleSave(entry);
  }

  if (entry.draft) {
    broadcastDraft(entry, entry.draft);
    entry.draft = null;
  }
}

function broadcastDraft(entry, draft) {
  if (!entry.share || !entry.shareMod) return;
  entry.shareMod.broadcastStroke(entry, draft);
}

// ── UI plumbing ──────────────────────────────────────────────────────
function setTool(entry, tool) {
  entry.state.tool = tool;
  setStatus(entry, toolLabel(tool));
}

function setSize(entry, size) {
  entry.state.size = size;
}

function setFg(entry, hex) {
  entry.state.fg = hex;
}
function setBg(entry, hex) {
  entry.state.bg = hex;
}

function toolLabel(tool) {
  return (
    {
      pencil: "Pencil",
      brush: "Brush",
      eraser: "Eraser",
      fill: "Fill",
      picker: "Pick color",
      line: "Line",
      rect: "Rectangle",
      ellipse: "Ellipse",
    }[tool] || "Paint"
  );
}

function onKey(entry, e) {
  if (isTextInput(e)) return false;
  if (e.metaKey || e.ctrlKey) {
    if (historyKeydown(entry.history, e)) return true;
    return false;
  }
  if (e.altKey) return false;
  switch (e.key.toLowerCase()) {
    case "p":
      setTool(entry, "pencil");
      return true;
    case "b":
      setTool(entry, "brush");
      return true;
    case "e":
      setTool(entry, "eraser");
      return true;
    case "f":
      setTool(entry, "fill");
      return true;
    case "k":
      setTool(entry, "picker");
      return true;
    case "l":
      setTool(entry, "line");
      return true;
    case "r":
      setTool(entry, "rect");
      return true;
    case "o":
      setTool(entry, "ellipse");
      return true;
    case "delete":
    case "backspace":
      clearAll(entry);
      return true;
  }
  return false;
}

// ── Sharing ──────────────────────────────────────────────────────────
// The share dialogs + host/peer orchestration live in create()
// (onShareClick / mountPeerWindow / openUrl). The helpers below do the
// per-session canvas work and bridge y-session status updates to the
// window chrome.

// Shared canvas prep: resize to 800×500, white fill, clear preview,
// force bg white, size the cursor overlay.
function prepCanvas(entry) {
  // Flush any pending writes so the local file holds the pre-share
  // canvas — joining replaces the in-memory bitmap, but the file is
  // still there to reopen after Leave. (Peer windows have no file.)
  flushSave(entry);

  // Normalize to a known canvas size so peers paint at the same coords.
  // Fresh white surface for everyone — easier than negotiating dims at
  // join time.
  resizeCanvas(entry, 800, 500);
  entry.baseCtx.fillStyle = "#ffffff";
  entry.baseCtx.fillRect(0, 0, entry.base.width, entry.base.height);
  clearPreview(entry);
  // Force bg to white so the local eraser matches the shared wire color
  // (applyStroke hardcodes white for the 'eraser' tool).
  setBg(entry, "#ffffff");

  // Cursor overlay tracks the base dims and stays on top until Leave.
  entry.cursors.width = entry.base.width;
  entry.cursors.height = entry.base.height;
  entry.cursors.style.width = entry.base.width + "px";
  entry.cursors.style.height = entry.base.height + "px";
  entry.cursors.hidden = false;
}

function onStart(entry, mod) {
  mod.startCursorLoop(entry, entry.cursors);
}

function onStop(entry, mod) {
  mod.stopCursorLoop(entry, entry.cursors);
  entry.shareMod = null;
  entry.readOnly = false;
  entry.cursors.hidden = true;
  try {
    entry.shareInfo?.close();
  } catch {}
  entry.shareInfo = null;
  entry.shareStatusEl?.clear();
  if (entry.isPeer) {
    // Transient peer window — leaving ends its life.
    try {
      entry.win.dataset.closed = "1";
    } catch {}
    hideWindowGroup(entry.win);
  } else {
    // Resume saves now that the canvas is local again.
    scheduleSave(entry);
  }
}

// Host: mint invite URL, return it.
async function beginSharingHost(entry, shareModuleFn) {
  prepCanvas(entry);
  const mod = await shareModuleFn();
  entry.shareMod = mod;
  const link = await mod.startHost(entry, {
    onStart: () => onStart(entry, mod),
    onStatus: (s) => onShareStatus(entry, s),
    onStop: () => onStop(entry, mod),
  });
  return link;
}

// Peer: join via descriptor, gate chrome reveal on first status.
async function beginSharingPeer(entry, descriptor, shareModuleFn) {
  prepCanvas(entry);
  const mod = await shareModuleFn();
  entry.shareMod = mod;
  await mod.startPeer(entry, descriptor, {
    onStart: () => onStart(entry, mod),
    onStatus: (s) => onShareStatus(entry, s),
    onStop: () => onStop(entry, mod),
  });
}

// Bridge a y-session status update to the window chrome. Host stays
// editable; a peer can draw only while a host is present, and the status
// indicator narrates the connecting / connected / disconnected states.
function onShareStatus(entry, s) {
  const { role, state, memberCount, hostName, hostDocName } = s;
  entry.shareStatusEl?.set({ role, state, memberCount, hostName });
  entry.shareInfo?.update(s);
  if (role !== "peer") return;
  entry.readOnly = state !== "connected";
  // Peer windows have no file — title them with the host's document name
  // once it arrives.
  if (hostDocName && entry.win) entry.win.setTitle(hostDocName);
}

// (Lifecycle listeners — TOPIC_BEFORE_CLOSE and pagehide — are registered
// inside create()'s bindLifecycleListeners() so they're scoped to each
// factory instance and torn down on quit().)
