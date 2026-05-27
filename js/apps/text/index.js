// Text — a minimal plaintext file editor. One window per open file,
// keyed by VFS inode id (survives renames via followById). Body is a
// single <textarea>; the cb-statusbar shows live line/col + word/char
// counts. Replaces the role Notes used to play for plain `.txt` files.

import { importCss } from "../../css-import.js";
import { tooltip } from "../../tooltip.js";
// Adopted into this window's shadow root by mountWindow (via the manifest's
// `styles`), not the global document — the window is isolated, so the
// page's CSS can't leak in and ours can't leak out. Tokens/cursor vars
// still inherit through the boundary; the shared base + glyphs come from
// js/app-styles.js. Kept as a promise; resolveAppSheets awaits it.
const styleSheet = importCss(import.meta.url, "./style.css");

import {
  stat as vfsStat,
  readById,
  writeById,
  write as vfsWrite,
  mkdir as vfsMkdir,
  isWritablePath,
} from "../../vfs/index.js";
import { followById } from "../../follow-by-id.js";
import { showWindowGroup, hideWindowGroup, TOPIC_BEFORE_CLOSE } from "../../window-actions.js";
import { on as busOn } from "../../bus.js";
import { mountWindow, getAllInstanceWindows } from "../../app-mount.js";
import { loadTemplate } from "../../template-loader.js";
import { markDocumentEdited } from "../../document-window.js";
import { mdToHtml, wrapMarkdownHtml } from "../../markdown.js";
import { wireSplitter } from "../../splitter.js";
import { createHistory, historyKeydown } from "../../undo-history.js";
import * as share from "./share.js";
import { makeShareInfo } from "../../collab/share-dialogs.js";
import { buildJoinUrl } from "../../collab/invite.js";

const SAVE_DEBOUNCE_MS = 400;
const PREVIEW_DEBOUNCE_MS = 200;
// Editor/preview split, stored as the editor's fraction of the row width so
// it adapts to window resizes. Shared across all preview windows.
const SPLIT_KEY = "cb.text.previewSplit";
const SPLIT_MIN = 0.2;
const SPLIT_MAX = 0.8;

function clampSplit(r) {
  return Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, r));
}
function storedSplit() {
  try {
    const r = parseFloat(localStorage.getItem(SPLIT_KEY) || "");
    return Number.isFinite(r) ? clampSplit(r) : 0.5;
  } catch {
    return 0.5;
  }
}

function pathLabel(path) {
  if (!path) return "Text";
  const base = path.slice(path.lastIndexOf("/") + 1);
  return base || "Text";
}

// Which kind of live preview a path warrants, by extension. `.md` renders
// through the shared markdown converter; `.html` is shown verbatim. Any
// other extension (or no path, e.g. collab peer windows) → no preview.
function previewKindForPath(path) {
  if (!path) return null;
  const lower = path.toLowerCase();
  if (lower.endsWith(".md")) return "md";
  if (lower.endsWith(".html")) return "html";
  return null;
}

function liveTexts() {
  return getAllInstanceWindows("text");
}
function isWinVisible(win) {
  return !win.classList.contains("minimized") && !win.dataset.closed;
}

