// Text — a minimal plaintext file editor. One window per open file,
// keyed by VFS inode id (survives renames via followById). Body is the
// shared CodeMirror editor (js/code-editor.js, language: null = plain),
// the same editor Weave uses for in-world-web page editing — so Text and
// Weave share one theme, one keymap, one undo/history, one collab path.
// The cb-statusbar shows live line/col + word/char counts driven off the
// editor's update listener. Replaces the role Notes used to play for
// plain `.txt` files.
//
// Real-port to pc-ui: defineApp is singleton-only and doesn't fit a
// multi-instance document app, so Text drives mountWindow directly per
// file but builds each window's body declaratively via the pc-ui widget catalog (VStack /
// Statusbar — the renderer hooks into the per-window emotion instance
// the same way defineApp would. Reactive state (createMutable on the
// entry) drives the banner text, preview pane visibility, statusbar
// counts and share-status chip; the CodeMirror editor host and the
// preview iframe are mounted through ref callbacks (their APIs are
// imperative).

import { createMutable, createEffect } from "solid-js";
import {
  importCss,
  VStack,
  Statusbar,
  Box,
  Webview,
  Button,
  ShareStatus,
} from "pc-ui";
import { render } from "../../lib/pc-ui-dom/renderer.js";
import { activeWin } from "../../lib/pc-ui-dom/active-win.js";
import { activeCss } from "../../lib/pc-ui-dom/active-emotion.js";
import { makeEmotionInstance } from "../../lib/pc-ui-dom/emotion-css.js";
import { tooltip } from "../../tooltip.js";
import { applyIconMaskStyle } from "../../lib/pc-ui-recipes/icon.js";

// pc-ui's body wrapper sheet (defineApp's default; multi-instance apps
// can't use defineApp, but they still want the same `.pcui-app-body`
// reset/flex column behavior since the body component uses it). This is
// the ONLY sheet the text app adopts — every per-Box / banner / splitter
// / statusbar rule lives inline as emotion `style: {...}` further down,
// including the `& .cm-ySelectionInfo` override for y-codemirror's
// remote-cursor name label (nested under the editor host so it adopts
// into the same per-window emotion cache).
const appBodySheet = importCss(import.meta.url, "../../lib/pc-ui-styles/app-body.css");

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
import { markDocumentEdited } from "../../document-window.js";
import { mdToHtml, wrapMarkdownHtml } from "../../markdown.js";
import { wireSplitter } from "../../splitter.js";
import { createCodeEditor } from "../../code-editor.js";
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

