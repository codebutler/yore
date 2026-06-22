// Burst — vector + bitmap graphics studio (Fireworks-inspired). Phase 1:
// shapes (rect/ellipse/line), select / move / resize with pixel-snap, a
// solid fill+stroke Properties panel, a Layers tree, delete, and z-order.
// Each opened `burst` file gets its own window keyed by VFS inode; the
// document is plain JSON (model.js / serialize.js) stored in the record body.
//
// Mirrors Paint's document-window wiring: debounced JSON saves flushed on
// close + pagehide, undo over serialized snapshots, VFS version-history
// revert, and inode rename-follow.

import { importCss } from "../../css-import.js";
const styleSheet = importCss(import.meta.url, "./style.css");

import { showWindowGroup, hideWindowGroup, TOPIC_BEFORE_CLOSE } from "../../window-actions.js";
import { on as busOn } from "../../bus.js";
import { activateWindow } from "../../windows.js";
import { mountWindow, getAllInstanceWindows } from "../../app-mount.js";
import { loadTemplate } from "../../template-loader.js";
import { markDocumentEdited } from "../../document-window.js";
import { createHistory, historyKeydown } from "../../undo-history.js";
import { followById } from "../../follow-by-id.js";
import { isTextInput } from "../../keyboard.js";
import {
  stat as vfsStat,
  mkdir as vfsMkdir,
  readById,
  writeById,
  write as vfsWrite,
  isWritablePath,
} from "../../vfs/index.js";
import {
  newDoc,
  bbox,
  createRect,
  createEllipse,
  createLine,
  normalizeBox,
  addObject,
  findById,
  removeById,
  topmostAt,
  moveObj,
  setBox,
  reorder,
  snapBox,
  snapPx,
} from "./model.js";
import { serialize, parse } from "./serialize.js";
import { renderDoc, drawSelection } from "./render.js";
import { createPanels } from "./panels.js";

const SAVE_DEBOUNCE_MS = 600;
const UNDO_LIMIT = 40;
const MIN_SIZE = 2;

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
  const burstDocumentCfg = {
    type: "burst",
    appLabel: "Burst",
    fileIcon: "px-shapes",
    folderIcon: "px-zap",
    draftBody: { type: "burst", creator: "burst", body: "" },
    open: (p) => show(p),
  };

  function liveBursts() {
    return getAllInstanceWindows("burst");
  }
  function isWinVisible(win) {
    return !win.classList.contains("minimized") && !win.dataset.closed;
  }
  function isVisible() {
    return liveBursts().some(isWinVisible);
  }

  let beforeCloseUnsub = null;
  const onPageHide = () => {
    for (const win of liveBursts()) flushSave(win._instance);
  };

  function bindLifecycleListeners() {
    if (beforeCloseUnsub) return;
    beforeCloseUnsub = busOn(TOPIC_BEFORE_CLOSE, (win) => {
      const entry = win._instance;
      if (!entry || win.getAttribute("app") !== "burst") return;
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
      if (getAllInstanceWindows("burst").length === 0) {
        const opened = await restoreDrafts(burstDocumentCfg);
        if (opened > 0) return;
      }
      target = await createDraft(burstDocumentCfg);
    }
    let entryStat = await vfsStat(target).catch(() => null);
    if (!entryStat) {
      if (!isWritablePath(target)) {
        console.warn("[burst] cannot open missing read-only file:", target);
        return;
      }
      await ensureParentFolders(target).catch(() => null);
      entryStat = await vfsWrite(target, { type: "burst", creator: "burst", body: "" });
    }
    const id = entryStat.id;
    const win = await mountWindow({
      app: "burst",
      instanceKey: id,
      title: "burst:" + id,
      label: pathLabel(entryStat.path),
      document: burstDocumentCfg,
      minimized: true,
      minWidth: 420,
      minHeight: 300,
      width: 760,
      height: 560,
      isolated: true,
      styles: [styleSheet],
      body: () => loadTemplate("js/apps/burst/template.html", "tpl-burst"),
      setup: (mountedWin, root) => {
        const entry = newEntry(entryStat.path);
        entry.win = mountedWin;
        entry.root = root;
        entry.id = id;
        mountedWin._instance = entry;
        entry.ready = wireBurstWindow(entry);
      },
    });
    await win._instance.ready;
    showWindowGroup(win);
  }

  function hide() {
    for (const win of liveBursts()) {
      if (isWinVisible(win)) {
        flushSave(win._instance);
        hideWindowGroup(win);
      }
    }
  }

  function openFile(entry) {
    if (entry?.path) show(entry.path);
  }

  function onQuit() {
    for (const win of liveBursts()) {
      const entry = win._instance;
      if (entry?.saveTimer) {
        clearTimeout(entry.saveTimer);
        entry.saveTimer = null;
      }
    }
    try {
      beforeCloseUnsub?.();
    } catch {}
    beforeCloseUnsub = null;
    window.removeEventListener("pagehide", onPageHide);
  }

  return { show, hide, isVisible, openFile, onQuit };
}

