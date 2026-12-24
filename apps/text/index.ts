// Text — a minimal plaintext file editor. One window per open file, keyed by
// VFS inode id (survives renames via followById). The body is the toolkit's
// CodeEditor (shared editing, language:null = plain) split against a live
// markdown/html preview, with a yore-statusbar (line/col + word/char counts, a
// preview-toggle eye, and the collab share-status chip) — all in view.ts. This
// file is the DOM-free lifecycle (the no-DOM gate): every yore-window uses the
// shared typed document-window policy handle. Pure
// logic lives in text-model.ts; the
// one genuine `window` global (pagehide flush) lives in text-window.ts; collab
// transport stays in share.js.

import { documentSaves, type DocumentSaves } from "../../sdk/system/documents/saves.ts";
import type { FileBase } from "../../sdk/system/files.ts";
import { Menu } from "../../sdk/gui/toolkit.ts";
import { editorLaysOutWholeLines } from "../../sdk/gui/environment.ts";
import { desktopEnvironment } from "../../sdk/system/environment.ts";
import { itemAt } from "../../sdk/std/array.ts";
import {
  stat as vfsStat,
  readById,
  patchById,
  write as vfsWrite,
  mkdir as vfsMkdir,
  readBlob as vfsReadBlob,
  isWritablePath,
  folder,
} from "../../sdk/system/files.ts";
import { followById } from "../../sdk/system/files/follow.ts";
import { alertDialog } from "../../sdk/system/dialog.ts";
import { YoreError } from "../../sdk/std/errors.ts";
import { showWindowGroup, hideWindowGroup, destroyWindowGroup } from "../../sdk/system/windows.ts";
import { on as busOn } from "../../sdk/system/bus.ts";
import { getAllInstanceWindows, getInstanceWindow } from "../../sdk/system/windows/mount.ts";
import {
  frontmostAppWindow,
  mountToolkitInstanceWindow,
  mountToolkitWindow,
  onAppWindowClose,
} from "../../sdk/system/windows/toolkit-app.ts";
import {
  markDocumentEdited,
  noteDocumentParticipants,
  type DocWin,
  type DocumentCfg,
} from "../../sdk/system/documents.ts";
import { saveForQuit } from "../../sdk/system/documents/model.ts";
import { clearDocumentContext, setDocumentContext } from "../../sdk/system/awareness.ts";
import { TOPIC_WINDOWS_CHANGED } from "../../sdk/system/windows/state.ts";
import * as share from "./share.ts";
import { textRetirement } from "./share-retirement.ts";
import {
  createVoice,
  DEFAULT_VOICE,
  preferredRate,
  preferredVoice,
  setPreferredVoice,
  splitIntoChunks,
  voiceGroups,
  type Voice,
} from "../../sdk/system/speech.ts";
import { makeShareInfo } from "../../sdk/net/yorelink/share.ts";
import {
  notableParticipants,
  peerReadOnlyBanner,
  type LinkParticipant,
} from "../../sdk/net/yorelink/collab.ts";
import { buildJoinUrl } from "../../sdk/net/yorelink/invite.ts";
import { onPageHide } from "../../sdk/system/lifecycle.ts";
import {
  createWindowInstanceKey,
  getWindowInstance,
  setWindowInstance,
} from "../../sdk/system/windows/state.ts";
import {
  isWindowDocumentEdited,
  setWindowHistory,
  setWindowRevert,
} from "../../sdk/system/windows/state.ts";
import { editorHistory } from "../../sdk/lib/history.ts";
import {
  linesFit,
  LONG_LINE_UNITS,
  LONG_LINES_LIMIT_UNITS,
  mostLaidOut,
} from "../../sdk/std/long-lines.ts";
import { signal } from "../../sdk/std/signal.ts";
import { storage } from "../../sdk/system/prefs/app-state.ts";
import { buildTextView, type TextViewHandle, type TextViewOpts } from "./view.ts";
import {
  SAVE_DEBOUNCE_MS,
  PREVIEW_DEBOUNCE_MS,
  pathLabel,
  previewKindForPath,
  languageForPath,
  previewDocument,
  markdownPreviewNotice,
  LIVE_MARKDOWN_PREVIEW_LIMIT_UNITS,
  statusCounts,
  FILE_LIMIT_BYTES,
  WORD_WRAP_KEY,
  isReadingAloud,
} from "./text-model.ts";

// Opaque yore-window handle this DOM-free file touches (checked under
// tsconfig.nodom.json — no real DOM type is available here). Mirrors
// gui-app.ts's CbWindow plus the document-window fields app-mount.js
// stamps the shared document-window fields on it.
type WinHandle = DocWin;

interface TextEntryBase {
  win: WinHandle;
  view: TextViewHandle;
  // Alias for share.ts, which reads the document and attaches the platform's
  // branded collaboration registration to this retained editor.
  editor: TextViewHandle["editor"];
  path: string | null;
  previewOn: boolean;
  previewNotice: string | null;
  previewFrozen: boolean;
  lastPreview: string | null;
  saveTimer: ReturnType<typeof setTimeout> | null;
  previewTimer: ReturnType<typeof setTimeout> | null;
  unfollow: (() => void) | null;
  shareInfo: ReturnType<typeof makeShareInfo> | null;
  /** CodeMirror's own undo stack, named, for the document menu + History. */
  history?: ReturnType<typeof editorHistory>;
}