// Editor language (createCodeEditor's `language` arg / setLanguage) keyed off
// the file extension — same mapping Weave uses, mirrors previewKindForPath
// so the editor highlights what the preview pane renders. null = plain text.
function languageForPath(path) {
  const kind = previewKindForPath(path);
  return kind === "md" ? "markdown" : kind === "html" ? "html" : null;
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
        const text = win._instance?.editor?.getValue() ?? "";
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
      // page unload). leaveSession calls editor.setCollab(null) before
      // destroying the Y.Doc, so the editor stays usable for the brief
      // post-close moment — but destroy it next so CM's resources go too.
      if (share.isSharing(entry)) share.stopSharing(entry);
      try {
        entry.editor?.destroy();
      } catch {}
      entry.editor = null;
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
      // Only the shared pc-ui app-body sheet — everything app-specific is
      // inline emotion (see TextBody). No per-app style.css anymore.
      styles: [appBodySheet],
      body: () => {
        // The body holds a single placeholder div. The setup callback
        // (which runs after the shadow root + adopted sheets are in
        // place) renders the Solid tree into it.
        const container = document.createElement("div");
        container.classList.add("pcui-app-body");
        return container;
      },
      setup: (mountedWin, root) => {
        // Reactive per-window state, driven by the Solid effects in the
        // body component. Imperative refs (editor host, banner element,
        // preview iframe, splitter, share-status chip) are populated via
        // ref callbacks inside the component.
        const state = createMutable({
          /** @type {string|null} */
          path: entryStat.path,
          /** @type {string|null} */
          bannerText: null,
          previewOn: true,
          lineColText: "Line 1, Col 1",
          wordsText: "0 words",
          charsText: "0 chars",
        });

        const entry = {
          win: mountedWin,
          root,
          state,
          editor: null,
          editorHost: null,
          areaWrapEl: null,
          splitEl: null,
          splitterEl: null,
          previewFrameEl: null,
          shareStatusEl: null,
          previewTimer: null,
          lastPreview: null,
          saveTimer: null,
          disposeRoot: null,
          id,
          get path() {
            return state.path;
          },
          set path(v) {
            state.path = v;
          },
        };
        mountedWin._instance = entry;

        // Render the declarative body. createRoot keeps the reactive
        // graph alive past this synchronous call (Solid's render()
        // already wraps an internal createRoot, so we capture its
        // disposer through render's return value).
        activeWin.current = mountedWin;
        activeCss.current = makeEmotionInstance(/** @type {any} */ (mountedWin).$root);
        try {
          const container = root.querySelector(".pcui-app-body");
          entry.disposeRoot = render(() => TextBody(entry), container);
        } finally {
          activeWin.current = null;
          activeCss.current = null;
        }

        entry.ready = wireTextWindow(entry);
      },
    });
    await win._instance.ready;
    showWindowGroup(win);
    setTimeout(() => {
      win._instance.editor?.focus();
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
    // Load the file BEFORE mounting CM so the initial doc is the file's
    // content (avoids one "" → body setValue churn). loadFileBody is
    // safe to call before the editor exists — it just stashes the body.
    const initial = await readFileBody(entry);

    // Mount the shared CM editor. Callbacks split three ways:
    //   onChange       — every doc change (local OR remote yCollab apply),
    //                    drives save / counts / preview. The editor's own
    //                    `suppress` flag silences this on the setValue path,
    //                    so the initial-doc seed (above) doesn't self-fire.
    //   onUserEdit     — local user-input transactions only, so the dirty
    //                    flag stays clean during collab (the ySync apply
    //                    that lands a remote peer's edit is a doc change
    //                    too, but carries no userEvent).
    //   onSelectionChange — cursor moves without typing; refreshes the
    //                    line/col counter.
    entry.editor = createCodeEditor({
      parent: entry.editorHost,
      doc: initial,
      language: languageForPath(entry.path),
      readOnly: !isWritablePath(entry.path),
      onChange: () => {
        scheduleSave(entry);
        updateStatus(entry);
        schedulePreview(entry);
      },
      onUserEdit: () => markDocumentEdited(entry.win),
      onSelectionChange: () => updateStatus(entry),
    });

    // Document-window menu's Undo/Redo route through win._history (see
    // js/document-window.js). Disable during a share session — Y.UndoManager
    // owns undo then, reachable via the Mod-Z keymap (yUndoManagerKeymap),
    // and a whole-doc CM-history undo would clobber remote peers.
    entry.win._history = {
      canUndo: () => !isSharing(entry) && entry.editor.canUndo(),
      canRedo: () => !isSharing(entry) && entry.editor.canRedo(),
      undo: () => {
        if (!isSharing(entry)) entry.editor.undo();
      },
      redo: () => {
        if (!isSharing(entry)) entry.editor.redo();
      },
    };

    applyWritability(entry);
    updateStatus(entry);
    syncPreview(entry);

    entry.unfollow = followById(
      entry.id,
      /** @type {any} */ ({
        onPath: (newPath) => {
          entry.state.path = newPath;
          updateTitle(entry);
          applyWritability(entry);
          // A rename can change the extension (e.g. notes.txt → notes.md),
          // so re-evaluate the editor's syntax highlighting AND whether
          // the preview pane should be shown.
          entry.editor?.setLanguage(languageForPath(newPath));
          syncPreview(entry);
        },
        onGone: () => {
          hideWindowGroup(entry.win);
          entry.unfollow?.();
        },
      }),
    );
  }

  // Reconcile the preview chrome with the current file + toggle state.
  // The pane shows only for .md / .html files when the toggle is on; the
  // eye button itself shows for any previewable file. Called on load,
  // rename, and toggle.
  function syncPreview(entry) {
    const kind = previewKindForPath(entry.state.path);
    const active = !!kind && entry.state.previewOn;
    if (active) {
      applySplit(entry, storedSplit());
      renderPreview(entry);
    } else {
      // Collapse the split so the editor reclaims the full width.
      if (entry.areaWrapEl) entry.areaWrapEl.style.flex = "";
      entry.lastPreview = null;
    }
  }

  // Editor fraction of the row, applied as a percentage so it tracks
  // window resizes; the preview pane (flex: 1 1 0) takes the remainder.
  function applySplit(entry, ratio) {
    if (entry.areaWrapEl) entry.areaWrapEl.style.flex = `0 0 ${(ratio * 100).toFixed(2)}%`;
  }

  function schedulePreview(entry) {
    if (!previewKindForPath(entry.state.path) || !entry.state.previewOn) return;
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
    const kind = previewKindForPath(entry.state.path);
    if (!kind || !entry.state.previewOn || !entry.previewFrameEl || !entry.editor) return;
    const text = entry.editor.getValue();
    const html = kind === "md" ? wrapMarkdownHtml(mdToHtml(text)) : text;
    if (html === entry.lastPreview) return; // avoid reload flicker on no-op
    entry.lastPreview = html;
    entry.previewFrameEl.srcdoc = html;
  }

  function applyWritability(entry) {
    const writable = isWritablePath(entry.state.path);
    entry.editor?.setReadOnly(!writable);
    setBanner(entry, writable ? null : "Read only — this file lives on another machine.");
  }

  // Single owner of the banner: null hides it, a string shows it with
  // that message. Used for both file-readonly and shared-session states.
  function setBanner(entry, text) {
    entry.state.bannerText = text;
  }

  // Drive chrome from a session status update. Host stays editable; a
  // peer is editable only while connected, and the banner narrates the
  // connecting / disconnected states.
  function onShareStatus(entry, s) {
    const { role, state: connState, memberCount, hostName, hostDocName } = s;
    entry.shareStatusEl?.set({ role, state: connState, memberCount, hostName });
    entry.shareInfo?.update(s);
    if (role !== "peer") return;
    if (hostDocName) setPeerTitle(entry, hostDocName);
    const editable = connState === "connected";
    entry.editor?.setReadOnly(!editable);
    setBanner(
      entry,
      connState === "connected"
        ? null
        : connState === "connecting"
          ? "Connecting to host…"
          : "Host disconnected — this session is read only.",
    );
  }

  function onShareStopped(entry) {
    entry.shareInfo?.close();
    entry.shareInfo = null;
    entry.shareStatusEl?.clear();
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
    entry.win.setTitle(pathLabel(entry.state.path));
  }

  // Read the file body off VFS so wireTextWindow can seed the editor's
  // initial doc directly (avoids a load-then-setValue round trip that
  // would briefly show empty content).
  async function readFileBody(entry) {
    try {
      const rec = await readById(entry.id);
      return rec?.body || "";
    } catch (e) {
      console.error("[text] load failed:", e);
      return "";
    }
  }

  function scheduleSave(entry) {
    if (!isWritablePath(entry.state.path)) return;
    if (entry.saveTimer) clearTimeout(entry.saveTimer);
    entry.saveTimer = setTimeout(() => flushSave(entry), SAVE_DEBOUNCE_MS);
  }

  function flushSave(entry) {
    if (!entry?.editor) return;
    if (entry.saveTimer) {
      clearTimeout(entry.saveTimer);
      entry.saveTimer = null;
    }
    if (entry.isPeer) return; // peer windows don't own the file
    if (!isWritablePath(entry.state.path)) return;
    const body = share.currentText(entry) ?? entry.editor.getValue();
    writeById(entry.id, { type: "txt", creator: "text", body }).catch((e) => {
      console.error("[text] save failed:", e);
    });
  }

  function updateStatus(entry) {
    const editor = entry.editor;
    if (!editor) return;
    const editorState = editor.view.state;
    const sel = editorState.selection.main;
    const lineObj = editorState.doc.lineAt(sel.head);
    const line = lineObj.number;
    const col = sel.head - lineObj.from + 1;
    const value = editorState.doc.toString();
    const trimmed = value.trim();
    const words = trimmed ? trimmed.split(/\s+/).length : 0;
    const chars = value.length;
    entry.state.lineColText = `Line ${line}, Col ${col}`;
    entry.state.wordsText = `${words} ${words === 1 ? "word" : "words"}`;
    entry.state.charsText = `${chars} ${chars === 1 ? "char" : "chars"}`;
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
      styles: [appBodySheet],
      body: () => {
        const container = document.createElement("div");
        container.classList.add("pcui-app-body");
        return container;
      },
      setup: (mountedWin, root) => {
        const state = createMutable({
          /** @type {string|null} */
          path: null,
          /** @type {string|null} */
          bannerText: null,
          previewOn: false,
          lineColText: "Line 1, Col 1",
          wordsText: "0 words",
          charsText: "0 chars",
        });
        const entry = {
          win: mountedWin,
          root,
          state,
          editor: null,
          editorHost: null,
          areaWrapEl: null,
          splitEl: null,
          splitterEl: null,
          previewFrameEl: null,
          shareStatusEl: null,
          saveTimer: null,
          previewTimer: null,
          lastPreview: null,
          disposeRoot: null,
          id: null,
          isPeer: true,
          get path() {
            return state.path;
          },
          set path(v) {
            state.path = v;
          },
        };
        mountedWin._instance = entry;
        activeWin.current = mountedWin;
        activeCss.current = makeEmotionInstance(/** @type {any} */ (mountedWin).$root);
        try {
          const container = root.querySelector(".pcui-app-body");
          entry.disposeRoot = render(() => TextBody(entry), container);
        } finally {
          activeWin.current = null;
          activeCss.current = null;
        }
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
    // down the host's content (via yCollab's ySync) and onShareStatus
    // flips editability when the host is verified.
    entry.editor = createCodeEditor({
      parent: entry.editorHost,
      doc: "",
      language: null,
      readOnly: true,
      onChange: () => updateStatus(entry),
      onSelectionChange: () => updateStatus(entry),
    });
    updateStatus(entry);

    await share.startPeerSession(entry, descriptor, {
      onStatus: (s) => onShareStatus(entry, s),
      onStop: () => {
        // Session ended — close the info dialog + tear down the editor
        // before closing the transient window.
        try {
          entry.shareInfo?.close();
        } catch {}
        entry.shareInfo = null;
        try {
          entry.editor?.destroy();
        } catch {}
        entry.editor = null;
        try {
          entry.win.dataset.closed = "1";
        } catch {}
        try {
          entry.disposeRoot?.();
        } catch {}
        entry.disposeRoot = null;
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

  // ── declarative body component ─────────────────────────────────────

  // Built as a Solid component returning a widget tree. The CodeMirror
  // editor host, preview iframe, splitter, and cb-share-status are
  // attached via ref callbacks — their APIs are imperative — but the
  // banner text, statusbar counts, preview-pane visibility, and toggle
  // icon are reactive bindings off `entry.state`.
  function TextBody(entry) {
    const state = entry.state;
    // Track the preview-on flag and the current path so the splitter +
    // preview pane appear/disappear when the user toggles the eye or
    // renames .txt → .md.
    createEffect(() => {
      void state.previewOn;
      void state.path;
      syncPreview(entry);
    });

    return VStack(
      // Outer column — fill the cb-body shadow flex slot.
      {
        style: {
          width: "100%",
          height: "100%",
          boxSizing: "border-box",
          display: "flex",
          flexDirection: "column",
        },
      },
      // Read-only / share-session banner. Hidden when state.bannerText
      // is null; otherwise renders an accent-tinted strip above the editor.
      // Box (primitive) takes inline style + reactive text child; Label
      // would force the recipe's `pcui-label` baseline which we don't
      // want for a strip-of-text banner.
      Box(
        {
          style: {
            flex: "0 0 auto",
            padding: "4px 10px",
            background: "rgb(var(--c-accent) / 0.12)",
            borderBottom: "1px solid rgb(var(--c-accent) / 0.35)",
            color: "rgb(var(--c-fg) / 0.85)",
            fontSize: "13px",
            lineHeight: "1.2",
          },
          hidden: () => state.bannerText == null,
        },
        () => state.bannerText || "",
      ),
      Box(
        // Editor + optional preview row. The column flex on the outer
        // VStack gives this row the height between banner and statusbar.
        {
          style: {
            flex: "1 1 auto",
            display: "flex",
            minHeight: 0,
          },
          ref: (el) => {
            entry.splitEl = el;
          },
        },
        Box({
          // Editor host. CodeMirror mounts .cm-editor as a direct child
          // here (createCodeEditor in wireTextWindow). The nested `&
          // .cm-ySelectionInfo` selector restyles y-codemirror's remote-
          // cursor name label inside the editor: y-codemirror's baseTheme
          // attaches into the CM view (StyleModule crosses the shadow
          // boundary), but our app-level override belongs on the editor
          // host so it nests inside the same per-window emotion cache.
          style: {
            flex: "1 1 0",
            position: "relative",
            minHeight: 0,
            minWidth: 0,
            "& .cm-ySelectionInfo": {
              fontFamily: "'VT323', monospace",
              fontSize: "13px",
            },
          },
          ref: (el) => {
            entry.areaWrapEl = el;
            entry.editorHost = el;
          },
        }),
        Box({
          // Draggable 1px divider between editor and preview (wired in
          // the ref via js/splitter.js). The track stays exactly 1px wide
          // — hover and the `.is-dragging` class wireSplitter adds only
          // re-tint it. A wider invisible ::before grab strip keeps the
          // 1px line easy to grab.
          style: {
            flex: "0 0 1px",
            position: "relative",
            background: "rgb(var(--c-fg) / 0.18)",
            cursor: "var(--cursor-col-resize)",
            zIndex: 1,
            "&::before": {
              content: '""',
              position: "absolute",
              inset: "0 -4px",
            },
            "&:hover": { background: "rgb(var(--c-accent) / 0.6)" },
            "&.is-dragging": { background: "rgb(var(--c-accent) / 0.6)" },
          },
          hidden: () => !showPreviewPane(state),
          ref: (el) => {
            entry.splitterEl = el;
            wireSplitter(el, {
              axis: "x",
              getSize: () => entry.areaWrapEl?.getBoundingClientRect().width || 0,
              setSize: (px) => {
                const total = entry.splitEl?.getBoundingClientRect().width || 0;
                if (total <= 0) return;
                const ratio = clampSplit(px / total);
                applySplit(entry, ratio);
                try {
                  localStorage.setItem(SPLIT_KEY, ratio.toFixed(4));
                } catch {}
              },
            });
          },
        }),
        Box(
          // Preview pane — flex column holding the sandboxed iframe. Shown
          // only for .md / .html files when the toggle is on (`hidden`
          // reactively toggles via showPreviewPane). The explicit `[hidden]`
          // branch is required because the inline `display: flex` would
          // otherwise override the browser default `[hidden]` rule and the
          // pane would keep taking layout width.
          {
            style: {
              flex: "1 1 0",
              minWidth: 0,
              display: "flex",
              "&[hidden]": { display: "none" },
            },
            hidden: () => !showPreviewPane(state),
          },
          Webview({
            // Preview iframe. Webview defaults to `sandbox=""` so a user
            // .html file's `<script>` can't run against the host page.
            style: {
              flex: "1",
              width: "100%",
              border: 0,
              background: "var(--bg-window)",
            },
            "aria-label": "Preview",
            ref: (el) => {
              entry.previewFrameEl = el;
            },
          }),
        ),
      ),
      Statusbar(
        {},
        Box(
          // Line/col counter — tabular-nums so digits don't reflow as the
          // counter advances. Plain Box (not Label) because the pc-ui
          // Label widget doesn't accept inline `style:` yet — Box is the
          // primitive that does, and the Statusbar's `& > *` rule covers
          // the truncate/min-width treatment regardless of child element.
          { style: { fontVariantNumeric: "tabular-nums" } },
          () => state.lineColText,
        ),
        Box({ style: SEP_STYLE }, "·"),
        Box({}, () => state.wordsText),
        Box({ style: SEP_STYLE }, "·"),
        Box(
          { style: { fontVariantNumeric: "tabular-nums" } },
          () => state.charsText,
        ),
        Button({
          // Preview-toggle eye — right-aligned via margin-left:auto, just
          // left of the share-status chip. Borderless, accent-colored when
          // the toggle is on; tooltip text follows the state.
          style: () => ({
            marginLeft: "auto",
            flex: "0 0 auto",
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            padding: "1px 3px",
            border: 0,
            background: "transparent",
            color: state.previewOn ? "rgb(var(--c-accent))" : "inherit",
            "&:hover": { color: "rgb(var(--c-fg) / 0.85)" },
            "& .px-icon": { width: "15px", height: "15px" },
          }),
          hidden: () => !previewKindForPath(state.path),
          "aria-pressed": () => (state.previewOn ? "true" : "false"),
          onClick: () => {
            state.previewOn = !state.previewOn;
          },
          ref: (el) => {
            createEffect(() => {
              tooltip(el, state.previewOn ? "Hide preview" : "Show preview");
            });
          },
          // Icon swap (px-eye ↔ px-eye-off) — mask URL + currentColor
          // are written inline by applyIconMaskStyle; a reactive ref +
          // createEffect re-applies on state.previewOn flip.
          label: Box({
            ref: (el) => {
              createEffect(() => {
                applyIconMaskStyle(el, state.previewOn ? "eye" : "eye-off");
              });
            },
          }),
        }),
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

  // Statusbar separator dot — repeats inline three times, so factored
  // out as a constant rather than promoted to a styled() helper (this
  // is the only place it lives).
  const SEP_STYLE = { opacity: 0.45, padding: "0 2px" };

  function showPreviewPane(state) {
    return !!previewKindForPath(state.path) && state.previewOn;
  }

  return { show, hide, isVisible, openFile, openUrl, onQuit };
}