function newEntry(path) {
  return {
    win: null,
    root: null,
    path,
    id: null,
    doc: null,
    canvas: null,
    overlay: null,
    panels: null,
    tool: "select",
    snap: true,
    selectedId: null,
    saveTimer: null,
    history: null,
    unfollow: null,
    drag: null, // active interaction state, see onPointerDown
  };
}

function pathLabel(path) {
  const base = path.slice(path.lastIndexOf("/") + 1);
  return base.replace(/\.[^.]+$/, "") || "Burst";
}

// ── Window wiring ─────────────────────────────────────────────────────
async function wireBurstWindow(entry) {
  const root = entry.root;
  entry.canvas = root.querySelector(".burst-canvas");
  entry.overlay = root.querySelector(".burst-overlay");

  await loadDoc(entry);

  entry.panels = createPanels(root, {
    onFill: (c) => mutate(entry, (o) => (o.fill = { type: "solid", color: c })),
    onStroke: (c) => mutate(entry, (o) => o.stroke && (o.stroke.color = c)),
    onStrokeWidth: (n) => mutate(entry, (o) => o.stroke && (o.stroke.width = Math.max(0, n))),
    onOpacity: (n) => mutate(entry, (o) => (o.opacity = Math.max(0, Math.min(1, n)))),
    onSelect: (id) => selectObject(entry, id),
  });

  renderAll(entry);

  entry.history = createHistory({
    snapshot: () => serialize(entry.doc),
    restore: (state) => {
      entry.doc = parse(state);
      if (entry.selectedId != null && !findById(entry.doc, entry.selectedId)) {
        entry.selectedId = null;
      }
      renderAll(entry);
      scheduleSave(entry);
    },
    max: UNDO_LIMIT,
  });
  entry.win._history = entry.history;

  // Toolbox: tool buttons + snap toggle.
  root.querySelector(".burst-toolbox").addEventListener("click", (e) => {
    const tool = e.target.closest(".burst-tool");
    if (tool) {
      activateWindow(entry.win);
      setTool(entry, tool.dataset.tool);
      return;
    }
    if (e.target.closest(".burst-snap")) {
      entry.snap = !entry.snap;
      root.querySelector(".burst-snap").classList.toggle("is-active", entry.snap);
    }
  });

  // Pointer interaction lives on the overlay (top layer).
  entry.overlay.addEventListener("pointerdown", (e) => onPointerDown(entry, e));
  entry.overlay.addEventListener("pointermove", (e) => onPointerMove(entry, e));
  entry.overlay.addEventListener("pointerup", (e) => onPointerUp(entry, e));
  entry.overlay.addEventListener("pointercancel", (e) => onPointerUp(entry, e));

  entry.win.setKeyHandler((e) => onKey(entry, e));

  entry.win._revert = {
    enabled: () => isWritablePath(entry.path),
    flush: () => flushSave(entry),
    apply: async () => {
      entry.history?.record();
      await loadDoc(entry);
      entry.selectedId = null;
      renderAll(entry);
    },
  };

  entry.unfollow = followById(
    entry.id,
    /** @type {any} */ ({
      onPath: (newPath) => {
        entry.path = newPath;
        entry.win.setTitle(pathLabel(entry.path));
      },
      onGone: () => {
        entry.unfollow?.();
        hideWindowGroup(entry.win);
      },
    }),
  );

  setTool(entry, "select");
}

// ── Rendering ─────────────────────────────────────────────────────────
function selectedObj(entry) {
  return entry.selectedId != null ? findById(entry.doc, entry.selectedId)?.obj || null : null;
}

function renderAll(entry) {
  renderDoc(entry.canvas, entry.doc);
  const obj = selectedObj(entry);
  drawSelection(entry.overlay, entry.doc, entry.tool === "select" ? obj : null, 1);
  entry.panels.renderProps(obj);
  entry.panels.renderLayers(entry.doc, entry.selectedId);
  setStatus(entry, statusText(entry));
}

