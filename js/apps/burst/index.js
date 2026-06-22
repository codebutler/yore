// Burst — vector + bitmap graphics studio (Fireworks-inspired). Phase 0:
// the document-window skeleton. Each opened `burst` file gets its own
// window keyed by VFS inode; the document is plain JSON (see model.js /
// serialize.js) stored in the record body. The canvas renders the document
// size + background; shapes, tools, effects and export arrive in later
// phases (see SPEC.md §10).
//
// Mirrors Paint's document-window wiring: debounced JSON saves flushed on
// close + pagehide, undo over serialized snapshots, VFS version-history
// revert, and inode rename-follow.

import { importCss } from "../../css-import.js";
// Adopted into this window's shadow root by mountWindow (the manifest's
// `styles`), not the global document — the window is isolated.
const styleSheet = importCss(import.meta.url, "./style.css");

import { showWindowGroup, hideWindowGroup, TOPIC_BEFORE_CLOSE } from "../../window-actions.js";
import { on as busOn } from "../../bus.js";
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
import { newDoc } from "./model.js";
import { serialize, parse } from "./serialize.js";

const SAVE_DEBOUNCE_MS = 600;
const UNDO_LIMIT = 40;
const SVGNS = "http://www.w3.org/2000/svg";

// mkdir each segment of the parent chain so a lazy-created file can land in
// a nested folder that doesn't exist yet. Idempotent.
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
      width: 720,
      height: 520,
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
    doc: null, // the scene graph (model.js shape)
    canvas: null, // document <svg>
    overlay: null, // selection/guide <svg>
    tool: "select",
    saveTimer: null,
    history: null,
    unfollow: null,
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
  render(entry);

  // Undo over serialized document snapshots.
  entry.history = createHistory({
    snapshot: () => serialize(entry.doc),
    restore: (state) => {
      entry.doc = parse(state);
      render(entry);
      scheduleSave(entry);
    },
    max: UNDO_LIMIT,
  });
  entry.win._history = entry.history;

  // Tool palette (Phase 0: select only — inert, but the wiring is here).
  root.querySelector(".burst-toolbox").addEventListener("click", (e) => {
    const b = e.target.closest(".burst-tool");
    if (!b) return;
    setTool(entry, b.dataset.tool);
  });

  entry.win.setKeyHandler((e) => onKey(entry, e));

  // VFS version-history revert (document menu "Revert to ▸").
  entry.win._revert = {
    enabled: () => isWritablePath(entry.path),
    flush: () => flushSave(entry),
    apply: async () => {
      entry.history?.record();
      await loadDoc(entry);
      render(entry);
    },
  };

  // Follow rename/move from any source so the label + save target stay in
  // sync; onGone closes the orphaned window.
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

  setStatus(entry, `${entry.doc.width} × ${entry.doc.height}`);
}

// ── Rendering ─────────────────────────────────────────────────────────
// Phase 0 renders the document frame: size the SVGs and paint the
// background. Object rendering lands in Phase 1 (render.js).
function render(entry) {
  const doc = entry.doc;
  const { width, height } = doc;
  for (const svg of [entry.canvas, entry.overlay]) {
    svg.setAttribute("width", String(width));
    svg.setAttribute("height", String(height));
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  }
  entry.canvas.replaceChildren();
  if (doc.bg) {
    const rect = document.createElementNS(SVGNS, "rect");
    rect.setAttribute("x", "0");
    rect.setAttribute("y", "0");
    rect.setAttribute("width", String(width));
    rect.setAttribute("height", String(height));
    rect.setAttribute("fill", doc.bg);
    entry.canvas.appendChild(rect);
  }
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
}

function setStatus(entry, text) {
  const s = entry.root?.querySelector(".burst-status");
  if (s) s.textContent = text;
}

function onKey(entry, e) {
  if (isTextInput(e)) return false;
  if (e.metaKey || e.ctrlKey) {
    if (historyKeydown(entry.history, e)) return true;
  }
  return false;
}
