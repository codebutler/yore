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

import { importCss } from "../../css-import.js";
// Adopted into this window's shadow root by mountWindow (via the manifest's
// `styles`), not the global document — the window is isolated, so the
// page's CSS can't leak in and ours can't leak out. Tokens/cursor vars
// still inherit through the boundary; the shared base + glyphs come from
// js/app-styles.js. Kept as a promise; resolveAppSheets awaits it.
const styleSheet = importCss(import.meta.url, "./style.css");

import { tooltip } from "../../tooltip.js";
import { showWindowGroup, hideWindowGroup, TOPIC_BEFORE_CLOSE } from "../../window-actions.js";
import { on as busOn } from "../../bus.js";
import { activateWindow } from "../../windows.js";
import { isTextInput } from "../../keyboard.js";
import { mountWindow, getAllInstanceWindows } from "../../app-mount.js";
import { loadTemplate } from "../../template-loader.js";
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
import { buildPalette } from "./palette.js";
import { newStrokeId } from "./strokes.js";

const SAVE_DEBOUNCE_MS = 600;
const UNDO_LIMIT = 24;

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
  // user’s own files are never touched (mirrors Text’s peer windows). The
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
      styles: [styleSheet],
      body: () => loadTemplate("js/apps/paint/template.html", "tpl-paint"),
      setup: (mountedWin, root) => {
        const entry = newEntry(null);
        entry.win = mountedWin;
        entry.root = root;
        entry.isPeer = true;
        entry.readOnly = true; // view-only until a host is present
        mountedWin._instance = entry;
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

  function livePaints() {
    return getAllInstanceWindows("paint");
  }
  function isWinVisible(win) {
    return !win.classList.contains("minimized") && !win.dataset.closed;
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
      styles: [styleSheet],
      body: () => loadTemplate("js/apps/paint/template.html", "tpl-paint"),
      setup: (mountedWin, root) => {
        const entry = newEntry(entryStat.path);
        entry.win = mountedWin;
        entry.root = root;
        entry.id = id;
        mountedWin._instance = entry;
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

function newEntry(path) {
  return {
    win: null,
    // Shadow root of this window's cb-body — captured in the setup
    // callback. All body queries go through this (the window is isolated),
    // never `entry.win.querySelector`.
    root: null,
    path,
    // Canvas refs filled in by buildPaintWindow.
    base: null,
    baseCtx: null,
    preview: null,
    previewCtx: null,
    cursors: null,
    // Tool/color state (per-window so two paintings can carry different
    // tool selections without stepping on each other).
    tool: "pencil",
    size: 1,
    fg: "#000000",
    bg: "#ffffff",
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
    saveTimer: null,
    // Set by share.js when this entry is the active shared canvas.
    share: null,
    // Holds the lazily-loaded share module while sharing is active so
    // module-level drawing helpers (broadcastDraft, clearAll, etc.) can
    // call it without a module-global reference.
    shareMod: null,
    // Transient peer windows (joined someone else's board) have no file
    // and go read-only whenever the host isn't present.
    isPeer: false,
    readOnly: false,
  };
}

function pathLabel(path) {
  const base = path.slice(path.lastIndexOf("/") + 1);
  return base.replace(/\.[^.]+$/, "") || "Paint";
}

// ── Window wiring ─────────────────────────────────────────────────────
// Called from show()'s setup: callback after mountWindow has already
// stamped the cb-window body. Sharing is triggered from the document-
// window menu (paintDocumentCfg.extraMenuItems), not from here.
async function wirePaintWindow(entry) {
  const win = entry.win;
  const root = entry.root;
  entry.base = root.querySelector(".paint-canvas");
  entry.baseCtx = entry.base.getContext("2d");
  entry.preview = root.querySelector(".paint-preview");
  entry.previewCtx = entry.preview.getContext("2d");
  entry.cursors = root.querySelector(".paint-cursors");
  entry.shareStatus = root.querySelector("cb-share-status");
  entry.shareStatus?.addEventListener("click", () => entry.shareInfo?.toggle());
  entry.baseCtx.imageSmoothingEnabled = false;
  entry.previewCtx.imageSmoothingEnabled = false;

  // White ground so saves/picks see solid pixels (and the eraser has
  // something to overwrite to). Replaced by loadInto if the file
  // already has bytes.
  entry.baseCtx.fillStyle = entry.bg;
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

  // Tool palette
  root.querySelector(".paint-tools").addEventListener("click", (e) => {
    const b = e.target.closest(".paint-tool");
    if (!b) return;
    activateWindow(win);
    setTool(entry, b.dataset.tool);
  });

  // Brush sizes
  root.querySelector(".paint-sizes").addEventListener("click", (e) => {
    const b = e.target.closest(".paint-size");
    if (!b) return;
    activateWindow(win);
    setSize(entry, Number(b.dataset.size));
  });

  // Color palette
  const palette = root.querySelector(".paint-palette");
  buildPalette(palette);
  palette.addEventListener("mousedown", (e) => {
    const b = e.target.closest("button[data-color]");
    if (!b) return;
    e.preventDefault();
    activateWindow(win);
    if (e.button === 2) setBg(entry, b.dataset.color);
    else setFg(entry, b.dataset.color);
  });
  palette.addEventListener("contextmenu", (e) => e.preventDefault());

  // Click the swatch stack to swap fg/bg.
  root.querySelector(".paint-current").addEventListener("click", () => {
    const t = entry.fg;
    setFg(entry, entry.bg);
    setBg(entry, t);
  });

  // Canvas drawing
  entry.base.addEventListener("pointerdown", (e) => {
    activateWindow(win);
    onPointerDown(entry, e);
  });
  entry.base.addEventListener("pointermove", (e) => onPointerMove(entry, e));
  entry.base.addEventListener("pointerup", (e) => onPointerUp(entry, e));
  entry.base.addEventListener("pointercancel", (e) => onPointerUp(entry, e));
  entry.base.addEventListener("contextmenu", (e) => e.preventDefault());

  wireResizeHandles(entry);
  wireHandleProximity(entry);
  positionHandles(entry);

  win.setKeyHandler((e) => onKey(entry, e));
  setTool(entry, "pencil");
  setSize(entry, 1);
  setStatus(entry, toolLabel(entry));

  // Document menu's "Revert to ▸" (VFS version history). Disabled while
  // the canvas is shared (peers' strokes don't belong to one file) and
  // for peer windows (no file). apply() redraws the restored data URL
  // through the normal load path; pushUndo first so the pre-revert
  // canvas stays one Ctrl+Z away (when the dimensions didn't change —
  // a resize clears the stale stack as usual).
  if (!entry.isPeer) {
    entry.win._revert = {
      enabled: () => !entry.share && isWritablePath(entry.path),
      flush: () => flushSave(entry),
      apply: async () => {
        pushUndo(entry);
        await loadInto(entry);
      },
    };
  }

  // Follow rename/move from any source (menu, Filer, peer sync) so the
  // visible label and the path we save to both stay in sync. onGone
  // closes the now-orphaned window. Peer windows have no file to follow.
  if (!entry.isPeer) {
    entry.unfollow = followById(
      entry.id,
      /** @type {any} */ ({
        onPath: (newPath) => {
          entry.path = newPath;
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
  entry.win.setTitle(pathLabel(entry.path));
}

// ── Persistence ──────────────────────────────────────────────────────
async function loadInto(entry) {
  let body = "";
  try {
    const rec = await readById(entry.id);
    body = rec.body || "";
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
        entry.baseCtx.fillStyle = entry.bg;
        entry.baseCtx.fillRect(0, 0, entry.base.width, entry.base.height);
        entry.baseCtx.drawImage(img, 0, 0);
      } catch (err) {
        console.error("[paint] draw failed:", err);
      }
      resolve();
    };
    img.onerror = () => resolve();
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
  // Keep the (shared-mode) cursor overlay in lockstep with the base dims so
  // it never sticks out past the canvas and holds the wrap's scroll region
  // open. Harmless when hidden — display:none means it isn't in the layout.
  if (entry.cursors) {
    if (entry.cursors.width !== w) entry.cursors.width = w;
    if (entry.cursors.height !== h) entry.cursors.height = h;
    entry.cursors.style.width = w + "px";
    entry.cursors.style.height = h + "px";
  }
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
  entry.baseCtx.fillStyle = entry.bg;
  entry.baseCtx.fillRect(0, 0, w, h);
  entry.baseCtx.putImageData(stash, 0, 0);
  scheduleSave(entry);
}

// Inset constant — matches the canvas's CSS top:1px / left:1px so the
// handles and outline preview align with the actual canvas edges.
const CANVAS_INSET = 1;
const HANDLE_HALF = 4; // half of handle box (7px + 1px border) ~ 4

function positionHandles(entry) {
  if (!entry.root) return;
  const w = entry.base.width;
  const h = entry.base.height;
  const handles = entry.root.querySelectorAll(".paint-handle");
  for (const handle of handles) {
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
  const o = entry.root?.querySelector(".paint-resize-outline");
  if (!o) return;
  o.hidden = false;
  o.style.width = w + "px";
  o.style.height = h + "px";
}
function hideResizeOutline(entry) {
  const o = entry.root?.querySelector(".paint-resize-outline");
  if (o) o.hidden = true;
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
function wireHandleProximity(entry) {
  const wrap = entry.root.querySelector(".paint-canvas-wrap");
  if (!wrap) return;
  const handles = [...entry.root.querySelectorAll(".paint-handle")];
  const update = (cx, cy) => {
    for (const h of handles) {
      const r = h.getBoundingClientRect();
      const hx = r.left + r.width / 2;
      const hy = r.top + r.height / 2;
      const dx = cx - hx;
      const dy = cy - hy;
      h.classList.toggle("is-near", dx * dx + dy * dy < HANDLE_NEAR_PX * HANDLE_NEAR_PX);
    }
  };
  wrap.addEventListener("pointermove", (e) => {
    if (wrap.classList.contains("is-resizing")) return;
    update(e.clientX, e.clientY);
  });
  wrap.addEventListener("pointerleave", () => {
    if (wrap.classList.contains("is-resizing")) return;
    for (const h of handles) h.classList.remove("is-near");
  });
}

// Per-edge resize-handle tooltips. The handles live inside the shadow root,
// where the global `data-tooltip` pointerover delegate (which closest()s
// from a retargeted document event) can't see them — so wire each via the
// direct tooltip() API instead of a template attribute.
const HANDLE_TOOLTIPS = { right: "Resize width", bottom: "Resize height", corner: "Resize canvas" };

function wireResizeHandles(entry) {
  for (const handle of entry.root.querySelectorAll(".paint-handle")) {
    const edge = handle.dataset.edge;
    tooltip(handle, HANDLE_TOOLTIPS[edge] || "Resize canvas");
    handle.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      activateWindow(entry.win);
      handle.setPointerCapture(e.pointerId);
      const wrap = entry.root.querySelector(".paint-canvas-wrap");
      wrap?.classList.add("is-resizing");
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
        wrap?.classList.remove("is-resizing");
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
}

function flushSave(entry) {
  if (entry.saveTimer) {
    clearTimeout(entry.saveTimer);
    entry.saveTimer = null;
  }
  if (!entry.base || !entry.path) return;
  if (!isWritablePath(entry.path)) return;
  // While the canvas is shared the bits don't belong to one file — peers'
  // strokes would overwrite the user's local image. Saves resume once
  // they Leave the board.
  if (entry.share) return;
  const body = entry.base.toDataURL("image/png");
  // Returned so the document menu's Revert flow can await the flush
  // before restoring a version (fire-and-forget callers ignore it).
  return writeById(entry.id, { type: "image", creator: "paint", body }).catch((err) => {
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
  return entry.button === 2 ? entry.bg : entry.fg;
}

function setStatus(entry, text) {
  const s = entry.root?.querySelector(".paint-status");
  if (s) s.textContent = text;
}
function setCoords(entry, x, y) {
  const c = entry.root?.querySelector(".paint-coords");
  if (c) c.textContent = `${x}, ${y}`;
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
  entry.baseCtx.fillStyle = entry.bg;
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

  if (entry.tool === "picker") {
    const c = pickColorAtCtx(entry.baseCtx, x, y);
    if (entry.button === 2) setBg(entry, c);
    else setFg(entry, c);
    entry.drawing = false;
    return;
  }

  if (entry.tool === "fill") {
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
  if (entry.tool === "pencil" || entry.tool === "brush" || entry.tool === "eraser") {
    const size = entry.tool === "pencil" ? 1 : entry.size;
    const c = entry.tool === "eraser" ? entry.bg : color;
    stampLine(entry.baseCtx, x, y, x, y, c, size);
    if (entry.share) {
      // Eraser is wire-coded as a tool with color=white (applyStroke
      // honors that). entry.bg is forced white at the start of sharing
      // so the local and remote pixels stay in lockstep.
      entry.draft = startDraft(
        entry,
        entry.tool,
        entry.tool === "eraser" ? "#ffffff" : color,
        size,
      );
      entry.draft.points = [{ x, y }];
    }
    return;
  }

  if (entry.tool === "line" || entry.tool === "rect" || entry.tool === "ellipse") {
    if (entry.share) {
      entry.draft = startDraft(entry, entry.tool, color, entry.size);
      entry.draft.start = { x, y };
      entry.draft.end = { x, y };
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

  if (entry.tool === "pencil" || entry.tool === "brush" || entry.tool === "eraser") {
    const size = entry.tool === "pencil" ? 1 : entry.size;
    const c = entry.tool === "eraser" ? entry.bg : color;
    stampLine(entry.baseCtx, entry.lastX, entry.lastY, x, y, c, size);
    if (entry.draft) entry.draft.points.push({ x, y });
    entry.lastX = x;
    entry.lastY = y;
    return;
  }

  // Shape tools — repaint the preview from scratch each frame.
  clearPreview(entry);
  if (entry.tool === "line") {
    stampLine(entry.previewCtx, entry.startX, entry.startY, x, y, color, entry.size);
  } else if (entry.tool === "rect") {
    strokeRect(entry.previewCtx, entry.startX, entry.startY, x, y, color, entry.size);
  } else if (entry.tool === "ellipse") {
    strokeEllipse(entry.previewCtx, entry.startX, entry.startY, x, y, color, entry.size);
  }
  if (entry.draft) entry.draft.end = { x, y };
}

function onPointerUp(entry, e) {
  if (!entry.drawing) return;
  entry.drawing = false;
  entry.base.releasePointerCapture?.(e.pointerId);

  // Commit any pending shape preview to the base canvas, then wipe it.
  if (entry.tool === "line" || entry.tool === "rect" || entry.tool === "ellipse") {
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
  entry.tool = tool;
  entry.root.querySelectorAll(".paint-tool").forEach((b) => {
    b.classList.toggle("is-active", b.dataset.tool === tool);
  });
  const canvas = entry.base;
  if (canvas) {
    canvas.classList.remove("tool-fill", "tool-picker", "tool-eraser");
    if (tool === "fill") canvas.classList.add("tool-fill");
    if (tool === "picker") canvas.classList.add("tool-picker");
    if (tool === "eraser") canvas.classList.add("tool-eraser");
  }
  setStatus(entry, toolLabel(entry));
}

function setSize(entry, size) {
  entry.size = size;
  entry.root.querySelectorAll(".paint-size").forEach((b) => {
    b.classList.toggle("is-active", Number(b.dataset.size) === size);
  });
}

function setFg(entry, hex) {
  entry.fg = hex;
  const el = entry.root?.querySelector(".paint-swatch-fg");
  if (el) el.style.background = hex;
}
function setBg(entry, hex) {
  entry.bg = hex;
  const el = entry.root?.querySelector(".paint-swatch-bg");
  if (el) el.style.background = hex;
}

function toolLabel(entry) {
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
    }[entry.tool] || "Paint"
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

  // Normalize to a known canvas size so peers paint at the same coords,
  // but DON'T discard the artist's work — stash the current bitmap and
  // re-stamp it onto the normalized white surface (cropped if it was
  // larger than 800×500). The host seeds this baseline to peers in
  // beginSharingHost so late joiners see it too. Peer windows have a blank
  // canvas here, so the stash is a harmless no-op for them.
  const stash = document.createElement("canvas");
  stash.width = entry.base.width;
  stash.height = entry.base.height;
  stash.getContext("2d").drawImage(entry.base, 0, 0);

  resizeCanvas(entry, 800, 500);
  entry.baseCtx.fillStyle = "#ffffff";
  entry.baseCtx.fillRect(0, 0, entry.base.width, entry.base.height);
  entry.baseCtx.drawImage(stash, 0, 0);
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
  entry.shareStatus?.clear();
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
  // Seed the shared board with the host's current artwork as the baseline
  // image stroke. Strokes are append-only in the CRDT, so this is what
  // late-joining peers replay first — preserving what was on the canvas
  // when the host hit Share (instead of everyone starting blank).
  mod.broadcastStroke(entry, {
    strokeId: newStrokeId(),
    tool: "image",
    color: "#ffffff",
    size: 1,
    dataURL: entry.base.toDataURL("image/png"),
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
  entry.shareStatus?.set({ role, state, memberCount, hostName });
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
