// Text — a minimal plaintext file editor. One window per open file,
// keyed by VFS inode id (survives renames via followById). Body is the
// shared CodeMirror editor (js/code-editor.js, language: null = plain),
// the same editor Weave uses for in-world-web page editing — so Text and
// Weave share one theme, one keymap, one undo/history, one collab path.
// The cb-statusbar shows live line/col + word/char counts driven off the
// editor's update listener. Replaces the role Notes used to play for
// plain `.txt` files.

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
  readBlob as vfsReadBlob,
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
import { createCodeEditor } from "../../code-editor.js";
import * as share from "./share.js";
import {
  createVoice,
  preferredEngine,
  setPreferredEngine,
  preferredRate,
} from "../../tts/index.js";
import { groupedEngines, DEFAULT_ENGINE } from "../../tts/voices/index.js";
import { splitSpeechChunks } from "../../tts/chunk.js";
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

// Which kind of live preview a name warrants, by extension. `.md` renders
// through the shared markdown converter; `.html` is shown verbatim. Any
// other extension (or empty) → no preview. Works on either a full VFS
// path or a bare filename — collab peers pass the host's docName here.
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
        label: speakingEntry === win._instance ? "Stop Speaking" : "Speak",
        action: () =>
          speakingEntry === win._instance ? stopSpeaking() : speakDocument(win._instance),
      },
      {
        label: "Voice",
        items: groupedEngines().flatMap(({ group, engines }) => [
          { header: group },
          ...engines.map((e) => ({
            label: e.short,
            indicator: "radio",
            // Star the factory default so it's findable among 28 voices.
            trailingIcon: e.id === DEFAULT_ENGINE ? "px-star-solid" : undefined,
            current: e.id === preferredEngine(),
            action: () => setPreferredEngine(e.id),
          })),
        ]),
      },
      { type: "separator" },
      {
        label: isSharing(win._instance) ? "Stop Collab" : "Collab…",
        action: () => onShareClick(win._instance),
      },
    ],
  };

  // ── Speak (js/tts system service) ─────────────────────────────────
  // One voice per app instance, created lazily on the first Speak and
  // disposed in onQuit. The document is spoken as sentence-grouped chunks
  // (splitSpeechChunks) rendered just-in-time, so a long file starts
  // talking immediately instead of blocking on one huge synth call — and
  // Stop takes effect at the next chunk boundary at the latest.
  let voice = null;
  let speakingEntry = null; // the entry currently being spoken, else null
  let speakToken = 0; // bumped to cancel an in-flight chunk loop

  async function speakDocument(entry) {
    stopSpeaking();
    const chunks = splitSpeechChunks(entry.editor?.getValue() ?? "");
    if (!chunks.length) return;
    if (!voice) voice = createVoice();
    voice.setEngine(preferredEngine());
    voice.setRate(preferredRate());
    // Menu click = user gesture; prime the AudioContext so the first
    // utterance isn't muted by autoplay policy.
    voice.unlock();
    const token = ++speakToken;
    speakingEntry = entry;
    try {
      for (const chunk of chunks) {
        if (token !== speakToken) return;
        await voice.speak(chunk);
      }
    } finally {
      if (token === speakToken) speakingEntry = null;
    }
  }

  function stopSpeaking() {
    speakToken++;
    speakingEntry = null;
    voice?.stop();
  }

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
      if (entry === speakingEntry) stopSpeaking();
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
          editor: null,
          editorMount: null,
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
    stopSpeaking();
    voice?.dispose();
    voice = null;
    try {
      share.stopActiveSession();
    } catch {}
    try {
      beforeCloseUnsub?.();
    } catch {}
    beforeCloseUnsub = null;
    window.removeEventListener("pagehide", onPageHide);
  }

  // The chrome (statusbar fields, split/splitter, preview-toggle click,
  // share-status click) shared by owner and peer windows. Both callers
  // diverge after this — owner loads the file + sets up history/followById,
  // peer brings up the share session — so the helper only covers what's
  // identical between them.
  function wireWindowChrome(entry) {
    entry.editorMount = entry.root.querySelector(".text-area-wrap");
    entry.banner = entry.root.querySelector(".text-banner");
    entry.lineCol = entry.root.querySelector(".text-linecol");
    entry.words = entry.root.querySelector(".text-words");
    entry.chars = entry.root.querySelector(".text-chars");
    entry.split = entry.root.querySelector(".text-split");
    entry.areaWrap = entry.editorMount;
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
  }

  async function wireTextWindow(entry) {
    wireWindowChrome(entry);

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
      parent: entry.editorMount,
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

    // Document menu's "Revert to ▸" (VFS version history). Disabled while
    // collab is live — a whole-doc restore would clobber peers. setValue
    // suppresses onChange, so applying the restored body doesn't schedule
    // a save of its own (the record already holds it).
    entry.win._revert = {
      enabled: () => !isSharing(entry) && isWritablePath(entry.path),
      flush: () => flushSave(entry),
      apply: async () => {
        const body = await readFileBody(entry);
        entry.editor?.setValue(body);
        updateStatus(entry);
        renderPreview(entry);
      },
    };

    applyWritability(entry);
    updateStatus(entry);
    syncPreview(entry);

    entry.unfollow = followById(
      entry.id,
      /** @type {any} */ ({
        onPath: (newPath) => {
          entry.path = newPath;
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
    if (!kind || !entry.previewOn || !entry.previewFrame || !entry.editor) return;
    const text = entry.editor.getValue();
    const html = kind === "md" ? wrapMarkdownHtml(mdToHtml(text)) : text;
    if (html === entry.lastPreview) return; // avoid reload flicker on no-op
    entry.lastPreview = html;
    entry.previewFrame.srcdoc = html;
  }

  function applyWritability(entry) {
    const writable = isWritablePath(entry.path);
    entry.editor?.setReadOnly(!writable);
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
    if (hostDocName && entry.path !== hostDocName) {
      setPeerTitle(entry, hostDocName);
      // Host's filename drives the preview kind + editor syntax. previewKindForPath
      // doesn't care that this is a bare name, not a VFS path — only the extension.
      entry.path = hostDocName;
      entry.editor?.setLanguage(languageForPath(hostDocName));
      syncPreview(entry);
    }
    const editable = state === "connected";
    entry.editor?.setReadOnly(!editable);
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

  // Read the file body off VFS so wireTextWindow can seed the editor's
  // initial doc directly (avoids a load-then-setValue round trip that
  // would briefly show empty content).
  async function readFileBody(entry) {
    try {
      const rec = await readById(entry.id);
      // Native text docs store their content inline as `body`. Files that
      // arrived another way (terminal `>` redirect, drag-in) are generic
      // `type: "file"` records whose bytes live in a blob — read those
      // through the storage-agnostic readBlob and decode as UTF-8 text.
      if (rec && typeof rec.body === "string") return rec.body;
      const blob = await vfsReadBlob(entry.path);
      return blob ? await blob.text() : "";
    } catch (e) {
      console.error("[text] load failed:", e);
      return "";
    }
  }

  function scheduleSave(entry) {
    if (!isWritablePath(entry.path)) return;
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
    if (!isWritablePath(entry.path)) return;
    const body = share.currentText(entry) ?? entry.editor.getValue();
    // Returned so the document menu's Revert flow can await the flush
    // before restoring a version (fire-and-forget callers ignore it).
    return writeById(entry.id, { type: "txt", creator: "text", body }).catch((e) => {
      console.error("[text] save failed:", e);
    });
  }

  function updateStatus(entry) {
    const editor = entry.editor;
    if (!editor) return;
    const state = editor.view.state;
    const sel = state.selection.main;
    const lineObj = state.doc.lineAt(sel.head);
    const line = lineObj.number;
    const col = sel.head - lineObj.from + 1;
    const value = state.doc.toString();
    const trimmed = value.trim();
    const words = trimmed ? trimmed.split(/\s+/).length : 0;
    const chars = value.length;
    if (entry.lineCol) entry.lineCol.textContent = `Line ${line}, Col ${col}`;
    if (entry.words) entry.words.textContent = `${words} ${words === 1 ? "word" : "words"}`;
    if (entry.chars) entry.chars.textContent = `${chars} ${chars === 1 ? "char" : "chars"}`;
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
          editor: null,
          editorMount: null,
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
    wireWindowChrome(entry);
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
      parent: entry.editorMount,
      doc: "",
      language: null,
      readOnly: true,
      onChange: () => {
        updateStatus(entry);
        schedulePreview(entry);
      },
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

  // ── Scripting verbs (manifest `verbs:` — docs/cross-app-scripting.md) ──
  // Editing verbs act on the frontmost open text window.
  function frontEntry() {
    const wins = liveTexts().filter(isWinVisible);
    const win = wins.find((w) => w.classList.contains("active")) || wins[wins.length - 1];
    if (!win) {
      const err = new Error("no Text window is open");
      /** @type {any} */ (err).code = "APP_NOT_RUNNING";
      throw err;
    }
    return win._instance;
  }

  // Unlike show() with no path (which restores existing drafts first),
  // `new` always creates a fresh draft window.
  async function newDoc(args = {}) {
    bindLifecycleListeners();
    const { createDraft } = await import("../../document-window.js");
    const target = await createDraft(textDocumentCfg);
    await show(target);
    const text = typeof args.text === "string" ? args.text : "";
    if (text) {
      const entry = liveTexts()
        .map((w) => w._instance)
        .find((e) => e.path === target);
      if (entry?.editor) {
        entry.editor.setValue(text); // suppresses onChange → save explicitly
        markDocumentEdited(entry.win);
        updateStatus(entry);
        renderPreview(entry);
        flushSave(entry);
      }
    }
    return target;
  }

  // The frontmost window, verified writable — the target for every editing
  // verb (scripting has no per-window addressing; it always drives the
  // focused window). Throws EROFS on a read-only doc.
  function writableFront() {
    const entry = frontEntry();
    if (!entry.editor) return null;
    if (!entry.isPeer && !isWritablePath(entry.path)) {
      const err = new Error("the frontmost Text window is read only");
      /** @type {any} */ (err).code = "EROFS";
      throw err;
    }
    return entry;
  }

  function insertText({ text }) {
    const entry = writableFront();
    if (!entry) return;
    const view = entry.editor.view;
    view.dispatch(view.state.replaceSelection(text));
    markDocumentEdited(entry.win);
  }

  // Append text as a NEW LINE at the end of the document (the LLM-friendly
  // "add a line that says …" — insertText writes at the caret instead).
  function appendLine({ text }) {
    const entry = writableFront();
    if (!entry) return;
    const view = entry.editor.view;
    const end = view.state.doc.length;
    const insert = (end > 0 ? "\n" : "") + text;
    view.dispatch({
      changes: { from: end, insert },
      selection: { anchor: end + insert.length },
    });
    markDocumentEdited(entry.win);
  }

  // Replace the ENTIRE document with `text` ("write …" / "set the document to …").
  function setContent({ text }) {
    const entry = writableFront();
    if (!entry) return;
    const view = entry.editor.view;
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
    markDocumentEdited(entry.win);
  }

  function content() {
    return frontEntry().editor?.getValue() ?? "";
  }

  async function save() {
    await flushSave(frontEntry());
  }

  return {
    show,
    hide,
    isVisible,
    openFile,
    openUrl,
    onQuit,
    newDoc,
    insertText,
    appendLine,
    setContent,
    content,
    save,
  };
}