interface DocumentTextEntry extends TextEntryBase {
  readonly isPeer?: false;
  readonly saves: DocumentSaves;
  id: string;
  path: string;
  /** The file's bytes are not UTF-8: they are shown as well as they can be,
   *  and never written back. */
  undecoded: boolean;
}
interface PeerTextEntry extends TextEntryBase {
  readonly isPeer: true;
  id: null;
}
type TextEntry = DocumentTextEntry | PeerTextEntry;

const textWindowInstanceKey = createWindowInstanceKey<TextEntry>("text");

// mkdir each segment of the parent chain so a lazy-created scratch file can land
// in a nested folder that doesn't exist yet.
async function ensureParentFolders(path: string): Promise<void> {
  const parts = path.split("/").slice(1, -1);
  const home = folder("home");
  let cur = "";
  for (const seg of parts) {
    cur += "/" + seg;
    if (cur === home) continue;
    try {
      await vfsMkdir(cur);
    } catch (err) {
      const code = (err as { code?: string } | undefined)?.code;
      if (code !== "EEXIST" && code !== "EISDIR") throw err;
    }
  }
}

function liveTexts(): WinHandle[] {
  return getAllInstanceWindows("text");
}
function isWinVisible(win: WinHandle): boolean {
  return !win.isMinimized() && !win.isClosed();
}

