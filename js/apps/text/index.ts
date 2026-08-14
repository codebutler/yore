// Text — a minimal plaintext file editor. One window per open file, keyed by
// VFS inode id (survives renames via followById). The body is the toolkit's
// CodeEditor (CodeMirror, language:null = plain) split against a live
// markdown/html preview, with a yore-statusbar (line/col + word/char counts, a
// preview-toggle eye, and the collab share-status chip) — all in view.ts. This
// file is the DOM-free lifecycle (the no-DOM gate): every yore-window handle it
// touches is typed only as the local `WinHandle` structural interface (never
// a real DOM element type), the same posture as stickies' index.ts. Pure
// logic lives in text-model.ts; the
// one genuine `window` global (pagehide flush) lives in text-window.ts; collab
// transport stays in share.js.

import {
  stat as vfsStat,
  readById,
  writeById,
  write as vfsWrite,
  mkdir as vfsMkdir,
  readBlob as vfsReadBlob,
  isWritablePath,
} from "../../vfs/index.ts";
import { followById } from "../../follow-by-id.ts";
import { showWindowGroup, hideWindowGroup, TOPIC_BEFORE_CLOSE } from "../../window-actions.ts";
import { frontmostWindow } from "../../window-manager/index.ts";
import { on as busOn } from "../../bus.ts";
import { getAllInstanceWindows } from "../../app-mount.ts";
import { mountToolkitInstanceWindow, mountToolkitWindow } from "../../gui-app.ts";
import { markDocumentEdited } from "../../document-window.ts";
import { clearDocumentContext, setDocumentContext } from "../../awareness-state.ts";
import { TOPIC_WINDOWS_CHANGED } from "../../window-manager/index.ts";
import * as share from "./share.ts";
import {
  createVoice,
  preferredEngine,
  preferredRate,
  setPreferredEngine,
} from "../../tts/index.ts";
import { groupedEngines, DEFAULT_ENGINE } from "../../tts/voices/index.ts";
import { splitSpeechChunks } from "../../tts/chunk.ts";
import { makeShareInfo } from "../../yorelink/share-dialogs.ts";
import { buildJoinUrl } from "../../yorelink/invite.ts";
import { buildTextView, type TextViewHandle, type TextViewOpts } from "./view.ts";
import { bindPageHide } from "./text-window.ts";
import {
  SAVE_DEBOUNCE_MS,
  PREVIEW_DEBOUNCE_MS,
  pathLabel,
  previewKindForPath,
  languageForPath,
  previewHtml,
  statusCounts,
} from "./text-model.ts";

// Opaque yore-window handle this DOM-free file touches (checked under
// tsconfig.nodom.json — no real DOM type is available here). Mirrors
// gui-app.ts's CbWindow plus the document-window fields app-mount.js
// stamps on it (`_instance`, `_history`, `_revert` — see
// .claude/rules/document-windows.md).
interface WinHandle {
  classList: { contains(cls: string): boolean };
  dataset: { closed?: string };
  getAttribute(name: string): string | null;
  setTitle(title: string): void;
  _documentEdited?: boolean;
  _instance?: TextEntry;
  _history?: {
    canUndo(): boolean;
    canRedo(): boolean;
    undo(): void;
    redo(): void;
  };
  _revert?: {
    enabled(): boolean;
    flush(): void | Promise<void>;
    apply(): Promise<void>;
  };
}

interface TextEntry {
  win: WinHandle;
  view: TextViewHandle;
  // Alias for share.js, which reads .editor.getValue()/.setCollab() and
  // .win.getAttribute("label") off the entry.
  editor: TextViewHandle["editor"];
  id: string | null;
  path: string | null;
  isPeer?: boolean;
  previewOn: boolean;
  lastPreview: string | null;
  saveTimer: ReturnType<typeof setTimeout> | null;
  previewTimer: ReturnType<typeof setTimeout> | null;
  unfollow: (() => void) | null;
  shareInfo: ReturnType<typeof makeShareInfo> | null;
}

// mkdir each segment of the parent chain so a lazy-created scratch file can land
// in a nested folder that doesn't exist yet.
async function ensureParentFolders(path: string): Promise<void> {
  const parts = path.split("/").slice(1, -1);
  let cur = "";
  for (const seg of parts) {
    cur += "/" + seg;
    if (cur === "/Home") continue;
    try {
      await vfsMkdir(cur);
    } catch (err) {
      const code = (err as { code?: string } | undefined)?.code;
      if (code !== "EEXIST" && code !== "EISDIR") throw err;
    }
  }
}

