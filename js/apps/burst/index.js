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
  readBlob,
  writeById,
  write as vfsWrite,
  isWritablePath,
} from "../../vfs/index.js";
import { pickPath } from "../../file-picker.js";
import { promptDialog } from "../../dialog.js";
import { makeShareInfo } from "../../collab/share-dialogs.js";
import { buildJoinUrl } from "../../collab/invite.js";
import {
  newDoc,
  bbox,
  createRect,
  createEllipse,
  createLine,
  createPath,
  createText,
  createBitmap,
  syncPathBox,
  normalizeBox,
  addObject,
  findById,
  removeById,
  topmostAt,
  objectsInRect,
  moveObj,
  setBox,
  reorder,
  snapBox,
  snapPx,
  groupObjects,
  ungroupObject,
  addLayer,
  removeLayer,
  layerIndex,
  addSlice,
  removeSlice,
  createSymbolFromSelection,
  createInstance,
  findSymbol,
  syncSymbolBox,
  styleFromObject,
  applyStyle,
  addStyle,
} from "./model.js";
import { serialize, parse } from "./serialize.js";
import { renderDoc, drawSelection, drawPathEdit, pathData } from "./render.js";
import { createPanels } from "./panels.js";

const SVGNS = "http://www.w3.org/2000/svg";
const CLOSE_DIST = 8; // px from the first anchor that closes a pen path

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
    exporter: {
      formats: ["png", "svg"],
      async build(win, format) {
        const doc = win._instance?.doc;
        if (!doc) return null;
        const { toPNG, toSVGString } = await import("./export.js");
        return format === "png" ? toPNG(doc, 2) : toSVGString(doc);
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

  // The sharing module is lazy — the network stack stays offline until the
  // user actually clicks Collab.
  let _share = null;
  async function shareModule() {
    if (!_share) _share = await import("./share.js");
    return _share;
  }

  async function onShareClick(entry) {
    if (!entry) return;
    if (entry.share) {
      (await shareModule()).stopSharing(entry);
      return;
    }
    const mod = await shareModule();
    entry.shareMod = mod;
    const link = await mod.startHost(entry, {
      onStatus: (s) => onShareStatus(entry, s),
      onStop: () => onShareStop(entry),
    });
    if (link) {
      entry.shareInfo = makeShareInfo({
        app: "burst",
        role: "host",
        link,
        parentWin: entry.win,
        onStop: () => entry.shareMod?.stopSharing(entry),
      });
      entry.shareInfo.open();
    }
  }

  // Peer: join someone's session in a fresh transient, read-only window so the
  // user's own files are never touched.
  async function mountPeerWindow(descriptor) {
    const win = await mountWindow({
      app: "burst",
      title: "burst-peer:" + (descriptor.hostPubkey?.slice(0, 8) || "session"),
      label: "Connecting…",
      minimized: true,
      minWidth: 420,
      minHeight: 300,
      width: 760,
      height: 560,
      isolated: true,
      styles: [styleSheet],
      body: () => loadTemplate("js/apps/burst/template.html", "tpl-burst"),
      setup: (mountedWin, root) => {
        const entry = newEntry(null);
        entry.win = mountedWin;
        entry.root = root;
        entry.isPeer = true;
        entry.readOnly = true;
        mountedWin._instance = entry;
        entry.shareInfo = makeShareInfo({
          app: "burst",
          role: "peer",
          parentWin: entry.win,
          link: buildJoinUrl({
            scheme: "burst",
            secret: descriptor.secret,
            hostPubkey: descriptor.hostPubkey,
          }),
          onStop: () => entry.shareMod?.stopSharing(entry),
        });
        entry.ready = wireBurstWindow(entry)
          .then(async () => {
            const mod = await shareModule();
            entry.shareMod = mod;
            await mod.startPeer(entry, descriptor, {
              onStatus: (s) => onShareStatus(entry, s),
              onStop: () => onShareStop(entry),
              onDoc: (docStr) => applyRemoteDoc(entry, docStr),
            });
          })
          .catch((e) => console.error("[burst] peer join failed:", e));
      },
    });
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
      if (entry?.share && entry.shareMod) {
        try {
          entry.shareMod.stopSharing(entry);
        } catch {}
      }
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

  return { show, hide, isVisible, openFile, openUrl, onQuit };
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
    // selectedId is the PRIMARY selection (single-object ops: create, text
    // edit, property panel); selectedIds is the full set (move, delete,
    // align/distribute, marquee). The primary is always in the set.
    selectedId: null,
    selectedIds: new Set(),
    activeLayerId: null, // layer new objects are added to (default: top layer)
    saveTimer: null,
    history: null,
    unfollow: null,
    drag: null, // active interaction state, see onPointerDown
    marquee: null, // active rubber-band rect {x,y,w,h} while marquee-dragging
    pen: null, // in-progress pen path: { points: [...] }
    editing: null, // active text editor: { obj, textarea }
    symbolEdit: null, // active symbol-master edit session (see enterSymbolEdit)
    // Collaboration (see share.js). `share` is the live session; peers are
    // read-only; isPeer windows are transient (no backing file).
    share: null,
    shareMod: null,
    shareInfo: null,
    shareStatus: null,
    readOnly: false,
    isPeer: false,
    serializeDoc: null,
  };
}

// Apply a document published by the host (peer side): replace the doc and
// re-render. Stays read-only.
function applyRemoteDoc(entry, docStr) {
  entry.doc = parse(docStr);
  entry.activeLayerId = entry.doc.layers[entry.doc.layers.length - 1]?.id ?? null;
  entry.selectedIds = new Set();
  entry.selectedId = null;
  renderAll(entry);
}

// Bridge a y-session status update to the window chrome.
function onShareStatus(entry, s) {
  const { role, state, memberCount, hostName, hostDocName } = s;
  entry.shareStatus?.set({ role, state, memberCount, hostName });
  entry.shareInfo?.update(s);
  if (role !== "peer") return;
  // Peer windows have no file — title them with the host's document name.
  if (hostDocName && entry.win) entry.win.setTitle(hostDocName);
}

function onShareStop(entry) {
  entry.shareMod = null;
  entry.shareStatus?.clear();
  try {
    entry.shareInfo?.close();
  } catch {}
  entry.shareInfo = null;
  if (entry.isPeer) {
    try {
      entry.win.dataset.closed = "1";
    } catch {}
    hideWindowGroup(entry.win);
  } else {
    entry.share = null;
    renderAll(entry);
  }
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
  entry.serializeDoc = () => serialize(entry.doc);
  entry.shareStatus = root.querySelector("cb-share-status");
  entry.shareStatus?.addEventListener("click", () => entry.shareInfo?.toggle());
  root.querySelector(".burst-edit-done")?.addEventListener("click", () => exitSymbolEdit(entry));

  await loadDoc(entry);
  entry.activeLayerId = entry.doc.layers[entry.doc.layers.length - 1].id;

  entry.panels = createPanels(root, {
    onSelect: (id) => selectObject(entry, id),
    addLayer: () => addLayerAction(entry),
    deleteLayer: () => deleteLayerAction(entry),
    toggleLayerVisible: (id) => toggleLayerFlag(entry, id, "visible"),
    toggleLayerLocked: (id) => toggleLayerFlag(entry, id, "locked"),
    activateLayer: (id) => {
      entry.activeLayerId = id;
      renderAll(entry);
    },
    // Drag-gesture editing of a property: snapshot once at the start, render
    // the canvas live on each input, mark dirty + save at the end. (No-ops
    // for read-only peers.)
    beginEdit: () => !entry.readOnly && entry.history?.record(),
    preview: () => renderCanvasOnly(entry),
    endEdit: () => !entry.readOnly && scheduleSave(entry),
    // Discrete change (add/remove effect, change a select): undo + rebuild.
    commit: (fn) => {
      const obj = selectedObj(entry);
      if (!obj || entry.readOnly) return;
      entry.history?.record();
      fn(obj);
      renderAll(entry);
      scheduleSave(entry);
    },
    // Discrete change to the document itself (canvas size / background).
    commitDoc: (fn) => {
      if (entry.readOnly) return;
      entry.history?.record();
      fn(entry.doc);
      renderAll(entry);
      scheduleSave(entry);
    },
    // Discrete change over the whole selection (align/distribute).
    commitMany: (fn) => {
      const objs = selectedObjs(entry);
      if (!objs.length || entry.readOnly) return;
      entry.history?.record();
      fn(objs, entry.doc);
      renderAll(entry);
      scheduleSave(entry);
    },
    saveStyle: () => saveStyleFromSelection(entry),
    applyStyle: (style) => applyStyleToSelection(entry, style),
    booleanOp: (op) => booleanSelection(entry, op),
    createSymbol: () => createSymbolAction(entry),
    placeInstance: (symbolId) => placeInstanceAction(entry, symbolId),
    deleteSymbol: (symbolId) => deleteSymbolAction(entry, symbolId),
    editSymbol: () => {
      const obj = selectedObj(entry);
      if (obj?.kind === "instance") enterSymbolEdit(entry, obj);
    },
    exportSlice: (slice) => exportSlice(entry, slice),
    deleteSlice: (id) => {
      entry.history?.record();
      removeSlice(entry.doc, id);
      renderAll(entry);
      scheduleSave(entry);
    },
  });

  renderAll(entry);

  entry.history = createHistory({
    snapshot: () => serialize(entry.doc),
    restore: (state) => {
      entry.doc = parse(state);
      // Prune the selection to objects that still exist after the restore.
      const live = [...entry.selectedIds].filter((id) => findById(entry.doc, id));
      entry.selectedIds = new Set(live);
      entry.selectedId = live.length ? live[live.length - 1] : null;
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
      return;
    }
    if (e.target.closest(".burst-place")) {
      activateWindow(entry.win);
      placeImage(entry);
    }
  });

  // Pointer interaction lives on the overlay (top layer).
  entry.overlay.addEventListener("pointerdown", (e) => onPointerDown(entry, e));
  entry.overlay.addEventListener("pointermove", (e) => onPointerMove(entry, e));
  entry.overlay.addEventListener("pointerup", (e) => onPointerUp(entry, e));
  entry.overlay.addEventListener("pointercancel", (e) => onPointerUp(entry, e));
  // Double-click a text object (select tool) to re-edit it in place.
  entry.overlay.addEventListener("dblclick", (e) => {
    if (entry.tool !== "select") return;
    const p = docPoint(entry, e);
    const hit = topmostAt(entry.doc, p.x, p.y);
    if (hit?.kind === "text") {
      selOnly(entry, hit.id);
      entry.history?.record();
      openTextEditor(entry, hit, false);
    } else if (hit?.kind === "instance") {
      enterSymbolEdit(entry, hit);
    }
  });

  entry.win.setKeyHandler((e) => onKey(entry, e));

  entry.win._revert = {
    enabled: () => isWritablePath(entry.path),
    flush: () => flushSave(entry),
    apply: async () => {
      entry.history?.record();
      await loadDoc(entry);
      selOnly(entry, null);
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

// ── Selection helpers ─────────────────────────────────────────────────
function selectedObj(entry) {
  return entry.selectedId != null ? findById(entry.doc, entry.selectedId)?.obj || null : null;
}
function selectedObjs(entry) {
  const out = [];
  for (const id of entry.selectedIds) {
    const o = findById(entry.doc, id)?.obj;
    if (o) out.push(o);
  }
  return out;
}
// Replace the whole selection; the last id becomes the primary.
function setSelection(entry, ids) {
  entry.selectedIds = new Set(ids);
  entry.selectedId = ids.length ? ids[ids.length - 1] : null;
  renderAll(entry);
}
// Set the primary + set without re-rendering (used mid-operation, e.g. while
// creating a shape or committing text — the caller renders afterward).
function selOnly(entry, id) {
  entry.selectedId = id;
  entry.selectedIds = new Set(id == null ? [] : [id]);
}
// Toggle one object's membership (shift-click); it becomes primary on add.
function toggleSelection(entry, id) {
  const ids = new Set(entry.selectedIds);
  if (ids.has(id)) ids.delete(id);
  else ids.add(id);
  entry.selectedIds = ids;
  entry.selectedId = ids.has(id) ? id : ids.size ? [...ids][ids.size - 1] : null;
  renderAll(entry);
}

function renderAll(entry) {
  renderCanvasOnly(entry);
  entry.panels.renderProps(selectedObjs(entry), entry.doc);
  entry.panels.renderLayers(entry.doc, entry.selectedId, entry.activeLayerId);
  setStatus(entry, statusText(entry));
}

// Re-render the canvas + selection overlay without rebuilding the property
// panel — used for live drag-gesture edits so an open color picker / focused
// field isn't torn down mid-edit.
function renderCanvasOnly(entry) {
  renderDoc(entry.canvas, entry.doc);
  if (entry.pen) {
    drawPenPreview(entry);
    return;
  }
  // Subselect: show the selected path's anchors + handles instead of the
  // bounding-box selection chrome.
  if (entry.tool === "subselect") {
    const obj = selectedObj(entry);
    if (obj?.kind === "path") {
      drawPathEdit(entry.overlay, entry.doc, obj, 1);
      return;
    }
  }
  const objs = entry.tool === "select" ? selectedObjs(entry) : [];
  drawSelection(entry.overlay, entry.doc, objs, entry.marquee, 1, entry.doc.slices);
}

function saveStyleFromSelection(entry) {
  const obj = selectedObj(entry);
  if (!obj) return;
  promptDialog("Style name:", { title: "Save Style", defaultValue: obj.styleRef || "" }).then(
    (name) => {
      if (!name) return;
      entry.history?.record();
      addStyle(entry.doc, styleFromObject(name, obj));
      obj.styleRef = name;
      renderAll(entry);
      scheduleSave(entry);
    },
  );
}

// Export one slice region to a PNG (2×) the user picks a path for.
async function exportSlice(entry, slice) {
  const target = await pickPath({
    mode: "save",
    defaultName: `${slice.name}.png`,
    startPath: "/Home/Documents",
    title: `Export ${slice.name}`,
    okLabel: "Export",
  });
  if (!target) return;
  try {
    const { toPNGRegion } = await import("./export.js");
    const body = await toPNGRegion(entry.doc, slice, 2);
    await vfsWrite(target, { type: "image", creator: "burst", body });
  } catch (err) {
    console.error("[burst] slice export failed:", err);
  }
}

function applyStyleToSelection(entry, style) {
  const obj = selectedObj(entry);
  if (!obj) return;
  entry.history?.record();
  applyStyle(obj, style);
  renderAll(entry);
  scheduleSave(entry);
}

// Live preview of the pen path being drawn (committed anchors + the segment
// to the cursor), with a small marker on each anchor.
function drawPenPreview(entry) {
  const { overlay, doc } = entry;
  overlay.setAttribute("width", String(doc.width));
  overlay.setAttribute("height", String(doc.height));
  overlay.setAttribute("viewBox", `0 0 ${doc.width} ${doc.height}`);
  const pts = entry.pen.points;
  const frag = document.createDocumentFragment();
  const line = (x1, y1, x2, y2, color) => {
    const l = document.createElementNS(SVGNS, "line");
    l.setAttribute("x1", x1);
    l.setAttribute("y1", y1);
    l.setAttribute("x2", x2);
    l.setAttribute("y2", y2);
    l.setAttribute("stroke", color);
    l.setAttribute("stroke-width", "1");
    return l;
  };
  if (pts.length) {
    // Committed segments as cubics (matches the final render), plus a
    // straight rubber-band to the cursor.
    const path = document.createElementNS(SVGNS, "path");
    path.setAttribute("d", pathData({ points: pts, closed: false }));
    path.setAttribute("fill", "none");
    path.setAttribute("stroke", "#1e90ff");
    path.setAttribute("stroke-width", "1");
    frag.appendChild(path);
    const lastPt = pts[pts.length - 1];
    if (entry.pen.cursor)
      frag.appendChild(line(lastPt.x, lastPt.y, entry.pen.cursor.x, entry.pen.cursor.y, "#9ec5ff"));
    // Handle arms for any anchor that has them.
    for (const p of pts) {
      if (p.h2) frag.appendChild(line(p.x, p.y, p.h2[0], p.h2[1], "#1e90ff"));
      if (p.h1) frag.appendChild(line(p.x, p.y, p.h1[0], p.h1[1], "#1e90ff"));
      for (const h of [p.h1, p.h2]) {
        if (!h) continue;
        const c = document.createElementNS(SVGNS, "circle");
        c.setAttribute("cx", h[0]);
        c.setAttribute("cy", h[1]);
        c.setAttribute("r", "3");
        c.setAttribute("fill", "#1e90ff");
        frag.appendChild(c);
      }
    }
    for (const p of pts) {
      const m = document.createElementNS(SVGNS, "rect");
      m.setAttribute("x", String(p.x - 3));
      m.setAttribute("y", String(p.y - 3));
      m.setAttribute("width", "6");
      m.setAttribute("height", "6");
      m.setAttribute("fill", "#ffffff");
      m.setAttribute("stroke", "#1e90ff");
      frag.appendChild(m);
    }
  }
  overlay.replaceChildren(frag);
}

function statusText(entry) {
  if (entry.selectedIds.size > 1) return `${entry.selectedIds.size} objects selected`;
  const obj = selectedObj(entry);
  if (obj) {
    const b = bbox(obj);
    return `${obj.name}  ${Math.round(b.w)} × ${Math.round(b.h)}`;
  }
  return `${entry.doc.width} × ${entry.doc.height}`;
}

// ── Selection ─────────────────────────────────────────────────────────
function selectObject(entry, id) {
  setSelection(entry, id == null ? [] : [id]);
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
  if (entry.readOnly) return; // peers follow the host's view, no editing
  const p = docPoint(entry, e);

  if (entry.tool === "select") {
    const obj = selectedObj(entry);
    // Rotation knob? (single selection)
    if (e.target?.dataset?.rotate && obj && entry.selectedIds.size === 1) {
      entry.overlay.setPointerCapture(e.pointerId);
      entry.history?.record();
      const b = bbox(obj);
      const cx = b.x + b.w / 2;
      const cy = b.y + b.h / 2;
      entry.drag = {
        mode: "rotate",
        cx,
        cy,
        startRot: obj.rotation || 0,
        startAngle: (Math.atan2(p.y - cy, p.x - cx) * 180) / Math.PI,
      };
      return;
    }
    // Resize handle? (single selection only) The overlay's handle rects
    // carry data-handle.
    const handle = e.target?.dataset?.handle;
    if (handle && obj && entry.selectedIds.size === 1) {
      entry.overlay.setPointerCapture(e.pointerId);
      entry.history?.record();
      entry.drag = { mode: "resize", handle, startBox: bbox(obj), recorded: true };
      return;
    }
    const hit = topmostAt(entry.doc, p.x, p.y);
    if (hit) {
      entry.overlay.setPointerCapture(e.pointerId);
      if (e.shiftKey) {
        toggleSelection(entry, hit.id);
      } else if (!entry.selectedIds.has(hit.id)) {
        selectObject(entry, hit.id);
      }
      // Drag moves the whole current selection (if the hit is part of it).
      entry.drag = entry.selectedIds.has(hit.id)
        ? { mode: "move", startX: p.x, startY: p.y, recorded: false }
        : null;
    } else {
      // Empty space → rubber-band marquee (Shift adds to the selection).
      entry.overlay.setPointerCapture(e.pointerId);
      if (!e.shiftKey && entry.selectedIds.size) selectObject(entry, null);
      entry.drag = {
        mode: "marquee",
        originX: p.x,
        originY: p.y,
        add: e.shiftKey,
        base: new Set(entry.selectedIds),
      };
    }
    return;
  }

  if (entry.tool === "subselect") {
    const obj = selectedObj(entry);
    const anchorIdx = e.target?.dataset?.anchor;
    const hpt = e.target?.dataset?.hpt;
    if (obj?.kind === "path" && (anchorIdx != null || hpt != null)) {
      entry.overlay.setPointerCapture(e.pointerId);
      entry.history?.record();
      entry.drag =
        hpt != null
          ? { mode: "handle", idx: Number(hpt.split(":")[0]), which: Number(hpt.split(":")[1]) }
          : { mode: "anchor", idx: Number(anchorIdx) };
      return;
    }
    // Otherwise click selects a path to edit (or clears).
    const hit = topmostAt(entry.doc, p.x, p.y);
    selectObject(entry, hit && hit.kind === "path" ? hit.id : null);
    entry.drag = null;
    return;
  }

  if (entry.tool === "slice") {
    entry.overlay.setPointerCapture(e.pointerId);
    entry.drag = { mode: "slice", originX: snapPx(p.x), originY: snapPx(p.y), rect: null };
    return;
  }

  if (entry.tool === "pen") {
    entry.overlay.setPointerCapture(e.pointerId);
    const pt = { x: maybeSnap(entry, p.x), y: maybeSnap(entry, p.y) };
    const pts = entry.pen?.points;
    // Click near the first anchor (≥3 points) closes the path.
    if (pts && pts.length >= 3 && dist(pt, pts[0]) <= CLOSE_DIST) {
      finishPen(entry, true);
      return;
    }
    const anchor = { x: pt.x, y: pt.y };
    if (!entry.pen) entry.pen = { points: [anchor], cursor: pt };
    else pts.push(anchor);
    // Track this anchor so a drag (before pointerup) pulls out smooth
    // bézier handles (h2 toward the cursor, h1 mirrored).
    entry.pen.activeIndex = entry.pen.points.length - 1;
    renderAll(entry);
    return;
  }

  if (entry.tool === "text") {
    const x = maybeSnap(entry, p.x);
    const y = maybeSnap(entry, p.y);
    entry.history?.record();
    const obj = createText(entry.doc, x, y, "");
    addToActiveLayer(entry, obj);
    selOnly(entry, obj.id);
    openTextEditor(entry, obj, true);
    return;
  }

  // Shape tools: the object isn't created until the pointer actually drags
  // (a plain click leaves the document — and undo history — untouched).
  entry.overlay.setPointerCapture(e.pointerId);
  entry.drag = {
    mode: "create",
    originX: maybeSnap(entry, p.x),
    originY: maybeSnap(entry, p.y),
    created: false,
  };
}

function dist(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

// Commit the in-progress pen path into a real object (≥2 anchors needed).
function finishPen(entry, closed) {
  const pen = entry.pen;
  entry.pen = null;
  if (!pen || pen.points.length < 2) {
    renderAll(entry);
    return;
  }
  entry.history?.record();
  const obj = createPath(entry.doc, pen.points, closed);
  addToActiveLayer(entry, obj);
  selOnly(entry, obj.id);
  setTool(entry, "select");
  scheduleSave(entry);
}

// Create the in-progress shape on the first drag move.
function beginShape(entry, drag) {
  entry.history?.record();
  const { originX: x, originY: y } = drag;
  let obj;
  if (entry.tool === "rect") obj = createRect(entry.doc, x, y, 0, 0);
  else if (entry.tool === "ellipse") obj = createEllipse(entry.doc, x, y, 0, 0);
  else obj = createLine(entry.doc, x, y, x, y);
  addToActiveLayer(entry, obj);
  selOnly(entry, obj.id);
  drag.created = true;
  return obj;
}

function onPointerMove(entry, e) {
  const p = docPoint(entry, e);
  setCoords(entry, Math.round(p.x), Math.round(p.y));
  if (entry.pen) {
    entry.pen.cursor = { x: maybeSnap(entry, p.x), y: maybeSnap(entry, p.y) };
    // Dragging after placing an anchor pulls out symmetric bézier handles.
    const ai = entry.pen.activeIndex;
    if (ai != null && e.buttons & 1) {
      const a = entry.pen.points[ai];
      a.h2 = [p.x, p.y];
      a.h1 = [2 * a.x - p.x, 2 * a.y - p.y];
    }
    drawPenPreview(entry);
    return;
  }
  const drag = entry.drag;
  if (!drag) return;

  // Slice rubber-band: reuse the marquee rect for the live preview.
  if (drag.mode === "slice") {
    drag.rect = normalizeBox(drag.originX, drag.originY, snapPx(p.x), snapPx(p.y));
    entry.marquee = drag.rect;
    renderCanvasOnly(entry);
    return;
  }

  // Marquee rubber-band: live-update the rect + the provisional selection.
  if (drag.mode === "marquee") {
    const rect = normalizeBox(drag.originX, drag.originY, p.x, p.y);
    entry.marquee = rect;
    const inside = objectsInRect(entry.doc, rect).map((o) => o.id);
    const ids = drag.add ? new Set([...drag.base, ...inside]) : new Set(inside);
    entry.selectedIds = ids;
    entry.selectedId = ids.size ? [...ids][ids.size - 1] : null;
    renderCanvasOnly(entry);
    return;
  }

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
    for (const o of selectedObjs(entry)) moveObj(o, dx, dy);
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
  } else if (drag.mode === "rotate") {
    const ang = (Math.atan2(p.y - drag.cy, p.x - drag.cx) * 180) / Math.PI;
    let rot = drag.startRot + (ang - drag.startAngle);
    if (entry.snap || e.shiftKey) rot = Math.round(rot / 15) * 15; // 15° steps
    obj.rotation = ((rot % 360) + 360) % 360;
  } else if (drag.mode === "anchor" && obj.kind === "path") {
    const a = obj.points[drag.idx];
    const nx = maybeSnap(entry, p.x);
    const ny = maybeSnap(entry, p.y);
    const dx = nx - a.x;
    const dy = ny - a.y;
    a.x = nx;
    a.y = ny;
    if (a.h1) {
      a.h1[0] += dx;
      a.h1[1] += dy;
    }
    if (a.h2) {
      a.h2[0] += dx;
      a.h2[1] += dy;
    }
    syncPathBox(obj);
  } else if (drag.mode === "handle" && obj.kind === "path") {
    const a = obj.points[drag.idx];
    const key = drag.which === 1 ? "h1" : "h2";
    const other = drag.which === 1 ? "h2" : "h1";
    a[key] = [p.x, p.y];
    // Mirror the opposite handle for a smooth anchor (Alt breaks symmetry).
    if (a[other] && !e.altKey) a[other] = [2 * a.x - p.x, 2 * a.y - p.y];
    syncPathBox(obj);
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
  // Pen: finish the current anchor (a drag set its handles; a click didn't).
  if (entry.pen && entry.pen.activeIndex != null) {
    entry.pen.activeIndex = null;
    entry.overlay.releasePointerCapture?.(e.pointerId);
    drawPenPreview(entry);
    return;
  }
  if (!entry.drag) return;
  entry.overlay.releasePointerCapture?.(e.pointerId);
  const drag = entry.drag;
  entry.drag = null;

  // Marquee ends → commit the provisional selection and clear the rect.
  if (drag.mode === "marquee") {
    entry.marquee = null;
    renderAll(entry);
    return;
  }

  // Slice drag ends → register a slice region (if big enough).
  if (drag.mode === "slice") {
    entry.marquee = null;
    if (drag.rect && drag.rect.w >= MIN_SIZE && drag.rect.h >= MIN_SIZE) {
      entry.history?.record();
      addSlice(entry.doc, drag.rect);
      scheduleSave(entry);
    }
    setTool(entry, "select");
    renderAll(entry);
    return;
  }

  // Anchor/handle edits don't get the bounding-box snap (it would re-scale
  // the whole path); just persist.
  if (drag.mode === "anchor" || drag.mode === "handle") {
    renderAll(entry);
    scheduleSave(entry);
    return;
  }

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

// ── Text editing ──────────────────────────────────────────────────────
// A floating <textarea> over the canvas. On commit the text is written back
// and the rendered SVG box is measured to update the object's extent.
function openTextEditor(entry, obj, isNew) {
  if (entry.editing) commitText(entry);
  const stage = entry.root.querySelector(".burst-stage");
  const ta = document.createElement("textarea");
  ta.className = "burst-text-edit";
  ta.value = obj.text || "";
  ta.style.left = obj.x + "px";
  ta.style.top = obj.y + "px";
  ta.style.fontFamily = obj.font;
  ta.style.fontSize = obj.size + "px";
  ta.style.lineHeight = String(obj.lineHeight);
  ta.style.color = obj.fill?.color || "#000";
  const autosize = () => {
    ta.style.width = "auto";
    ta.style.height = "auto";
    ta.style.width = Math.max(40, ta.scrollWidth + 4) + "px";
    ta.style.height = Math.max(obj.size, ta.scrollHeight) + "px";
  };
  ta.addEventListener("input", autosize);
  ta.addEventListener("keydown", (ev) => {
    ev.stopPropagation();
    if (ev.key === "Enter" && !ev.shiftKey) {
      ev.preventDefault();
      commitText(entry);
    } else if (ev.key === "Escape") {
      ev.preventDefault();
      commitText(entry);
    }
  });
  entry.editing = { obj, textarea: ta, isNew };
  stage.appendChild(ta);
  autosize();
  // Defer focus + the blur-commit listener past the click that opened the
  // editor, so the click's own focus churn doesn't immediately commit an
  // empty object.
  requestAnimationFrame(() => {
    ta.focus();
    ta.select();
    ta.addEventListener("blur", () => commitText(entry));
  });
}

function commitText(entry) {
  const ed = entry.editing;
  if (!ed) return;
  entry.editing = null;
  const text = ed.textarea.value;
  ed.textarea.remove();
  if (!text.trim()) {
    // Empty text object — discard it (drop the creation snapshot too).
    removeById(entry.doc, ed.obj.id);
    entry.selectedIds.delete(ed.obj.id);
    if (entry.selectedId === ed.obj.id) entry.selectedId = null;
    renderAll(entry);
    if (ed.isNew) setTool(entry, "select");
    return;
  }
  ed.obj.text = text;
  renderAll(entry);
  // Measure the rendered text and write back the true box.
  const node = entry.canvas.querySelector(`[data-id="${ed.obj.id}"]`);
  if (node && node.getBBox) {
    try {
      const b = node.getBBox();
      ed.obj.x = b.x;
      ed.obj.y = b.y;
      ed.obj.w = b.width;
      ed.obj.h = b.height;
    } catch {}
  }
  if (ed.isNew) setTool(entry, "select");
  renderAll(entry);
  scheduleSave(entry);
}

// ── Image placement ───────────────────────────────────────────────────
async function placeImage(entry) {
  const path = await pickPath({ title: "Place Image", mode: "file", startPath: "/Home" });
  if (!path) return;
  let dataUrl;
  try {
    const blob = await readBlob(path);
    dataUrl = await blobToDataURL(blob);
  } catch (err) {
    console.error("[burst] image read failed:", err);
    return;
  }
  const dims = await imageSize(dataUrl).catch(() => ({ w: 100, h: 100 }));
  // Fit within the document while preserving aspect.
  let w = dims.w;
  let h = dims.h;
  const maxW = entry.doc.width * 0.9;
  const maxH = entry.doc.height * 0.9;
  const scale = Math.min(1, maxW / w, maxH / h);
  w = Math.round(w * scale);
  h = Math.round(h * scale);
  entry.history?.record();
  const obj = createBitmap(entry.doc, 10, 10, w, h, dataUrl);
  addToActiveLayer(entry, obj);
  selOnly(entry, obj.id);
  setTool(entry, "select");
  scheduleSave(entry);
}

function blobToDataURL(blob) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(/** @type {string} */ (fr.result));
    fr.onerror = reject;
    fr.readAsDataURL(blob);
  });
}

function imageSize(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve({ w: img.naturalWidth || 100, h: img.naturalHeight || 100 });
    img.onerror = reject;
    img.src = src;
  });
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
  // During a symbol edit, entry.doc is a scratch document — never write it to
  // the file (the edit commits to the master on exit, then saves normally).
  if (entry.symbolEdit) return;
  if (!entry.doc || !entry.path) return;
  if (!isWritablePath(entry.path)) return;
  const body = serialize(entry.doc);
  return writeById(entry.id, { type: "burst", creator: "burst", body }).catch((err) => {
    console.error("[burst] save failed:", err);
  });
}

function scheduleSave(entry) {
  if (entry.symbolEdit) return; // scratch doc — see flushSave
  // Host: publish the document to peers on every edit (Yjs coalesces).
  if (entry.share && !entry.readOnly) entry.shareMod?.broadcastDoc?.(entry);
  if (entry.isPeer) return; // peer windows have no backing file
  markDocumentEdited(entry.win);
  if (entry.saveTimer) clearTimeout(entry.saveTimer);
  entry.saveTimer = setTimeout(() => flushSave(entry), SAVE_DEBOUNCE_MS);
}

// ── UI plumbing ───────────────────────────────────────────────────────
function setTool(entry, tool) {
  // Leaving the pen mid-path commits whatever anchors exist (≥2) or drops it.
  if (entry.pen && tool !== "pen") finishPen(entry, false);
  if (entry.editing) commitText(entry);
  entry.tool = tool;
  entry.root.querySelectorAll(".burst-tool").forEach((b) => {
    b.classList.toggle("is-active", b.dataset.tool === tool);
  });
  const stage = entry.root.querySelector(".burst-stage");
  stage.classList.toggle("tool-draw", tool !== "select" && tool !== "subselect");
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
  if (!entry.selectedIds.size) return;
  entry.history?.record();
  for (const id of entry.selectedIds) removeById(entry.doc, id);
  selOnly(entry, null);
  renderAll(entry);
  scheduleSave(entry);
}

function reorderSelection(entry, where) {
  if (!entry.selectedIds.size) return;
  entry.history?.record();
  for (const id of entry.selectedIds) reorder(entry.doc, id, where);
  renderAll(entry);
  scheduleSave(entry);
}

// Coalesce consecutive arrow nudges into one undo step (so holding an arrow
// doesn't flood the history); a 400ms idle gap starts a fresh step.
function nudgeSelection(entry, dx, dy) {
  if (!entry.selectedIds.size || (!dx && !dy)) return;
  const now = Date.now();
  if (!entry._nudgeAt || now - entry._nudgeAt > 400) entry.history?.record();
  entry._nudgeAt = now;
  for (const o of selectedObjs(entry)) moveObj(o, dx, dy);
  renderAll(entry);
  scheduleSave(entry);
}

// Add a new object to the active layer (falling back to the top layer).
function addToActiveLayer(entry, obj) {
  let idx = layerIndex(entry.doc, entry.activeLayerId);
  if (idx < 0) idx = entry.doc.layers.length - 1;
  addObject(entry.doc, obj, idx);
}

function addLayerAction(entry) {
  if (entry.readOnly) return;
  entry.history?.record();
  const layer = addLayer(entry.doc);
  entry.activeLayerId = layer.id;
  renderAll(entry);
  scheduleSave(entry);
}

function deleteLayerAction(entry) {
  if (entry.readOnly || entry.doc.layers.length <= 1) return;
  entry.history?.record();
  // Drop any selection that lived on the doomed layer.
  const layer = entry.doc.layers.find((l) => l.id === entry.activeLayerId);
  if (layer) for (const o of layer.objects) entry.selectedIds.delete(o.id);
  removeLayer(entry.doc, entry.activeLayerId);
  entry.activeLayerId = entry.doc.layers[entry.doc.layers.length - 1].id;
  if (entry.selectedId != null && !findById(entry.doc, entry.selectedId)) entry.selectedId = null;
  renderAll(entry);
  scheduleSave(entry);
}

function toggleLayerFlag(entry, layerId, flag) {
  if (entry.readOnly) return;
  const layer = entry.doc.layers.find((l) => l.id === layerId);
  if (!layer) return;
  entry.history?.record();
  layer[flag] = !layer[flag];
  renderAll(entry);
  scheduleSave(entry);
}

// Combine the selected shapes with a boolean op into one compound path.
async function booleanSelection(entry, op) {
  if (entry.readOnly) return;
  const ordered = orderedSelection(entry); // bottom-to-top (base first)
  if (ordered.length < 2) return;
  const { canBoolean, booleanOp } = await import("./boolean.js");
  if (!ordered.every(canBoolean)) return;
  const result = booleanOp(entry.doc, ordered, op);
  if (!result) return;
  entry.history?.record();
  // Replace the inputs with the single compound result on the active layer.
  for (const o of ordered) removeById(entry.doc, o.id);
  addToActiveLayer(entry, result);
  selOnly(entry, result.id);
  renderAll(entry);
  scheduleSave(entry);
}

// ── Symbols ───────────────────────────────────────────────────────────
function createSymbolAction(entry) {
  if (entry.readOnly) return;
  const ordered = orderedSelection(entry);
  if (!ordered.length) return;
  entry.history?.record();
  const res = createSymbolFromSelection(entry.doc, ordered);
  if (!res) return;
  for (const o of ordered) removeById(entry.doc, o.id);
  addToActiveLayer(entry, res.instance);
  selOnly(entry, res.instance.id);
  renderAll(entry);
  scheduleSave(entry);
}

function placeInstanceAction(entry, symbolId) {
  if (entry.readOnly) return;
  const sym = findSymbol(entry.doc, symbolId);
  if (!sym) return;
  entry.history?.record();
  const inst = createInstance(entry.doc, symbolId, 10, 10, sym.w, sym.h);
  inst.name = sym.name;
  addToActiveLayer(entry, inst);
  selOnly(entry, inst.id);
  renderAll(entry);
  scheduleSave(entry);
}

function deleteSymbolAction(entry, symbolId) {
  if (entry.readOnly) return;
  entry.history?.record();
  entry.doc.symbols = (entry.doc.symbols || []).filter((s) => s.id !== symbolId);
  renderAll(entry);
  scheduleSave(entry);
}

// Enter the isolated symbol-edit mode: the canvas temporarily shows just the
// symbol's children (on a scratch document + scratch undo stack). On exit the
// edited children are written back to the master, so every instance updates.
function enterSymbolEdit(entry, instance) {
  if (entry.readOnly || entry.symbolEdit) return;
  const symbol = findSymbol(entry.doc, instance.symbolId);
  if (!symbol) return;
  entry.history?.record(); // the whole edit is one undo step on the main doc
  entry.symbolEdit = {
    symbol,
    mainDoc: entry.doc,
    mainHistory: entry.history,
    mainActiveLayerId: entry.activeLayerId,
  };
  const sdoc = newDoc(Math.max(1, symbol.w), Math.max(1, symbol.h));
  sdoc.bg = null;
  sdoc.layers = [
    {
      id: -1,
      name: symbol.name,
      visible: true,
      locked: false,
      objects: structuredClone(symbol.children),
    },
  ];
  sdoc.styles = entry.doc.styles;
  sdoc.symbols = entry.doc.symbols;
  sdoc.nextId = entry.doc.nextId;
  entry.doc = sdoc;
  entry.activeLayerId = -1;
  entry.selectedIds = new Set();
  entry.selectedId = null;
  entry.history = createHistory({
    snapshot: () => serialize(entry.doc),
    restore: (s) => {
      entry.doc = parse(s);
      entry.doc.symbols = entry.symbolEdit.mainDoc.symbols;
      entry.selectedIds = new Set();
      entry.selectedId = null;
      renderAll(entry);
    },
    max: UNDO_LIMIT,
  });
  entry.win._history = entry.history;
  setSymbolEditBanner(entry, symbol.name);
  renderAll(entry);
}

function exitSymbolEdit(entry) {
  const se = entry.symbolEdit;
  if (!se) return;
  se.symbol.children = entry.doc.layers[0].objects;
  syncSymbolBox(se.symbol);
  se.mainDoc.nextId = Math.max(se.mainDoc.nextId, entry.doc.nextId);
  entry.doc = se.mainDoc;
  entry.history = se.mainHistory;
  entry.win._history = entry.history;
  entry.activeLayerId = se.mainActiveLayerId;
  entry.symbolEdit = null;
  entry.selectedIds = new Set();
  entry.selectedId = null;
  setSymbolEditBanner(entry, null);
  renderAll(entry);
  scheduleSave(entry);
}

function setSymbolEditBanner(entry, name) {
  const bar = entry.root?.querySelector(".burst-edit-banner");
  if (!bar) return;
  bar.hidden = !name;
  const label = bar.querySelector(".burst-edit-name");
  if (label) label.textContent = name ? `Editing symbol: ${name}` : "";
}

// Selected objects in document z-order (bottom-to-top), so subtract uses the
// bottom-most as its base.
function orderedSelection(entry) {
  const out = [];
  for (const layer of entry.doc.layers) {
    for (const o of layer.objects) if (entry.selectedIds.has(o.id)) out.push(o);
  }
  return out;
}

function groupSelection(entry) {
  const objs = selectedObjs(entry);
  if (objs.length < 2) return;
  entry.history?.record();
  const group = groupObjects(entry.doc, objs);
  if (!group) return; // nothing grouped (e.g. objects span layers)
  selOnly(entry, group.id);
  renderAll(entry);
  scheduleSave(entry);
}

function ungroupSelection(entry) {
  const groups = selectedObjs(entry).filter((o) => o.kind === "group");
  if (!groups.length) return;
  entry.history?.record();
  const childIds = [];
  for (const g of groups) childIds.push(...ungroupObject(entry.doc, g.id));
  setSelection(entry, childIds);
  scheduleSave(entry);
}

function onKey(entry, e) {
  if (isTextInput(e)) return false;
  if (entry.symbolEdit && e.key === "Escape") {
    exitSymbolEdit(entry);
    return true;
  }
  if (entry.readOnly) return false; // peers can't edit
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
    if (k === "a") {
      // Select all objects across visible/unlocked layers.
      const ids = [];
      for (const layer of entry.doc.layers) {
        if (!layer.visible || layer.locked) continue;
        for (const o of layer.objects) ids.push(o.id);
      }
      setSelection(entry, ids);
      return true;
    }
    if (k === "g") {
      if (e.shiftKey) ungroupSelection(entry);
      else groupSelection(entry);
      return true;
    }
    return false;
  }
  if (e.altKey) return false;
  // Arrow-key nudge: move the selection 1px (Shift = 10px).
  if (e.key.startsWith("Arrow") && entry.selectedIds.size) {
    const step = e.shiftKey ? 10 : 1;
    const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
    const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
    nudgeSelection(entry, dx, dy);
    return true;
  }
  // While drawing a pen path, Enter commits (open) and Escape cancels.
  if (entry.pen) {
    if (e.key === "Enter") {
      finishPen(entry, false);
      return true;
    }
    if (e.key === "Escape") {
      entry.pen = null;
      renderAll(entry);
      return true;
    }
  }
  switch (e.key) {
    case "Delete":
    case "Backspace":
      deleteSelection(entry);
      return true;
    case "Escape":
      if (entry.selectedIds.size) {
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
    case "p":
    case "P":
      setTool(entry, "pen");
      return true;
    case "a":
    case "A":
      setTool(entry, "subselect");
      return true;
    case "t":
    case "T":
      setTool(entry, "text");
      return true;
  }
  return false;
}