export function create() {
  const previewTrace = (event: string, details: Record<string, unknown>) => {
    if (storage.getBool("yore.text.previewDebug", false))
      console.debug("[text-preview]", event, details);
  };
  const lifecycleTrace = (event: string, details: Record<string, unknown> = {}) => {
    if (storage.getBool("yore.text.lifecycleDebug", false))
      console.debug("[text/lifecycle]", event, details);
  };
  // Word Wrap: one setting for every Text window, persisted.
  // Every window's editor follows the signal.
  const wordWrap = signal(storage.getBool(WORD_WRAP_KEY, false));
  function setWordWrap(on: boolean): void {
    storage.setBool(WORD_WRAP_KEY, on);
    wordWrap.set(on);
  }

  const textDocumentCfg: DocumentCfg = {
    app: "text",
    type: "txt",
    appLabel: "Text",
    fileIcon: "px-file-text",
    folderIcon: "px-file-text",
    draftBody: { type: "txt", creator: "text", body: "" },
    open: (p: string) => show(p),
    save: (win) => flushSave(entryOf(win)),
    stopSharing: async (win) => {
      const entry = entryOf(win);
      if (!entry) return false;
      const shared = share.isSharing(entry);
      // Also a session that is still starting.
      await share.stopSharing(entry);
      return shared;
    },
    isSharing: (win) => {
      const entry = entryOf(win);
      return entry !== undefined && isSharing(entry);
    },
    beforeClose: async (win) => {
      const entry = entryOf(win);
      lifecycleTrace("before-close", { id: entry?.id, path: entry?.path });
      if (
        entry === speakingSignal.get() ||
        liveTexts().every((other) => other === win || other.isClosed())
      )
        await retireVoice();
      lifecycleTrace("before-close-complete", { id: entry?.id });
    },
    exporter: {
      formats: ["txt", "md", "pdf"],
      // The text as it is in the editor: a whole copy.
      recovery: { format: "txt", full: true },
      async build(win: WinHandle, format: string) {
        const text = getWindowInstance(win, textWindowInstanceKey)?.view.editor.getValue() ?? "";
        if (format === "txt" || format === "md") return text; // already plain text / markdown
        const { pdfFromText } = await import("../../sdk/lib/pdf.ts");
        return pdfFromText(text);
      },
    },
  };

  // ── Speak (sdk/system/speech/internal system service) ─────────────────────────────────────
  let voice: Voice | null = null;
  let voiceRetirement: Promise<void> | null = null;
  // The entry being read aloud: a signal, so each window's Speak command follows it.
  const speakingSignal = signal<TextEntry | null>(null);
  let speakToken = 0;

  // The Voice ▸ submenu: its rows are made each time it opens, so the radio
  // marks and the default star follow the system's preferred voice.
  function voiceMenu(): Menu {
    const menu = new Menu();
    return menu.onOpen(() =>
      menu.replaceItems(
        voiceGroups().flatMap(({ group, voices }) => [
          new Menu(group).header(),
          ...voices.map((e) =>
            new Menu(e.short)
              .indicator("radio")
              .trailingIcon(e.id === DEFAULT_VOICE ? "star-solid" : null)
              .checked(e.id === preferredVoice())
              .onClick(() => {
                setPreferredVoice(e.id);
              }),
          ),
        ]),
      ),
    );
  }

  async function speakDocument(entry: TextEntry): Promise<void> {
    await voiceRetirement;
    if (entry.win.isClosed()) return;
    stopSpeaking();
    const chunks = splitIntoChunks(entry.view.editor.getValue());
    if (!chunks.length) return;
    if (!voice) voice = createVoice();
    voice.voice = preferredVoice();
    voice.rate = preferredRate();
    voice.unlock();
    const token = ++speakToken;
    speakingSignal.set(entry);
    try {
      for (const chunk of chunks) {
        if (token !== speakToken) return;
        await voice.speak(chunk);
      }
    } finally {
      if (token === speakToken) speakingSignal.set(null);
    }
  }

  function stopSpeaking(): void {
    speakToken++;
    speakingSignal.set(null);
    voice?.stop();
  }

  function retireVoice(): Promise<void> {
    const owned = voice;
    if (!owned) return voiceRetirement ?? Promise.resolve();
    const previous = voiceRetirement;
    voice = null;
    speakToken++;
    speakingSignal.set(null);
    voiceRetirement = textRetirement([
      () => {
        owned.stop();
      },
      async () => {
        await previous;
      },
      () => {
        owned.dispose();
      },
    ])();
    return voiceRetirement;
  }

  let beforeCloseUnsub: (() => void) | null = null;
  let windowsUnsub: (() => void) | null = null;
  let unbindPageHide: (() => void) | null = null;
  function entryOf(win: WinHandle | null | undefined): TextEntry | undefined {
    return win ? getWindowInstance(win, textWindowInstanceKey) : undefined;
  }

  function bindLifecycleListeners(): void {
    if (beforeCloseUnsub) return;
    beforeCloseUnsub = onAppWindowClose("text", (win) => {
      const entry = entryOf(win);
      if (!entry || win.app() !== "text") return;
      lifecycleTrace("window-closed", { id: entry.id, path: entry.path });
      if (entry === speakingSignal.get()) stopSpeaking();
      entry.unfollow?.();
      clearTimers(entry);
      // Sharing retires in the awaited document/peer close policy before this
      // synchronous notification clears local bookkeeping.
      // The mounted semantic Window owns the retained view and disposes it when
      // its native frame disconnects. Disposing the view here would unmount the
      // Window before closeWindow's document action can commit its closing
      // frame state (and would also skip the renderer-owned close animation).
      // If this was the published doc, drop it (focus sync will republish another).
      clearDocumentContext("text");
    });
    windowsUnsub = busOn(TOPIC_WINDOWS_CHANGED, () => {
      syncAwarenessFocus();
    });
    unbindPageHide = onPageHide(() => {
      for (const win of liveTexts())
        void Promise.resolve(flushSave(entryOf(win))).catch(reportSaveFailure);
    });
  }

  function clearTimers(entry: TextEntry): void {
    if (entry.saveTimer) {
      clearTimeout(entry.saveTimer);
      entry.saveTimer = null;
    }
    if (entry.previewTimer) {
      clearTimeout(entry.previewTimer);
      entry.previewTimer = null;
    }
  }

  /** Opens a draft with the app; false for one Text cannot hold, which is said
   *  and keeps none of the others from opening. */
  async function openDraft(path: string): Promise<boolean> {
    try {
      await show(path);
      return true;
    } catch (error) {
      if (!(error instanceof YoreError) || error.code !== "EFBIG") throw error;
      const name = path.slice(path.lastIndexOf("/") + 1);
      void alertDialog(
        `Text can’t open “${name}”. Try another app.\n\nIt is in ${path.slice(0, path.lastIndexOf("/"))}.`,
        { title: "Draft Not Opened" },
      ).catch(reportDialogFailure);
      return false;
    }
  }

  function reportDialogFailure(error: unknown): void {
    console.error("[text] message failed:", error);
  }

  // ── Mount / show ───────────────────────────────────────────────────────
  async function show(path?: string): Promise<void> {
    bindLifecycleListeners();
    let target = path;
    if (!target) {
      // Cold launch: restore every persisted draft as its own window.
      const { restoreDrafts, createDraft } = await import("../../sdk/system/documents.ts");
      if (getAllInstanceWindows("text").length === 0) {
        const opened = await restoreDrafts({ ...textDocumentCfg, open: openDraft });
        if (opened > 0) return;
      }
      target = await createDraft(textDocumentCfg);
    }
    let entryStat = await vfsStat(target);
    if (!entryStat) {
      if (!isWritablePath(target)) {
        throw new YoreError(`File not found: ${target}`, "ENOENT");
      }
      await ensureParentFolders(target);
      entryStat = await vfsWrite(target, { type: "txt", creator: "text", body: "" });
    }
    const id = entryStat.id;
    const startPath = entryStat.path;
    if (id == null || startPath == null)
      throw new Error("Text document has no VFS identity or path");
    const existing = getInstanceWindow("text", id);
    if (existing && getWindowInstance(existing, textWindowInstanceKey)) {
      showWindowGroup(existing);
      setTimeout(() => entryOf(existing)?.view.editor.focus(), 80);
      return;
    }
    // Acquire bytes before publishing a window: a failed read must never leave
    // an empty buffer that close/autosave could write over the original file.
    const { file, body: initial, undecoded } = await readFileBody(id, startPath);
    const initialPreviewNotice =
      previewKindForPath(startPath) === "md" ? markdownPreviewNotice(initial) : null;
    // Preview files default to a wider window so the split has room (first mount
    // only; the window is cached by inode after).
    const wide = previewKindForPath(startPath) != null;
    // The view callbacks resolve the entry off this holder, set below once the
    // entry exists — this avoids referencing the (still-initializing) `win`
    // binding inside build(), which would tangle its type inference.
    let entryRef: TextEntry | undefined;
    const { win, value: view } = await mountToolkitInstanceWindow(
      {
        app: "text",
        instanceKey: id,
        title: "text:" + id,
        label: pathLabel(startPath),
        document: textDocumentCfg,
        minimized: true,
        width: wide ? 760 : 480,
        height: wide ? 460 : 360,
        isolated: true,
      },
      (window) =>
        // The editor starts with the file's text: setting it after mount
        // would make the load an undoable step (Undo emptied the document).
        buildTextView(
          window,
          viewOpts(() => entryRef, initial),
        ).handle,
    );
    const mountedWin = win;

    // First mount only (cache hits skip straight through — the registry is set).
    if (!getWindowInstance(mountedWin, textWindowInstanceKey)) {
      if (view.editor.getValue() !== initial) view.editor.setValue(initial);
      const entry: DocumentTextEntry = {
        win: mountedWin,
        view,
        editor: view.editor,
        id,
        saves: documentSaves(
          mountedWin,
          async (body, to) => {
            lifecycleTrace("save-start", { id, path: entry.path });
            const saved = await patchById(id, { body }, to);
            lifecycleTrace("save-complete", { id });
            return saved;
          },
          { file: id },
        ),
        path: startPath,
        undecoded,
        previewOn: initialPreviewNotice == null,
        previewNotice: initialPreviewNotice,
        previewFrozen: false,
        lastPreview: null,
        saveTimer: null,
        previewTimer: null,
        unfollow: null,
        shareInfo: null,
      };
      previewTrace("open", {
        path: startPath,
        length: initial.length,
        reason: entry.previewNotice,
      });
      entry.saves.loaded(file, view.editor.getValue());
      setWindowInstance(mountedWin, textWindowInstanceKey, entry);
      entryRef = entry;
      wireOwnerWindow(entry);
    }

    showWindowGroup(mountedWin);
    setTimeout(() => entryOf(mountedWin)?.view.editor.focus(), 80);
  }

  // The view callbacks resolve the entry lazily off the (later-assigned) win, so
  // they no-op cleanly until the entry exists and fire against the live one.
  function viewOpts(getEntry: () => TextEntry | undefined, initialDoc = ""): TextViewOpts {
    return {
      initialDoc,
      language: null,
      readOnly: false,
      wordWrap,
      voiceMenu: voiceMenu(),
      speaking: () => isReadingAloud(speakingSignal, getEntry),
      onWordWrapToggle: () => {
        setWordWrap(!wordWrap.get());
      },
      onSpeakToggle: () => {
        const e = getEntry();
        if (!e) return;
        if (speakingSignal.get() === e) stopSpeaking();
        else
          speakDocument(e).catch((error: unknown) => {
            console.error("[text] speaking failed:", error);
            void alertDialog(error instanceof Error ? error.message : String(error), {
              title: "Speak",
              parent: e.win,
            }).catch(reportDialogFailure);
          });
      },
      onShare: () => {
        const e = getEntry();
        if (e) return onShareClick(e);
        return;
      },
      onChange: (document) => {
        const e = getEntry();
        if (!e) return;
        e.history?.changed();
        scheduleSave(e);
        updateStatus(e, document);
        if (
          e.previewOn &&
          previewKindForPath(e.path) === "md" &&
          document.length > LIVE_MARKDOWN_PREVIEW_LIMIT_UNITS
        ) {
          e.previewFrozen = true;
          if (e.previewTimer) clearTimeout(e.previewTimer);
          e.previewTimer = null;
          e.view.setPreviewNotice("The preview is out of date. Hide and show it to refresh.");
        } else schedulePreview(e);
        publishAwareness(e);
      },
      onUserEdit: () => {
        const e = getEntry();
        if (e) markDocumentEdited(e.win);
      },
      onSelectionChange: () => {
        const e = getEntry();
        if (!e) return;
        updateStatus(e);
        publishAwareness(e);
      },
      onPreviewToggle: () => {
        const e = getEntry();
        if (!e) return;
        e.previewOn = !e.previewOn;
        e.previewNotice = null;
        e.previewFrozen = false;
        if (e.previewOn) e.view.editor.language(languageForPath(e.path));
        previewTrace("toggle", { path: e.path, enabled: e.previewOn });
        syncPreview(e);
      },
      onShareStatusClick: () => getEntry()?.shareInfo?.toggle(),
    };
  }

  function wireOwnerWindow(entry: DocumentTextEntry): void {
    // Seed the editor's language/read-only for the loaded file.
    entry.view.editor.language(entry.previewNotice ? null : languageForPath(entry.path));

    // Document menu Undo/Redo and the History panel route through the window
    // history policy, over CodeMirror's own (named) undo stack. Disabled during
    // a share session — Y.UndoManager owns undo then (reachable via Mod-Z), and
    // a whole-doc CM undo would clobber remote peers.
    entry.history = editorHistory(entry.view.editor, () => !isSharing(entry));
    setWindowHistory(entry.win, entry.history);

    // Document menu "Revert to ▸" (VFS version history). Disabled while collab
    // is live. setValue suppresses onChange, so applying the restored body
    // doesn't schedule a save of its own (the record already holds it).
    setWindowRevert(entry.win, {
      enabled: () => !isSharing(entry) && isWritablePath(entry.path),
      flush: () => flushSave(entry),
      apply: async ({ ifUnedited, replacing } = {}) => {
        const shown = entry.view.editor.getValue();
        const { file, body, undecoded } = await readFileBody(entry.id, entry.path);
        // (What was typed is saved in a moment, and that asks whose text stays.)
        if (ifUnedited && (entry.saveTimer || entry.view.editor.getValue() !== shown)) return;
        if (body !== shown && replacing?.() === false) return;
        entry.undecoded = undecoded;
        applyWritability(entry);
        entry.view.editor.setValue(body);
        entry.saves.loaded(file, entry.view.editor.getValue());
        entry.previewFrozen = false;
        applyPreviewPolicy(entry, body);
        // setValue suppresses onChange — tell the History panel directly.
        entry.history?.changed();
        updateStatus(entry);
        syncPreview(entry);
      },
    });

    applyWritability(entry);
    updateStatus(entry);
    syncPreview(entry);

    entry.unfollow = followById(browserVfs, entry.id, {
      onPath: (newPath) => {
        if (newPath == null) return; // move events always carry `to`
        entry.path = newPath;
        entry.win.title(pathLabel(newPath));
        applyWritability(entry);
        // A rename can change the extension (notes.txt → notes.md), so
        // re-evaluate syntax highlighting AND preview eligibility.
        entry.previewFrozen = false;
        applyPreviewPolicy(entry);
        entry.view.editor.language(entry.previewNotice ? null : languageForPath(newPath));
        syncPreview(entry);
      },
      onGone: () => {
        hideWindowGroup(entry.win);
        entry.unfollow?.();
      },
    });
  }

  // ── Preview ────────────────────────────────────────────────────────────
  function applyPreviewPolicy(entry: TextEntry, document?: string): void {
    const notice =
      previewKindForPath(entry.path) === "md"
        ? markdownPreviewNotice(document ?? entry.view.editor.getValue())
        : null;
    if (entry.previewNotice === notice && entry.previewOn === (notice == null)) return;
    entry.previewNotice = notice;
    entry.previewOn = notice == null;
    entry.view.editor.language(notice ? null : languageForPath(entry.path));
    previewTrace("policy", {
      path: entry.path,
      length: document?.length,
      reason: notice,
    });
    syncPreview(entry);
  }

  // Reconcile the preview window with the current file + toggle state. The pane
  // shows only for .md/.html when the toggle is on; the eye shows for any
  // previewable file.
  function syncPreview(entry: TextEntry): void {
    const kind = previewKindForPath(entry.path);
    const active = !!kind && entry.previewOn;
    entry.view.setPreviewToggleVisible(!!kind);
    entry.view.setPreviewToggleActive(entry.previewOn);
    entry.view.setPreviewNotice(
      entry.previewFrozen && active
        ? "The preview is out of date. Hide and show it to refresh."
        : kind === "md" && !active
          ? entry.previewNotice
          : null,
    );
    entry.view.setPreviewVisible(active);
    if (active && !entry.previewFrozen) renderPreview(entry);
    else entry.lastPreview = null;
  }

  function schedulePreview(entry: TextEntry): void {
    if (!previewKindForPath(entry.path) || !entry.previewOn || entry.previewFrozen) return;
    if (entry.previewTimer) clearTimeout(entry.previewTimer);
    entry.previewTimer = setTimeout(() => {
      entry.previewTimer = null;
      renderPreview(entry);
    }, PREVIEW_DEBOUNCE_MS);
  }

  function renderPreview(entry: TextEntry): void {
    const kind = previewKindForPath(entry.path);
    if (!kind || !entry.previewOn || entry.previewFrozen) return;
    const text = entry.view.editor.getValue();
    const key = `${kind}:${text}`;
    if (key === entry.lastPreview) return; // avoid rebuilding on a no-op
    entry.lastPreview = key;
    entry.view.setPreview(previewDocument(kind, text));
  }

  // ── Writability / banner / status ───────────────────────────────────────
  function applyWritability(entry: TextEntry): void {
    const undecoded = !entry.isPeer && entry.undecoded;
    const writable = entry.path !== null && isWritablePath(entry.path);
    entry.view.editor.readOnly(undecoded || !writable);
    entry.view.setBanner(
      undecoded ? "Read only: this is not UTF-8 text" : writable ? null : "Read only",
    );
  }

  function updateStatus(entry: TextEntry, document?: string): void {
    const sel = entry.view.editor.getSelection();
    entry.view.setStatus(statusCounts(document ?? entry.view.editor.getValue(), sel.line, sel.col));
  }

  // Push the focused Text buffer onto yore.awareness for Butler tips.
  let awarenessTimer: ReturnType<typeof setTimeout> | null = null;
  function publishAwareness(entry: TextEntry): void {
    if (awarenessTimer) clearTimeout(awarenessTimer);
    awarenessTimer = setTimeout(() => {
      awarenessTimer = null;
      const front = frontmostAppWindow("text");
      if (!front || front !== entry.win || !isWinVisible(entry.win)) return;
      setDocumentContext({
        appId: "text",
        path: entry.path,
        title: pathLabel(entry.path) || "Text",
        dirty: isWindowDocumentEdited(entry.win),
        text: entry.view.editor.getValue(),
        selection: null,
      });
    }, 250);
  }

  function syncAwarenessFocus(): void {
    const front = frontmostAppWindow("text");
    const entry = front && isWinVisible(front) ? entryOf(front) : undefined;
    if (entry) publishAwareness(entry);
    else clearDocumentContext("text");
  }

  // ── Save ─────────────────────────────────────────────────────────────────
  function scheduleSave(entry: TextEntry): void {
    if (entry.path === null || !isWritablePath(entry.path)) return;
    if (entry.saveTimer) clearTimeout(entry.saveTimer);
    entry.saveTimer = setTimeout(() => {
      void Promise.resolve(flushSave(entry)).catch(reportSaveFailure);
    }, SAVE_DEBOUNCE_MS);
  }

  function reportSaveFailure(error: unknown): void {
    console.error("[text] save failed:", error);
  }

  function flushSave(entry: TextEntry | undefined): Promise<void> | undefined {
    if (!entry) return;
    if (entry.saveTimer) {
      clearTimeout(entry.saveTimer);
      entry.saveTimer = null;
    }
    // The document close policy already flushed this owner and may have
    // deleted its draft. Retained closed windows must not write it again.
    if (entry.win.isClosed()) {
      lifecycleTrace("save-skipped-closed", { id: entry.id });
      return entry.isPeer ? undefined : entry.saves.settled();
    }
    if (entry.isPeer) return; // peer windows don't own the file
    if (entry.undecoded || !isWritablePath(entry.path)) return;
    lifecycleTrace("save-queued", { id: entry.id, path: entry.path, closed: entry.win.isClosed() });
    const body = share.currentText(entry) ?? entry.view.editor.getValue();
    return entry.saves.save(body);
  }

  // Read the file body off VFS so the editor's initial doc is the file's
  // content (native docs store `body` inline; files that arrived another way —
  // terminal redirect, drag-in — are generic records whose bytes live in a blob).
  // One that would use up the memory is refused here, before an editor holds it.
  async function readFileBody(
    id: string,
    path: string,
  ): Promise<{ file: FileBase; body: string; undecoded: boolean }> {
    const rec = await readById(id);
    if (typeof rec.body === "string")
      return { file: rec, body: withinLimits(rec.body), undecoded: false };
    const blob = path ? await vfsReadBlob(path) : null;
    if (!blob) throw new YoreError(`File content unavailable: ${path}`, "ENOENT");
    if (blob.size > FILE_LIMIT_BYTES) throw tooLarge();
    const bytes = await blob.arrayBuffer();
    let body: string;
    let undecoded = false;
    try {
      body = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      body = new TextDecoder().decode(bytes);
      undecoded = true;
    }
    return { file: rec, body: withinLimits(body), undecoded };
  }

  const tooLarge = () =>
    new YoreError("This file is too large for Text. Try another app.", "EFBIG");

  function withinLimits(body: string): string {
    if (body.length > FILE_LIMIT_BYTES) throw tooLarge();
    if (!linesFit(body) && editorLaysOutWholeLines(desktopEnvironment()))
      throw new YoreError("This file has lines too long for Text. Try another app.", "EFBIG");
    return body;
  }

  // ── Collab ─────────────────────────────────────────────────────────────
  function isSharing(entry: TextEntry): boolean {
    return share.isSharing(entry);
  }

  // Status payload forwarded from sdk/net/yorelink/doc.ts's onStatusChange via
  // text/share.ts's ShareHooks.onStatus (declared `unknown` there, since
  // share.ts is a generic transport surface) — the real shape is known at
  // this one point of use, so it's cast in at the call sites below rather
  // than threaded through as unknown.
  interface ShareStatusPayload {
    role: "host" | "peer";
    state: string;
    memberCount: number;
    hostName: string;
    hostDocName: string;
    hostProblem: string;
    participants?: readonly LinkParticipant[];
  }

  // Drive window from a session status update. Host stays editable; a peer is
  // editable only while connected, and the banner narrates connecting /
  // disconnected states.
  function onShareStatus(entry: TextEntry, s: ShareStatusPayload): void {
    const { role, state, memberCount, hostName, hostDocName } = s;
    entry.view.setSharing(share.isSharing(entry));
    entry.view.setShareStatus({ role, state, memberCount, hostName });
    entry.shareInfo?.update(s);
    // The file's history records who took part in this editing session.
    if (role === "host" && s.participants?.length) {
      noteDocumentParticipants(entry.win, notableParticipants(s.participants));
    }
    if (role !== "peer") return;
    if (hostDocName && entry.path !== hostDocName) {
      entry.win.title(hostDocName);
      entry.path = hostDocName;
      entry.view.editor.language(languageForPath(hostDocName));
      syncPreview(entry);
    }
    const editable = state === "connected";
    entry.view.editor.readOnly(!editable);
    entry.view.setBanner(peerReadOnlyBanner(state, s.hostProblem));
  }

  /** The rule for a text others change, where the editor has one. */
  function sharedTextRule() {
    if (!editorLaysOutWholeLines(desktopEnvironment())) return {};
    return {
      accepts: (text: { readonly length: number; toString(): string }) =>
        // Most are too short to be read again at each change.
        mostLaidOut(text.length) <= LONG_LINES_LIMIT_UNITS || linesFit(text.toString()),
    };
  }

  function sayShareRefused(parent: WinHandle): Promise<void> {
    return alertDialog("The shared text has lines too long for Text.", {
      title: "YoreLink Stopped",
      parent,
    }).catch(reportDialogFailure);
  }

  function onShareStopped(entry: TextEntry, refused: boolean): void {
    entry.shareInfo?.close();
    entry.shareInfo = null;
    entry.view.setSharing(false);
    entry.view.clearShareStatus();
    applyWritability(entry); // restore editable state + correct banner
    if (refused && !entry.win.isClosed()) void sayShareRefused(entry.win);
  }

  function stopSharingFromInfo(entry: TextEntry): void {
    // The sharing owner retains its retirement until completion; onQuit's
    // stopActiveSession joins it even after this synchronous UI notification.
    void share.stopSharing(entry).catch(async (error: unknown) => {
      try {
        const logger: { error(...args: unknown[]): unknown } = console;
        await Promise.resolve(logger.error("[text] sharing stop failed:", error));
      } catch {
        // Diagnostics cannot create a second detached rejection.
      }
    });
  }

  async function onShareClick(entry: TextEntry): Promise<void> {
    if (share.isSharing(entry)) {
      await share.stopSharing(entry);
      return;
    }
    const link = await share.startSharing(entry, {
      onStatus: (s: unknown) => {
        onShareStatus(entry, s as ShareStatusPayload);
      },
      onStop: (refused) => {
        onShareStopped(entry, refused);
      },
      ...sharedTextRule(),
    });
    entry.view.setSharing(share.isSharing(entry));
    if (link) {
      const info = makeShareInfo({
        app: "text",
        role: "host",
        link,
        parentWin: entry.win,
        onStop: () => {
          stopSharingFromInfo(entry);
        },
      });
      entry.shareInfo = info;
      await info.open();
    }
  }

  // Mount a transient session window for a joining peer. No instanceKey → fresh
  // window each call. No document config → no draft/rename/recents. The peer
  // window shows its connecting state in the window window (chip + banner).
  async function mountPeerWindow(descriptor: {
    roomId: string;
    secret: string;
    hostPubkey: string;
  }): Promise<void> {
    let entryRef: TextEntry | undefined;
    const { win, value: view } = await mountToolkitWindow(
      {
        app: "text",
        title: "text-peer:" + (descriptor.hostPubkey.slice(0, 8) || "session"),
        onClose: async (closing) => {
          if (entryRef) await share.stopSharing(entryRef);
          if (!closing.isClosed()) destroyWindowGroup(closing);
        },
        label: "Connecting…",
        minimized: true,
        width: 480,
        height: 360,
        isolated: true,
      },
      (window) =>
        buildTextView(window, {
          ...viewOpts(() => entryRef),
          readOnly: true,
          onShare: undefined,
        }).handle,
    );
    if (!view) return;
    const mountedWin = win;
    const entry: TextEntry = {
      win: mountedWin,
      view,
      editor: view.editor,
      id: null,
      path: null,
      isPeer: true,
      previewOn: true,
      previewNotice: null,
      previewFrozen: false,
      lastPreview: null,
      saveTimer: null,
      previewTimer: null,
      unfollow: null,
      shareInfo: null,
    };
    setWindowInstance(mountedWin, textWindowInstanceKey, entry);
    entryRef = entry;
    updateStatus(entry);
    showWindowGroup(mountedWin);
    wirePeerWindow(entry, descriptor).catch((e: unknown) =>
      console.error("[text] peer join failed:", e),
    );
  }

  async function wirePeerWindow(
    entry: TextEntry,
    descriptor: { roomId: string; secret: string; hostPubkey: string },
  ): Promise<void> {
    entry.shareInfo = makeShareInfo({
      app: "text",
      role: "peer",
      parentWin: entry.win,
      link: buildJoinUrl({
        scheme: "text",
        secret: descriptor.secret,
        hostPubkey: descriptor.hostPubkey,
      }),
      onStop: () => {
        stopSharingFromInfo(entry);
      },
    });
    await share.startPeerSession(entry, descriptor, {
      onStatus: (s: unknown) => {
        onShareStatus(entry, s as ShareStatusPayload);
      },
      onStop: (refused) => {
        entry.shareInfo?.close();
        entry.shareInfo = null;
        // The semantic window owns its content and retires it exactly once.
        const close = () => {
          if (!entry.win.isClosed()) destroyWindowGroup(entry.win);
        };
        if (!refused) {
          close();
          return;
        }
        // Said on the window: closing it may end the app, message and all.
        entry.view.editor.readOnly(true);
        void sayShareRefused(entry.win).then(close);
      },
      ...sharedTextRule(),
    });
  }

  async function openUrl(url: unknown): Promise<void> {
    let u: URL | null = url instanceof URL ? url : null;
    if (!u && typeof url === "string") {
      try {
        u = new URL(url);
      } catch {
        u = null;
      }
    }
    if (!u) return;
    const { acceptInvite } = await import("../../sdk/net/yorelink/accept.ts");
    const invite = await acceptInvite(u, "Text");
    if (!invite || invite === "declined") return;
    await mountPeerWindow(invite);
  }

  // ── Lifecycle ────────────────────────────────────────────────────────────
  function hide(): void {
    for (const win of liveTexts()) {
      if (isWinVisible(win)) {
        void Promise.resolve(flushSave(entryOf(win))).catch(reportSaveFailure);
        hideWindowGroup(win);
      }
    }
  }

  function isVisible(): boolean {
    return liveTexts().some(isWinVisible);
  }

  // Returns show()'s promise so the dev loop's hot rebuild (app-registry's
  // replaceAppModuleForDevelopment) can wait for the window to be fully
  // re-opened — file read, editor filled, records wired — before it acts.
  function openFile(entry: { path?: string } | null | undefined): Promise<void> {
    return entry?.path ? show(entry.path) : Promise.resolve();
  }

  const retire = textRetirement([
    () => {
      stopSpeaking();
    },
    () => retireVoice(),
    () => {
      if (awarenessTimer) clearTimeout(awarenessTimer);
      awarenessTimer = null;
    },
    () => {
      clearDocumentContext("text");
    },
    () => share.stopActiveSession(),
    () => {
      const unsubscribe = beforeCloseUnsub;
      beforeCloseUnsub = null;
      unsubscribe?.();
    },
    () => {
      const unsubscribe = windowsUnsub;
      windowsUnsub = null;
      unsubscribe?.();
    },
    () => {
      const unsubscribe = unbindPageHide;
      unbindPageHide = null;
      unsubscribe?.();
    },
  ]);

  async function onQuit(): Promise<void> {
    lifecycleTrace("quit", {
      windows: liveTexts().map((win) => ({ id: entryOf(win)?.id, closed: win.isClosed() })),
    });
    try {
      // A closed window's save may still be under way.
      const settled = Promise.all(
        liveTexts()
          .filter((win) => win.isClosed())
          .map(async (win) => flushSave(entryOf(win))),
      );
      await Promise.all([saveForQuit(liveTexts(), textDocumentCfg), settled]);
    } finally {
      await retire();
    }
    lifecycleTrace("quit-complete");
  }

  // ── Scripting verbs (manifest `verbs:`) — act on the frontmost window ─────
  // Focus order first (frontmostWindow INCLUDES minimized windows — the
  // dispatcher restores + raises the target after a successful verb, issue
  // #440), then the .active window, then the most recently opened. A
  // minimized-only Text is still running — APP_NOT_RUNNING only when there is
  // truly no live window.
  function frontEntry(): TextEntry {
    const wins = liveTexts().filter((w) => !w.isClosed());
    const front = frontmostAppWindow("text");
    const win =
      (front && wins.includes(front) ? front : null) ||
      wins.find((w) => w.isActive()) ||
      itemAt(wins, wins.length - 1);
    if (!win) {
      throw new YoreError("No Text window is open", "APP_NOT_RUNNING");
    }
    const entry = getWindowInstance(win, textWindowInstanceKey);
    if (!entry) throw new YoreError("Text window has no application state", "APP_NOT_RUNNING");
    return entry;
  }

  async function newDoc(args: { text?: string } = {}): Promise<string> {
    bindLifecycleListeners();
    const text = withinLimits(typeof args.text === "string" ? args.text : "");
    const { createDraft } = await import("../../sdk/system/documents.ts");
    const target = await createDraft(textDocumentCfg);
    await show(target);
    if (text) {
      const entry = liveTexts()
        .map((w) => getWindowInstance(w, textWindowInstanceKey))
        .find((e) => e && e.path === target);
      if (entry) {
        entry.view.editor.setValue(text); // suppresses onChange → save explicitly
        markDocumentEdited(entry.win);
        updateStatus(entry);
        renderPreview(entry);
        await flushSave(entry);
      }
    }
    return target;
  }

  // The frontmost window, verified writable — the target for every editing verb.
  function writableFront(): TextEntry | null {
    const entry = frontEntry();
    if (!entry.isPeer && !isWritablePath(entry.path)) {
      throw new YoreError("The frontmost Text window is read only", "EROFS");
    }
    return entry;
  }

  /** Refuses `text` where the document with it would not be within limits. */
  function withinLimitsOf(entry: TextEntry, text: string): string {
    // A short piece is no more than typing.
    if (mostLaidOut(text.length) >= LONG_LINE_UNITS)
      withinLimits(`${entry.view.editor.getValue()}\n${text}`);
    return text;
  }

  function insertText({ text }: { text: string }): void {
    const entry = writableFront();
    if (!entry) return;
    entry.view.editor.insertAtCursor(withinLimitsOf(entry, text));
    markDocumentEdited(entry.win);
  }

  function appendLine({ text }: { text: string }): void {
    const entry = writableFront();
    if (!entry) return;
    entry.view.editor.appendLine(withinLimitsOf(entry, text));
    markDocumentEdited(entry.win);
  }

  function setContent({ text }: { text: string }): void {
    const entry = writableFront();
    if (!entry) return;
    entry.view.editor.replaceAll(withinLimits(text));
    markDocumentEdited(entry.win);
  }

  function content(): string {
    return frontEntry().view.editor.getValue();
  }

  async function save(): Promise<void> {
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

import * as browserVfs from "../../sdk/system/files.ts";

// Promise rejection handlers forward the logger's opaque completion; keep
// runtime console member lookup, receiver and promise adoption unchanged.
declare const console: Omit<typeof globalThis.console, "error"> & {
  error(...args: unknown[]): unknown;
};