function statusText(entry) {
  const obj = selectedObj(entry);
  if (obj) {
    const b = bbox(obj);
    return `${obj.name}  ${Math.round(b.w)} × ${Math.round(b.h)}`;
  }
  return `${entry.doc.width} × ${entry.doc.height}`;
}

// ── Selection + mutation ──────────────────────────────────────────────
function selectObject(entry, id) {
  entry.selectedId = id;
  renderAll(entry);
}

// Apply a mutation to the selected object, then record undo + redraw + save.
function mutate(entry, fn) {
  const obj = selectedObj(entry);
  if (!obj) return;
  entry.history?.record();
  fn(obj);
  renderAll(entry);
  scheduleSave(entry);
}

// ── Pointer coordinate mapping ────────────────────────────────────────
function docPoint(entry, e) {
  const r = entry.canvas.getBoundingClientRect();
  const sx = entry.doc.width / r.width;
  const sy = entry.doc.height / r.height;
  return { x: (e.clientX - r.left) * sx, y: (e.clientY - r.top) * sy };
}

function maybeSnap(entry, v) {
  return entry.snap ? snapPx(v) : v;
}

// ── Pointer interaction ───────────────────────────────────────────────
function onPointerDown(entry, e) {
  if (e.button !== 0) return;
  activateWindow(entry.win);
  entry.overlay.setPointerCapture(e.pointerId);
  const p = docPoint(entry, e);

  if (entry.tool === "select") {
    // Resize handle? The overlay's handle rects carry data-handle.
    const handle = e.target?.dataset?.handle;
    const obj = selectedObj(entry);
    if (handle && obj) {
      entry.history?.record();
      entry.drag = { mode: "resize", handle, startBox: bbox(obj), recorded: true };
      return;
    }
    const hit = topmostAt(entry.doc, p.x, p.y);
    if (hit) {
      if (entry.selectedId !== hit.id) selectObject(entry, hit.id);
      entry.drag = { mode: "move", startX: p.x, startY: p.y, recorded: false };
    } else {
      if (entry.selectedId != null) selectObject(entry, null);
      entry.drag = null;
    }
    return;
  }

  // Shape tools: the object isn't created until the pointer actually drags
  // (a plain click leaves the document — and undo history — untouched).
  entry.drag = {
    mode: "create",
    originX: maybeSnap(entry, p.x),
    originY: maybeSnap(entry, p.y),
    created: false,
  };
}

// Create the in-progress shape on the first drag move.
function beginShape(entry, drag) {
  entry.history?.record();
  const { originX: x, originY: y } = drag;
  let obj;
  if (entry.tool === "rect") obj = createRect(entry.doc, x, y, 0, 0);
  else if (entry.tool === "ellipse") obj = createEllipse(entry.doc, x, y, 0, 0);
  else obj = createLine(entry.doc, x, y, x, y);
  addObject(entry.doc, obj);
  entry.selectedId = obj.id;
  drag.created = true;
  return obj;
}

function onPointerMove(entry, e) {
  const p = docPoint(entry, e);
  setCoords(entry, Math.round(p.x), Math.round(p.y));
  const drag = entry.drag;
  if (!drag) return;
  // Lazily materialize a shape on the first drag of a shape tool.
  if (drag.mode === "create" && !drag.created) beginShape(entry, drag);
  const obj = selectedObj(entry);
  if (!obj) return;

  if (drag.mode === "move") {
    if (!drag.recorded) {
      entry.history?.record();
      drag.recorded = true;
    }
    let dx = p.x - drag.startX;
    let dy = p.y - drag.startY;
    if (entry.snap) {
      dx = snapPx(obj.x + dx) - obj.x;
      dy = snapPx(obj.y + dy) - obj.y;
    }
    moveObj(obj, dx, dy);
    drag.startX += dx;
    drag.startY += dy;
  } else if (drag.mode === "create") {
    const x = maybeSnap(entry, p.x);
    const y = maybeSnap(entry, p.y);
    if (obj.kind === "line") {
      obj.x2 = x;
      obj.y2 = y;
    } else {
      const box = normalizeBox(drag.originX, drag.originY, x, y);
      obj.x = box.x;
      obj.y = box.y;
      obj.w = box.w;
      obj.h = box.h;
    }
  } else if (drag.mode === "resize") {
    applyResize(entry, obj, drag, p);
  }
  renderAll(entry);
}