// mkdir each segment of the parent chain so a lazy-created scratch
// file can land in a nested folder that doesn't exist yet. mkdir is
// idempotent in userFS but throws EEXIST on some backends — swallow.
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
  const textDocumentCfg = {
    type: "txt",
    appLabel: "Text",
    fileIcon: "px-file-text",
    folderIcon: "px-file-text",
    draftBody: { type: "txt", creator: "text", body: "" },
    open: (p) => show(p),
    exporter: {
      formats: ["pdf", "md"],
      async build(win, format) {
        const text = win._instance?.area?.value ?? "";
        if (format === "md") return text; // already plain text / markdown
        const { pdfFromText } = await import("../../export-pdf.js");
        return pdfFromText(text);
      },
    },
    extraMenuItems: (win) => [
      { type: "separator" },
      {
        label: isSharing(win._instance) ? "Stop Collab" : "Collab…",
        action: () => onShareClick(win._instance),
      },
    ],
  };

  let beforeCloseUnsub = null;
  const onPageHide = () => {
    for (const win of liveTexts()) flushSave(win._instance);
  };

  function isVisible() {
    return liveTexts().some(isWinVisible);
  }

  function bindLifecycleListeners() {
    if (beforeCloseUnsub) return;
    beforeCloseUnsub = busOn(TOPIC_BEFORE_CLOSE, (win) => {
      const entry = win._instance;
      if (!entry || win.getAttribute("app") !== "text") return;
      flushSave(entry);
      entry.unfollow?.();
      if (entry.saveTimer) {
        clearTimeout(entry.saveTimer);
        entry.saveTimer = null;
      }
      if (entry.previewTimer) {
        clearTimeout(entry.previewTimer);
        entry.previewTimer = null;
      }
      // Stop any active share so peers get notified when the owner closes
      // the window (instead of leaving the Trystero room dangling until
      // page unload).
      if (share.isSharing(entry)) share.stopSharing(entry);
    });
    window.addEventListener("pagehide", onPageHide);
  }

  async function show(path) {
    bindLifecycleListeners();
    let target = path;
    if (!target) {
      // Cold launch: restore every persisted draft as its own window.
      // mountWindow's instanceKey cache dedups concurrent show() calls,
      // so rapid double-clicks of Start menu can't double-mount a draft.
      const { restoreDrafts, createDraft } = await import("../../document-window.js");
      if (getAllInstanceWindows("text").length === 0) {
        const opened = await restoreDrafts(textDocumentCfg);
        if (opened > 0) return;
      }
      target = await createDraft(textDocumentCfg);
    }
    let entryStat = await vfsStat(target).catch(() => null);
    if (!entryStat) {
      if (!isWritablePath(target)) {
        console.warn("[text] cannot open missing read-only file:", target);
        return;
      }
      await ensureParentFolders(target).catch(() => null);
      const created = await vfsWrite(target, { type: "txt", creator: "text", body: "" });
      entryStat = created;
    }
    const id = entryStat.id;
    // Preview files default to a wider window so the split has room; this
    // only applies on first mount (the window is cached by inode after).
    const wide = previewKindForPath(entryStat.path) != null;
    const win = await mountWindow({
      app: "text",
      instanceKey: id,
      title: "text:" + id,
      label: pathLabel(entryStat.path),
      document: textDocumentCfg,
      minimized: true,
      width: wide ? 760 : 480,
      height: wide ? 460 : 360,
      isolated: true,
      styles: [styleSheet],
      body: () => loadTemplate("js/apps/text/template.html", "tpl-text"),
      setup: (mountedWin, root) => {
        const entry = {
          win: mountedWin,
          root,
          area: null,
          banner: null,
          lineCol: null,
          words: null,
          chars: null,
          split: null,
          areaWrap: null,
          splitter: null,
          preview: null,
          previewFrame: null,
          previewTimer: null,
          lastPreview: null,
          previewToggle: null,
          previewOn: true,
          saveTimer: null,
          id,
          path: entryStat.path,
        };
        mountedWin._instance = entry;
        entry.ready = wireTextWindow(entry);
      },
    });
    await win._instance.ready;
    showWindowGroup(win);
    setTimeout(() => {
      const area = win._instance.area;
      if (!area) return;
      area.focus();
      area.setSelectionRange(0, 0);
      area.scrollTop = 0;
    }, 80);
  }

  function hide() {
    for (const win of liveTexts()) {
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
    try {
      share.stopActiveSession();
    } catch {}
    try {
      beforeCloseUnsub?.();
    } catch {}
    beforeCloseUnsub = null;
    window.removeEventListener("pagehide", onPageHide);
  }

  async function wireTextWindow(entry) {
    entry.area = entry.root.querySelector(".text-area");
    entry.banner = entry.root.querySelector(".text-banner");
    entry.lineCol = entry.root.querySelector(".text-linecol");
    entry.words = entry.root.querySelector(".text-words");
    entry.chars = entry.root.querySelector(".text-chars");
    entry.split = entry.root.querySelector(".text-split");
    entry.areaWrap = entry.root.querySelector(".text-area-wrap");
    entry.splitter = entry.root.querySelector(".text-splitter");
    entry.preview = entry.root.querySelector(".text-preview");
    entry.previewFrame = entry.root.querySelector(".text-preview-frame");
    entry.previewToggle = entry.root.querySelector(".text-preview-toggle");
    entry.previewToggle?.addEventListener("click", () => {
      entry.previewOn = !entry.previewOn;
      syncPreview(entry);
    });
    wireSplitter(entry.splitter, {
      axis: "x",
      getSize: () => entry.areaWrap.getBoundingClientRect().width,
      setSize: (px) => {
        const total = entry.split.getBoundingClientRect().width;
        if (total <= 0) return;
        const ratio = clampSplit(px / total);
        applySplit(entry, ratio);
        try {
          localStorage.setItem(SPLIT_KEY, ratio.toFixed(4));
        } catch {}
      },
    });
    // Session status indicator — hidden until a session starts. Clicking
    // it toggles the share-info dialog (created when sharing starts).
    entry.shareStatus = entry.root.querySelector("cb-share-status");
    entry.shareStatus?.addEventListener("click", () => entry.shareInfo?.toggle());
    applyWritability(entry);
    await loadInto(entry);
    updateStatus(entry);
    syncPreview(entry);
    // Undo history over the textarea value (+ selection for caret
    // restore). Edits funnel through scheduleSave → commit(); rapid
    // typing within ~500ms coalesces into one step. Disabled while a
    // Share session owns the textarea (the Yjs binding rewrites it, and a
    // whole-value restore would clobber peers) — historyKeydown then
    // falls through to the textarea's native undo. sync() adopts the
    // loaded body as the baseline.
    entry.history = createHistory({
      snapshot: () => ({
        v: entry.area.value,
        s: entry.area.selectionStart,
        e: entry.area.selectionEnd,
      }),
      restore: (snap) => {
        entry.area.value = snap.v;
        try {
          entry.area.setSelectionRange(snap.s ?? snap.v.length, snap.e ?? snap.v.length);
        } catch {}
        scheduleSave(entry);
        updateStatus(entry);
        schedulePreview(entry);
      },
      equals: (a, b) => a.v === b.v,
      coalesceMs: 500,
      max: 100,
      enabled: () => !isSharing(entry),
    });
    entry.win._history = entry.history;
    entry.history.sync();
    entry.area.addEventListener("input", () => {
      markDocumentEdited(entry.win);
      scheduleSave(entry);
      updateStatus(entry);
      schedulePreview(entry);
    });
    entry.area.addEventListener("keydown", (e) => historyKeydown(entry.history, e));
    entry.area.addEventListener("blur", () => flushSave(entry));
    // selectionchange fires document-wide; only react when the active
    // selection is in our textarea.
    const onSelChange = () => {
      if (entry.root.activeElement === entry.area) updateStatus(entry);
    };
    document.addEventListener("selectionchange", onSelChange);
    entry.removeSelListener = () => document.removeEventListener("selectionchange", onSelChange);

    entry.unfollow = followById(
      entry.id,
      /** @type {any} */ ({
        onPath: (newPath) => {
          entry.path = newPath;
          updateTitle(entry);
          applyWritability(entry);
          // A rename can change the extension (e.g. notes.txt → notes.md),
          // so re-evaluate whether the preview pane should be shown.
          syncPreview(entry);
        },
        onGone: () => {
          hideWindowGroup(entry.win);
          entry.unfollow?.();
          entry.removeSelListener?.();
        },
      }),
    );
  }

  // Reconcile the preview chrome with the current file + toggle state.
  // The pane shows only for .md / .html files when the toggle is on; the
  // eye button itself shows for any previewable file. Called on load,
  // rename, and toggle.
  function syncPreview(entry) {
    if (!entry.preview) return;
    const kind = previewKindForPath(entry.path);
    const active = !!kind && entry.previewOn;
    if (entry.previewToggle) entry.previewToggle.hidden = !kind;
    updateToggleButton(entry);
    entry.preview.hidden = !active;
    if (entry.splitter) entry.splitter.hidden = !active;
    if (active) {
      applySplit(entry, storedSplit());
      renderPreview(entry);
    } else {
      // Collapse the split so the editor reclaims the full width.
      if (entry.areaWrap) entry.areaWrap.style.flex = "";
      entry.lastPreview = null;
    }
  }

  // Editor fraction of the row, applied as a percentage so it tracks
  // window resizes; the preview pane (flex: 1 1 0) takes the remainder.
  function applySplit(entry, ratio) {
    if (entry.areaWrap) entry.areaWrap.style.flex = `0 0 ${(ratio * 100).toFixed(2)}%`;
  }

  function updateToggleButton(entry) {
    const btn = entry.previewToggle;
    if (!btn) return;
    const on = entry.previewOn;
    btn.setAttribute("aria-pressed", on ? "true" : "false");
    tooltip(btn, on ? "Hide preview" : "Show preview");
    btn.classList.toggle("is-active", on);
    const icon = btn.querySelector(".px-icon");
    if (icon) icon.className = "px-icon " + (on ? "px-eye" : "px-eye-off");
  }

  function schedulePreview(entry) {
    if (!previewKindForPath(entry.path) || !entry.previewOn) return;
    if (entry.previewTimer) clearTimeout(entry.previewTimer);
    entry.previewTimer = setTimeout(() => {
      entry.previewTimer = null;
      renderPreview(entry);
    }, PREVIEW_DEBOUNCE_MS);
  }

  // Render the editor's current text into the sandboxed preview iframe.
  // Markdown is converted to a styled document; HTML is shown verbatim.
  // The empty `sandbox` attr (set in the template) neutralizes scripts, so
  // an .html file's <script> can't run against the app.
  function renderPreview(entry) {
    const kind = previewKindForPath(entry.path);
    if (!kind || !entry.previewOn || !entry.previewFrame || !entry.area) return;
    const text = entry.area.value;
    const html = kind === "md" ? wrapMarkdownHtml(mdToHtml(text)) : text;
    if (html === entry.lastPreview) return; // avoid reload flicker on no-op
    entry.lastPreview = html;
    entry.previewFrame.srcdoc = html;
  }

  function applyWritability(entry) {
    const writable = isWritablePath(entry.path);
    if (entry.area) entry.area.readOnly = !writable;
    setBanner(entry, writable ? null : "Read only — this file lives on another machine.");
  }

  // Single owner of the banner: null hides it, a string shows it with
  // that message. Used for both file-readonly and shared-session states.
  function setBanner(entry, text) {
    if (!entry.banner) return;
    if (text) {
      entry.banner.textContent = text;
      entry.banner.hidden = false;
    } else {
      entry.banner.hidden = true;
    }
  }

  // Drive chrome from a session status update. Host stays editable; a
  // peer is editable only while connected, and the banner narrates the
  // connecting / disconnected states.
  function onShareStatus(entry, s) {
    const { role, state, memberCount, hostName, hostDocName } = s;
    entry.shareStatus?.set({ role, state, memberCount, hostName });
    entry.shareInfo?.update(s);
    if (role !== "peer") return;
    if (hostDocName) setPeerTitle(entry, hostDocName);
    const editable = state === "connected";
    if (entry.area) entry.area.readOnly = !editable;
    setBanner(
      entry,
      state === "connected"
        ? null
        : state === "connecting"
          ? "Connecting to host…"
          : "Host disconnected — this session is read only.",
    );
  }

  function onShareStopped(entry) {
    entry.shareInfo?.close();
    entry.shareInfo = null;
    entry.shareStatus?.clear();
    applyWritability(entry); // restore editable state + correct banner
  }

  // Peer windows have no file; once the host's document name arrives over
  // the session, show it as the window title. cb-window reads `label`
  // only at build time, so update the rendered title element directly too.
  function setPeerTitle(entry, name) {
    if (!entry.win || !name) return;
    entry.win.setTitle(name);
  }

  function updateTitle(entry) {
    entry.win.setTitle(pathLabel(entry.path));
  }

  async function loadInto(entry) {
    try {
      const rec = await readById(entry.id);
      entry.area.value = rec?.body || "";
    } catch (e) {
      console.error("[text] load failed:", e);
      entry.area.value = "";
    }
  }

  function scheduleSave(entry) {
    entry.history?.commit();
    if (!isWritablePath(entry.path)) return;
    if (entry.saveTimer) clearTimeout(entry.saveTimer);
    entry.saveTimer = setTimeout(() => flushSave(entry), SAVE_DEBOUNCE_MS);
  }

  function flushSave(entry) {
    if (!entry?.area) return;
    if (entry.saveTimer) {
      clearTimeout(entry.saveTimer);
      entry.saveTimer = null;
    }
    if (entry.isPeer) return; // peer windows don't own the file
    if (!isWritablePath(entry.path)) return;
    const body = share.currentText(entry) ?? entry.area.value;
    writeById(entry.id, { type: "txt", creator: "text", body }).catch((e) => {
      console.error("[text] save failed:", e);
    });
  }

  function updateStatus(entry) {
    const area = entry.area;
    if (!area) return;
    const value = area.value;
    const caret = area.selectionStart ?? 0;
    let line = 1,
      col = 1;
    for (let i = 0; i < caret; i++) {
      if (value.charCodeAt(i) === 10) {
        line++;
        col = 1;
      } else col++;
    }
    const trimmed = value.trim();
    const words = trimmed ? trimmed.split(/\s+/).length : 0;
    if (entry.lineCol) entry.lineCol.textContent = `Line ${line}, Col ${col}`;
    if (entry.words) entry.words.textContent = `${words} ${words === 1 ? "word" : "words"}`;
    if (entry.chars)
      entry.chars.textContent = `${value.length} ${value.length === 1 ? "char" : "chars"}`;
  }

  function isSharing(entry) {
    return share.isSharing(entry);
  }

  async function onShareClick(entry) {
    if (!entry) return;
    if (share.isSharing(entry)) {
      await share.stopSharing(entry);
      return;
    }
    const link = await share.startSharing(entry, {
      onStatus: (s) => onShareStatus(entry, s),
      onStop: () => onShareStopped(entry),
    });
    if (link) {
      entry.shareInfo = makeShareInfo({
        app: "text",
        role: "host",
        link,
        parentWin: entry.win,
        onStop: () => share.stopSharing(entry),
      });
      entry.shareInfo.open();
    }
  }

  // Mount a transient session window for a joining peer. No
  // instanceKey → fresh window each call. No document config → no
  // draft, no rename, no recents. The peer window stays hidden behind a
  // “Connecting…” utility window until the host is reached — only then is
  // the (now-populated) document window revealed.
  // `descriptor` is { roomId, secret, hostPubkey }.
  async function mountPeerWindow(descriptor) {
    const win = await mountWindow({
      app: "text",
      title: "text-peer:" + (descriptor.hostPubkey?.slice(0, 8) || "session"),
      label: "Connecting…",
      minimized: true,
      width: 480,
      height: 360,
      isolated: true,
      styles: [styleSheet],
      body: () => loadTemplate("js/apps/text/template.html", "tpl-text"),
      setup: (mountedWin, root) => {
        const entry = {
          win: mountedWin,
          root,
          area: null,
          banner: null,
          lineCol: null,
          words: null,
          chars: null,
          saveTimer: null,
          id: null,
          path: null,
          isPeer: true,
        };
        mountedWin._instance = entry;
        entry.ready = wirePeerWindow(entry, descriptor).catch((e) =>
          console.error("[text] peer join failed:", e),
        );
      },
    });
    // Show right away — the connecting state lives in the window chrome
    // (share-status chip + read-only banner), not a separate dialog.
    showWindowGroup(win);
  }

  async function wirePeerWindow(entry, descriptor) {
    entry.area = entry.root.querySelector(".text-area");
    entry.banner = entry.root.querySelector(".text-banner");
    entry.lineCol = entry.root.querySelector(".text-linecol");
    entry.words = entry.root.querySelector(".text-words");
    entry.chars = entry.root.querySelector(".text-chars");
    entry.shareStatus = entry.root.querySelector("cb-share-status");
    entry.shareStatus?.addEventListener("click", () => entry.shareInfo?.toggle());
    entry.shareInfo = makeShareInfo({
      app: "text",
      role: "peer",
      parentWin: entry.win,
      link: buildJoinUrl({
        scheme: "text",
        secret: descriptor.secret,
        hostPubkey: descriptor.hostPubkey,
      }),
      onStop: () => share.stopSharing(entry),
    });
    // Peer window starts read-only until the host is found; sync brings
    // down the host's content and onShareStatus flips editability.
    entry.area.readOnly = true;
    entry.area.addEventListener("input", () => updateStatus(entry));
    const onSelChange = () => {
      if (entry.root.activeElement === entry.area) updateStatus(entry);
    };
    document.addEventListener("selectionchange", onSelChange);
    entry.removeSelListener = () => document.removeEventListener("selectionchange", onSelChange);
    updateStatus(entry);

    await share.startPeerSession(entry, descriptor, {
      onStatus: (s) => onShareStatus(entry, s),
      onStop: () => {
        // Session ended — close the info dialog + remove the
        // selectionchange listener before closing the transient window.
        try {
          entry.shareInfo?.close();
        } catch {}
        entry.shareInfo = null;
        entry.removeSelListener?.();
        try {
          entry.win.dataset.closed = "1";
        } catch {}
        hideWindowGroup(entry.win);
      },
    });
  }

  async function openUrl(url) {
    const u = url instanceof URL ? url : null;
    if (!u) return;
    const { parseJoinParams, roomIdForSecret } = await import("../../collab/invite.js");
    const params = parseJoinParams(u);
    if (!params) return;
    const roomId = await roomIdForSecret(params.secret);
    await mountPeerWindow({ roomId, secret: params.secret, hostPubkey: params.hostPubkey });
  }

  return { show, hide, isVisible, openFile, openUrl, onQuit };
}