function liveTexts(): WinHandle[] {
  return getAllInstanceWindows("text") as WinHandle[];
}
function isWinVisible(win: WinHandle): boolean {
  return !win.classList.contains("minimized") && !win.dataset.closed;
}

// js/tts/voices/index.ts's groupedEngines() is a loosely-typed .ts leaf (its
// Map-based grouping infers to `any[]`) — annotate its actual runtime shape
// here rather than letting `any` leak into this file's callbacks.
interface VoiceEngineOption {
  id: string;
  label: string;
  short: string;
}
interface VoiceEngineGroup {
  group: string;
  engines: VoiceEngineOption[];
}

export function create() {
  const textDocumentCfg = {
    type: "txt",
    appLabel: "Text",
    fileIcon: "px-file-text",
    folderIcon: "px-file-text",
    draftBody: { type: "txt", creator: "text", body: "" },
    open: (p: string) => show(p),
    exporter: {
      formats: ["pdf", "md"],
      async build(win: WinHandle, format: string) {
        const text = (win._instance as TextEntry | undefined)?.view.editor.getValue() ?? "";
        if (format === "md") return text; // already plain text / markdown
        const { pdfFromText } = await import("../../export-pdf.ts");
        return pdfFromText(text);
      },
    },
    extraMenuItems: (win: WinHandle) => {
      const entry = win._instance as TextEntry | undefined;
      return [
        { type: "separator" },
        {
          label: speakingEntry === entry ? "Stop Speaking" : "Speak",
          action: () => (speakingEntry === entry ? stopSpeaking() : entry && speakDocument(entry)),
        },
        {
          label: "Voice",
          items: groupedEngines().flatMap(({ group, engines }: VoiceEngineGroup) => [
            { header: group },
            ...engines.map((e: VoiceEngineOption) => ({
              label: e.short,
              indicator: "radio",
              trailingIcon: e.id === DEFAULT_ENGINE ? "px-star-solid" : undefined,
              current: e.id === preferredEngine(),
              action: () => setPreferredEngine(e.id),
            })),
          ]),
        },
        { type: "separator" },
        {
          label: entry && isSharing(entry) ? "Stop YoreLink" : "YoreLink…",
          action: () => entry && onShareClick(entry),
        },
      ];
    },
  };

  // ── Speak (js/tts system service) ─────────────────────────────────────
  let voice: ReturnType<typeof createVoice> | null = null;
  let speakingEntry: TextEntry | null = null;
  let speakToken = 0;

  async function speakDocument(entry: TextEntry): Promise<void> {
    stopSpeaking();
    const chunks = splitSpeechChunks(entry.view.editor.getValue());
    if (!chunks.length) return;
    if (!voice) voice = createVoice();
    voice.setEngine(preferredEngine());
    voice.setRate(preferredRate());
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

  function stopSpeaking(): void {
    speakToken++;
    speakingEntry = null;
    voice?.stop();
  }

  let beforeCloseUnsub: (() => void) | null = null;
  let windowsUnsub: (() => void) | null = null;
  let unbindPageHide: (() => void) | null = null;
  function entryOf(win: WinHandle | null | undefined): TextEntry | undefined {
    return win?._instance;
  }

  function bindLifecycleListeners(): void {
    if (beforeCloseUnsub) return;
    beforeCloseUnsub = busOn(TOPIC_BEFORE_CLOSE, (win: WinHandle) => {
      const entry = entryOf(win);
      if (!entry || win.getAttribute("app") !== "text") return;
      if (entry === speakingEntry) stopSpeaking();
      flushSave(entry);
      entry.unfollow?.();
      clearTimers(entry);
      // Stop any active share so peers are notified when the owner closes the
      // window. leaveSession clears the editor's collab before destroying the
      // Y.Doc, so the editor stays usable for the brief post-close moment.
      if (share.isSharing(entry)) share.stopSharing(entry);
      try {
        entry.view.dispose();
      } catch {
        /* ignore */
      }
      // If this was the published doc, drop it (focus sync will republish another).
      clearDocumentContext("text");
    });
    windowsUnsub = busOn(TOPIC_WINDOWS_CHANGED, () => syncAwarenessFocus());
    unbindPageHide = bindPageHide(() => {
      for (const win of liveTexts()) flushSave(entryOf(win));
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

  // ── Mount / show ───────────────────────────────────────────────────────
  async function show(path?: string): Promise<void> {
    bindLifecycleListeners();
    let target = path;
    if (!target) {
      // Cold launch: restore every persisted draft as its own window.
      const { restoreDrafts, createDraft } = await import("../../document-window.ts");
      if (getAllInstanceWindows("text").length === 0) {
        const opened = await restoreDrafts(textDocumentCfg as Parameters<typeof restoreDrafts>[0]);
        if (opened > 0) return;
      }
      target = await createDraft(textDocumentCfg as Parameters<typeof createDraft>[0]);
    }
    let entryStat = await vfsStat(target).catch(() => null);
    if (!entryStat) {
      if (!isWritablePath(target)) {
        console.warn("[text] cannot open missing read-only file:", target);
        return;
      }
      await ensureParentFolders(target).catch(() => null);
      entryStat = await vfsWrite(target, { type: "txt", creator: "text", body: "" });
    }
    const id = entryStat.id!;
    const startPath = entryStat.path!;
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
      (chrome) =>
        buildTextView(
          chrome,
          viewOpts(() => entryRef),
        ),
    );
    const mountedWin = win as unknown as WinHandle;

    // First mount only (cache hits skip straight through — _instance is set).
    if (!mountedWin._instance) {
      const initial = await readFileBody(id, startPath);
      view.editor.setValue(initial);
      const entry: TextEntry = {
        win: mountedWin,
        view,
        editor: view.editor,
        id,
        path: startPath,
        previewOn: true,
        lastPreview: null,
        saveTimer: null,
        previewTimer: null,
        unfollow: null,
        shareInfo: null,
      };
      mountedWin._instance = entry;
      entryRef = entry;
      wireOwnerWindow(entry);
    }

    showWindowGroup(mountedWin);
    setTimeout(() => entryOf(mountedWin)?.view.editor.focus(), 80);
  }

  // The view callbacks resolve the entry lazily off the (later-assigned) win, so
  // they no-op cleanly until the entry exists and fire against the live one.
  function viewOpts(getEntry: () => TextEntry | undefined): TextViewOpts {
    return {
      initialDoc: "",
      language: null as string | null,
      readOnly: false,
      onChange: () => {
        const e = getEntry();
        if (!e) return;
        scheduleSave(e);
        updateStatus(e);
        schedulePreview(e);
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
        syncPreview(e);
      },
      onShareStatusClick: () => {
        getEntry()?.shareInfo?.toggle();
      },
    };
  }

  function wireOwnerWindow(entry: TextEntry): void {
    // Seed the editor's language/read-only for the loaded file.
    entry.view.editor.language(languageForPath(entry.path));

    // Document menu Undo/Redo route through win._history. Disabled during a
    // share session — Y.UndoManager owns undo then (reachable via Mod-Z), and a
    // whole-doc CM undo would clobber remote peers.
    entry.win._history = {
      canUndo: () => !isSharing(entry) && entry.view.editor.canUndo(),
      canRedo: () => !isSharing(entry) && entry.view.editor.canRedo(),
      undo: () => {
        if (!isSharing(entry)) entry.view.editor.undo();
      },
      redo: () => {
        if (!isSharing(entry)) entry.view.editor.redo();
      },
    };

    // Document menu "Revert to ▸" (VFS version history). Disabled while collab
    // is live. setValue suppresses onChange, so applying the restored body
    // doesn't schedule a save of its own (the record already holds it).
    entry.win._revert = {
      enabled: () => !isSharing(entry) && isWritablePath(entry.path!),
      flush: () => flushSave(entry),
      apply: async () => {
        const body = await readFileBody(entry.id, entry.path);
        entry.view.editor.setValue(body);
        updateStatus(entry);
        renderPreview(entry);
      },
    };

    applyWritability(entry);
    updateStatus(entry);
    syncPreview(entry);

    entry.unfollow = followById(entry.id as string, {
      onPath: (newPath) => {
        if (newPath == null) return; // move events always carry `to`
        entry.path = newPath;
        entry.win.setTitle(pathLabel(newPath));
        applyWritability(entry);
        // A rename can change the extension (notes.txt → notes.md), so
        // re-evaluate syntax highlighting AND preview eligibility.
        entry.view.editor.language(languageForPath(newPath));
        syncPreview(entry);
      },
      onGone: () => {
        hideWindowGroup(entry.win);
        entry.unfollow?.();
      },
    });
  }

  // ── Preview ────────────────────────────────────────────────────────────
  // Reconcile the preview chrome with the current file + toggle state. The pane
  // shows only for .md/.html when the toggle is on; the eye shows for any
  // previewable file.
  function syncPreview(entry: TextEntry): void {
    const kind = previewKindForPath(entry.path);
    const active = !!kind && entry.previewOn;
    entry.view.setPreviewToggleVisible(!!kind);
    entry.view.setPreviewToggleActive(entry.previewOn);
    entry.view.setPreviewVisible(active);
    if (active) renderPreview(entry);
    else entry.lastPreview = null;
  }

  function schedulePreview(entry: TextEntry): void {
    if (!previewKindForPath(entry.path) || !entry.previewOn) return;
    if (entry.previewTimer) clearTimeout(entry.previewTimer);
    entry.previewTimer = setTimeout(() => {
      entry.previewTimer = null;
      renderPreview(entry);
    }, PREVIEW_DEBOUNCE_MS);
  }

  function renderPreview(entry: TextEntry): void {
    const kind = previewKindForPath(entry.path);
    if (!kind || !entry.previewOn) return;
    const html = previewHtml(kind, entry.view.editor.getValue());
    if (html === entry.lastPreview) return; // avoid reload flicker on no-op
    entry.lastPreview = html;
    entry.view.setPreviewHtml(html);
  }

  // ── Writability / banner / status ───────────────────────────────────────
  function applyWritability(entry: TextEntry): void {
    const writable = isWritablePath(entry.path!);
    entry.view.editor.readOnly(!writable);
    entry.view.setBanner(writable ? null : "Read only — this file lives on another machine.");
  }

  function updateStatus(entry: TextEntry): void {
    const sel = entry.view.editor.getSelection();
    entry.view.setStatus(statusCounts(entry.view.editor.getValue(), sel.line, sel.col));
  }

  // Push the focused Text buffer onto yore.awareness for Butler tips.
  let awarenessTimer: ReturnType<typeof setTimeout> | null = null;
  function publishAwareness(entry: TextEntry): void {
    if (awarenessTimer) clearTimeout(awarenessTimer);
    awarenessTimer = setTimeout(() => {
      awarenessTimer = null;
      const front = frontmostWindow("text") as WinHandle | null;
      if (!front || front !== entry.win || !isWinVisible(entry.win)) return;
      setDocumentContext({
        appId: "text",
        path: entry.path,
        title: pathLabel(entry.path) || "Text",
        dirty: !!entry.win._documentEdited,
        text: entry.view.editor.getValue(),
        selection: null,
      });
    }, 250);
  }

  function syncAwarenessFocus(): void {
    const front = frontmostWindow("text") as WinHandle | null;
    const entry = front && isWinVisible(front) ? entryOf(front) : undefined;
    if (entry) publishAwareness(entry);
    else clearDocumentContext("text");
  }

  // ── Save ─────────────────────────────────────────────────────────────────
  function scheduleSave(entry: TextEntry): void {
    if (!isWritablePath(entry.path!)) return;
    if (entry.saveTimer) clearTimeout(entry.saveTimer);
    entry.saveTimer = setTimeout(() => flushSave(entry), SAVE_DEBOUNCE_MS);
  }

  function flushSave(entry: TextEntry | undefined): Promise<void> | void {
    if (!entry) return;
    if (entry.saveTimer) {
      clearTimeout(entry.saveTimer);
      entry.saveTimer = null;
    }
    if (entry.isPeer) return; // peer windows don't own the file
    if (!isWritablePath(entry.path!)) return;
    const body = share.currentText(entry) ?? entry.view.editor.getValue();
    return writeById(entry.id!, { type: "txt", creator: "text", body }).catch((e: unknown) => {
      console.error("[text] save failed:", e);
    }) as Promise<void>;
  }

  // Read the file body off VFS so the editor's initial doc is the file's
  // content (native docs store `body` inline; files that arrived another way —
  // terminal redirect, drag-in — are generic records whose bytes live in a blob).
  async function readFileBody(id: string | null, path: string | null): Promise<string> {
    try {
      const rec = await readById(id!);
      if (rec && typeof rec.body === "string") return rec.body;
      const blob = path ? await vfsReadBlob(path) : null;
      return blob ? await blob.text() : "";
    } catch (e) {
      console.error("[text] load failed:", e);
      return "";
    }
  }

  // ── Collab ─────────────────────────────────────────────────────────────
  function isSharing(entry: TextEntry): boolean {
    return share.isSharing(entry);
  }

  // Status payload forwarded from js/yorelink/y-session.ts's onStatusChange via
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
  }

  // Drive chrome from a session status update. Host stays editable; a peer is
  // editable only while connected, and the banner narrates connecting /
  // disconnected states.
  function onShareStatus(entry: TextEntry, s: ShareStatusPayload): void {
    const { role, state, memberCount, hostName, hostDocName } = s;
    entry.view.setShareStatus({ role, state, memberCount, hostName });
    entry.shareInfo?.update(s);
    if (role !== "peer") return;
    if (hostDocName && entry.path !== hostDocName) {
      entry.win.setTitle(hostDocName);
      entry.path = hostDocName;
      entry.view.editor.language(languageForPath(hostDocName));
      syncPreview(entry);
    }
    const editable = state === "connected";
    entry.view.editor.readOnly(!editable);
    entry.view.setBanner(
      state === "connected"
        ? null
        : state === "connecting"
          ? "Connecting to host…"
          : "Host disconnected — this session is read only.",
    );
  }

  function onShareStopped(entry: TextEntry): void {
    entry.shareInfo?.close();
    entry.shareInfo = null;
    entry.view.clearShareStatus();
    applyWritability(entry); // restore editable state + correct banner
  }

  async function onShareClick(entry: TextEntry): Promise<void> {
    if (share.isSharing(entry)) {
      await share.stopSharing(entry);
      return;
    }
    const link = await share.startSharing(entry, {
      onStatus: (s: unknown) => onShareStatus(entry, s as ShareStatusPayload),
      onStop: () => onShareStopped(entry),
    });
    if (link) {
      const info = makeShareInfo({
        app: "text",
        role: "host",
        link,
        parentWin: entry.win,
        onStop: () => share.stopSharing(entry),
      });
      entry.shareInfo = info;
      info.open();
    }
  }

  // Mount a transient session window for a joining peer. No instanceKey → fresh
  // window each call. No document config → no draft/rename/recents. The peer
  // window shows its connecting state in the window chrome (chip + banner).
  async function mountPeerWindow(descriptor: {
    roomId: string;
    secret: string;
    hostPubkey: string;
  }): Promise<void> {
    let entryRef: TextEntry | undefined;
    const { win, value: view } = await mountToolkitWindow(
      {
        app: "text",
        title: "text-peer:" + (descriptor.hostPubkey?.slice(0, 8) || "session"),
        label: "Connecting…",
        minimized: true,
        width: 480,
        height: 360,
        isolated: true,
      },
      (chrome) =>
        buildTextView(chrome, {
          ...viewOpts(() => entryRef),
          readOnly: true,
        }),
    );
    if (!view) return;
    const mountedWin = win as unknown as WinHandle;
    const entry: TextEntry = {
      win: mountedWin,
      view,
      editor: view.editor,
      id: null,
      path: null,
      isPeer: true,
      previewOn: true,
      lastPreview: null,
      saveTimer: null,
      previewTimer: null,
      unfollow: null,
      shareInfo: null,
    };
    mountedWin._instance = entry;
    entryRef = entry;
    updateStatus(entry);
    showWindowGroup(mountedWin);
    wirePeerWindow(entry, descriptor).catch((e) => console.error("[text] peer join failed:", e));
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
      onStop: () => share.stopSharing(entry),
    });
    await share.startPeerSession(entry, descriptor, {
      onStatus: (s: unknown) => onShareStatus(entry, s as ShareStatusPayload),
      onStop: () => {
        entry.shareInfo?.close();
        entry.shareInfo = null;
        try {
          entry.view.dispose();
        } catch {
          /* ignore */
        }
        try {
          entry.win.dataset.closed = "1";
        } catch {
          /* ignore */
        }
        hideWindowGroup(entry.win);
      },
    });
  }

  async function openUrl(url: unknown): Promise<void> {
    const u = url instanceof URL ? url : null;
    if (!u) return;
    const { parseJoinParams, roomIdForSecret } = await import("../../yorelink/invite.ts");
    const params = parseJoinParams(u);
    if (!params) return;
    const roomId = await roomIdForSecret(params.secret);
    await mountPeerWindow({ roomId, secret: params.secret, hostPubkey: params.hostPubkey });
  }

  // ── Lifecycle ────────────────────────────────────────────────────────────
  function hide(): void {
    for (const win of liveTexts()) {
      if (isWinVisible(win)) {
        flushSave(entryOf(win));
        hideWindowGroup(win);
      }
    }
  }

  function isVisible(): boolean {
    return liveTexts().some(isWinVisible);
  }

  function openFile(entry: { path?: string } | null | undefined): void {
    if (entry?.path) show(entry.path);
  }

  function onQuit(): void {
    stopSpeaking();
    voice?.dispose();
    voice = null;
    if (awarenessTimer) {
      clearTimeout(awarenessTimer);
      awarenessTimer = null;
    }
    clearDocumentContext("text");
    try {
      share.stopActiveSession();
    } catch {
      /* ignore */
    }
    try {
      beforeCloseUnsub?.();
    } catch {
      /* ignore */
    }
    beforeCloseUnsub = null;
    windowsUnsub?.();
    windowsUnsub = null;
    unbindPageHide?.();
    unbindPageHide = null;
  }

  // ── Scripting verbs (manifest `verbs:`) — act on the frontmost window ─────
  // Focus order first (frontmostWindow INCLUDES minimized windows — the
  // dispatcher restores + raises the target after a successful verb, issue
  // #440), then the .active window, then the most recently opened. A
  // minimized-only Text is still running — APP_NOT_RUNNING only when there is
  // truly no live window.
  function frontEntry(): TextEntry {
    const wins = liveTexts().filter((w) => !w.dataset.closed);
    const front = frontmostWindow("text") as WinHandle | null;
    const win =
      (front && wins.includes(front) ? front : null) ||
      wins.find((w) => w.classList.contains("active")) ||
      wins[wins.length - 1];
    if (!win) {
      const err = new Error("no Text window is open") as Error & { code?: string };
      err.code = "APP_NOT_RUNNING";
      throw err;
    }
    return win._instance!;
  }

  async function newDoc(args: { text?: string } = {}): Promise<string> {
    bindLifecycleListeners();
    const { createDraft } = await import("../../document-window.ts");
    const target = await createDraft(textDocumentCfg as Parameters<typeof createDraft>[0]);
    await show(target);
    const text = typeof args.text === "string" ? args.text : "";
    if (text) {
      const entry = liveTexts()
        .map((w) => w._instance as TextEntry)
        .find((e) => e && e.path === target);
      if (entry) {
        entry.view.editor.setValue(text); // suppresses onChange → save explicitly
        markDocumentEdited(entry.win);
        updateStatus(entry);
        renderPreview(entry);
        flushSave(entry);
      }
    }
    return target;
  }

  // The frontmost window, verified writable — the target for every editing verb.
  function writableFront(): TextEntry | null {
    const entry = frontEntry();
    if (!entry.isPeer && !isWritablePath(entry.path!)) {
      const err = new Error("the frontmost Text window is read only") as Error & { code?: string };
      err.code = "EROFS";
      throw err;
    }
    return entry;
  }

  function insertText({ text }: { text: string }): void {
    const entry = writableFront();
    if (!entry) return;
    entry.view.editor.insertAtCursor(text);
    markDocumentEdited(entry.win);
  }

  function appendLine({ text }: { text: string }): void {
    const entry = writableFront();
    if (!entry) return;
    entry.view.editor.appendLine(text);
    markDocumentEdited(entry.win);
  }

  function setContent({ text }: { text: string }): void {
    const entry = writableFront();
    if (!entry) return;
    entry.view.editor.replaceAll(text);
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