function applyResize(entry, obj, drag, p) {
  const b = { ...drag.startBox };
  let x1 = b.x;
  let y1 = b.y;
  let x2 = b.x + b.w;
  let y2 = b.y + b.h;
  const px = maybeSnap(entry, p.x);
  const py = maybeSnap(entry, p.y);
  const h = drag.handle;
  if (h.includes("w")) x1 = px;
  if (h.includes("e")) x2 = px;
  if (h.includes("n")) y1 = py;
  if (h.includes("s")) y2 = py;
  const box = normalizeBox(x1, y1, x2, y2);
  if (box.w < MIN_SIZE) box.w = MIN_SIZE;
  if (box.h < MIN_SIZE) box.h = MIN_SIZE;
  setBox(obj, box);
}

function onPointerUp(entry, e) {
  if (!entry.drag) return;
  entry.overlay.releasePointerCapture?.(e.pointerId);
  const drag = entry.drag;
  entry.drag = null;

  // A click with no drag on a shape tool created nothing — just clear any
  // stale coordinate noise and bail (no undo step was recorded).
  if (drag.mode === "create" && !drag.created) {
    renderAll(entry);
    return;
  }

  const obj = selectedObj(entry);
  if (drag.mode === "create" && obj) {
    // Drop back to the select tool so the new shape can be adjusted.
    setTool(entry, "select");
  }
  if (obj && entry.snap) setBox(obj, snapBox(bbox(obj)));
  renderAll(entry);
  scheduleSave(entry);
}

// ── Persistence ───────────────────────────────────────────────────────
async function loadDoc(entry) {
  let body = "";
  try {
    const rec = await readById(entry.id);
    body = rec.body || "";
  } catch {
    body = "";
  }
  entry.doc = body ? parse(body) : newDoc();
}

function flushSave(entry) {
  if (entry.saveTimer) {
    clearTimeout(entry.saveTimer);
    entry.saveTimer = null;
  }
  if (!entry.doc || !entry.path) return;
  if (!isWritablePath(entry.path)) return;
  const body = serialize(entry.doc);
  return writeById(entry.id, { type: "burst", creator: "burst", body }).catch((err) => {
    console.error("[burst] save failed:", err);
  });
}

function scheduleSave(entry) {
  markDocumentEdited(entry.win);
  if (entry.saveTimer) clearTimeout(entry.saveTimer);
  entry.saveTimer = setTimeout(() => flushSave(entry), SAVE_DEBOUNCE_MS);
}

// ── UI plumbing ───────────────────────────────────────────────────────
function setTool(entry, tool) {
  entry.tool = tool;
  entry.root.querySelectorAll(".burst-tool").forEach((b) => {
    b.classList.toggle("is-active", b.dataset.tool === tool);
  });
  const stage = entry.root.querySelector(".burst-stage");
  stage.classList.toggle("tool-draw", tool !== "select");
  renderAll(entry);
}

function setStatus(entry, text) {
  const s = entry.root?.querySelector(".burst-status");
  if (s) s.textContent = text;
}
function setCoords(entry, x, y) {
  const c = entry.root?.querySelector(".burst-coords");
  if (c) c.textContent = `${x}, ${y}`;
}

function deleteSelection(entry) {
  if (entry.selectedId == null) return;
  entry.history?.record();
  removeById(entry.doc, entry.selectedId);
  entry.selectedId = null;
  renderAll(entry);
  scheduleSave(entry);
}

function reorderSelection(entry, where) {
  if (entry.selectedId == null) return;
  entry.history?.record();
  reorder(entry.doc, entry.selectedId, where);
  renderAll(entry);
  scheduleSave(entry);
}

function onKey(entry, e) {
  if (isTextInput(e)) return false;
  if (e.metaKey || e.ctrlKey) {
    if (historyKeydown(entry.history, e)) return true;
    const k = e.key.toLowerCase();
    if (k === "]") {
      reorderSelection(entry, e.shiftKey ? "front" : "up");
      return true;
    }
    if (k === "[") {
      reorderSelection(entry, e.shiftKey ? "back" : "down");
      return true;
    }
    return false;
  }
  if (e.altKey) return false;
  switch (e.key) {
    case "Delete":
    case "Backspace":
      deleteSelection(entry);
      return true;
    case "Escape":
      if (entry.selectedId != null) {
        selectObject(entry, null);
        return true;
      }
      return false;
    case "v":
    case "V":
      setTool(entry, "select");
      return true;
    case "r":
    case "R":
      setTool(entry, "rect");
      return true;
    case "o":
    case "O":
      setTool(entry, "ellipse");
      return true;
    case "l":
    case "L":
      setTool(entry, "line");
      return true;
  }
  return false;
}
