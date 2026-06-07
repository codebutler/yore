// Text — the v2 plain-text + markdown/HTML editor: a single document Window
// over the pc-os/documents facade + the Window `document` titlebar seams.
// Implements the single-window document lifecycle:
//   • a draft is created (or restored) at launch; the titlebar shows the file
//     glyph + non-uppercased filename (the reactive `label` accessor)
//   • the first USER edit flips `edited` → the red close-button tint (`dirty`)
//   • the title click opens the document menu (New / Open… / Recents / Undo /
//     Redo / Save… / Duplicate), wired to the facade
//   • edits coalesce into one debounced VFS write (400ms); closing flushes
//   • an external Filer rename/move updates the title + path + language live
//     (followById on the file's inode); non-writable files open read-only with
//     an accent-tinted banner
//   • a .md / .html file gets a live split preview pane (pc-os/markdown → a
//     sandboxed Webview), a draggable Splitter (persisted ratio), and an
//     eye-toggle in the statusbar; the preview re-renders debounced (200ms)
//   • closing an edited draft prompts to delete it; an untouched draft closes
//     silently (confirmClose / cleanupOnClose)
//
// Matches v1 js/apps/text. The editor (CodeEditor widget) mounts once; a file
// load drives content through the controller's setValue (suppressed, so it
// never trips dirty), and onUserEdit/onChange carry only LOCAL edits.
// DEFERRED (backlog-gated): inline double-click rename (host Window wiring —
// Save… promotes meanwhile); Move…/Export menu items (need a pc-os move/
// exporter facade); wide-on-preview initial sizing; collab (share.js / Yjs — no
// network + #35 harness); followById onGone hide-on-delete (pc-os/lifecycle
// quits the whole app, not one window).
import { Window, Box, Text, CodeEditor, Statusbar, Webview, Splitter, Banner, Icon } from "pc-ui";
import { createSignal, createEffect, untrack } from "solid";
import type { CodeEditorController, CodeEditorLanguage, WebviewController, BoxHandle, StyleObject } from "pc-ui";
import { readBlob, write, stat, followById, isWritablePath } from "pc-os/vfs";
import { timeout } from "pc-os/time";
import { render as renderPreview } from "pc-os/markdown";
import { get as storageGet, set as storageSet } from "pc-os/storage";
import { openMenu } from "pc-os/menu";
import type { MenuEntry } from "pc-os/menu";
import * as docs from "pc-os/documents";
import type { DocumentConfig } from "pc-os/documents";
import { onOpen, launchArg, launchNew } from "pc-os/lifecycle";

const CFG: DocumentConfig = {
  type: "txt",
  appLabel: "Text",
  fileIcon: "file-text",
  folderIcon: "file-text",
  draftBody: { type: "txt", creator: "text", body: "" },
};

// Edits coalesce into one VFS write after this idle gap (v1 SAVE_DEBOUNCE_MS);
// the live preview re-renders on a shorter idle gap (v1 schedulePreview 200ms).
const SAVE_DEBOUNCE_MS = 400;
const PREVIEW_DEBOUNCE_MS = 200;
// Editor's fraction of the split row, persisted + shared across Text windows.
const SPLIT_KEY = "cb.text.previewSplit";

type PreviewKind = "markdown" | "html" | null;

// Which live preview a name warrants, by extension (v1 previewKindForPath):
// .md → rendered markdown, .html/.htm → verbatim HTML, else → no preview.
function previewKindForPath(p: string | null): PreviewKind {
  const lower = (p ?? "").toLowerCase();
  if (lower.endsWith(".md")) return "markdown";
  if (lower.endsWith(".html") || lower.endsWith(".htm")) return "html";
  return null;
}

// Resolve a possibly-null path to its filename, falling back to "Untitled" for
// the window label and recent-list rows when no file is open yet.
function fileLabel(p: string | null): string {
  return (p && docs.basename(p)) || "Untitled";
}
function wordCount(s: string): number {
  const t = s.trim();
  return t ? t.split(/\s+/).length : 0;
}
// v1 statusbar uses singular/plural ("1 word" / "2 words", "1 char" / "2 chars").
const plural = (n: number, unit: string): string => `${n} ${unit}${n === 1 ? "" : "s"}`;

// Editor syntax-highlighting language by file extension (mirrors the preview
// kind so the editor highlights what the preview renders).
function langForPath(p: string | null): CodeEditorLanguage {
  const lower = (p ?? "").toLowerCase();
  if (lower.endsWith(".md")) return "markdown";
  if (lower.endsWith(".html") || lower.endsWith(".htm")) return "html";
  return null;
}

const clampRatio = (r: number): number => Math.min(0.8, Math.max(0.2, r));
function loadRatio(): number {
  const v = Number(storageGet(SPLIT_KEY));
  return Number.isFinite(v) && v > 0 ? clampRatio(v) : 0.5;
}

// v1 .text-body — full-size flex column (editor row fills, statusbar pinned).
const BODY_STYLE: StyleObject = { width: "100%", height: "100%", boxSizing: "border-box", display: "flex", flexDirection: "column" };
// The editor/preview row (the splitter sits between the two panes).
const ROW_STYLE: StyleObject = { flex: "1 1 auto", minHeight: "0", display: "flex", flexDirection: "row", width: "100%" };
const EDITOR_PANE_STYLE: StyleObject = { flex: "1 1 auto", minWidth: "0", display: "flex", flexDirection: "column" };
const EDITOR_STYLE: StyleObject = { flex: "1 1 auto", minHeight: "0", height: "auto", width: "100%" };
// The preview pane starts hidden — the layout effect flips it to flex for .md/.html.
const PREVIEW_PANE_STYLE: StyleObject = { flex: "1 1 0%", minWidth: "0", display: "none", overflow: "hidden" };
const WEBVIEW_STYLE: StyleObject = { width: "100%", height: "100%", border: "0", background: "var(--bg-window)" };
const STAT_STYLE: StyleObject = { fontVariantNumeric: "tabular-nums" };
const SEP_STYLE: StyleObject = { opacity: 0.45, padding: "0 2px" };
const EYE_WRAP_STYLE: StyleObject = { marginLeft: "auto", display: "flex", alignItems: "center" };
// Eye-toggle starts hidden — the chrome effect shows it only for .md/.html.
const EYE_STYLE: StyleObject = { display: "none", alignItems: "center", justifyContent: "center", width: "22px", height: "20px", borderRadius: "2px", cursor: "var(--cursor-pointer)" };
const EYE_ICON_STYLE: StyleObject = { width: "16px", height: "16px" };

export function App() {
  // vendor/solid/solid.mjs is @ts-nocheck; createSignal has no visible generic,
  // so narrowing the initial value to the union type it will carry is required.
  // oxlint-disable-next-line typescript/consistent-type-assertions
  const [path, setPath] = createSignal(null as string | null);
  const [content, setContent] = createSignal("");
  const [edited, setEdited] = createSignal(false);
  const [lineCol, setLineCol] = createSignal({ line: 1, col: 1 });
  const [previewOn, setPreviewOn] = createSignal(true);
  const [readOnly, setReadOnly] = createSignal(false);

  // The CodeEditor mounts once; its controller arrives ASYNCHRONOUSLY (CM lazy-
  // loads). A file load before the controller is ready stashes its text/lang/
  // read-only in the pending* fields, applied when controllerRef fires.
  let ctl: CodeEditorController | null = null;
  let pendingDoc: string | null = null;
  let pendingLang: CodeEditorLanguage | undefined;
  let pendingReadOnly: boolean | undefined;
  const applyDoc = (text: string): void => { if (ctl) ctl.setValue(text); else pendingDoc = text; };
  const applyLang = (lang: CodeEditorLanguage): void => { if (ctl) ctl.setLanguage(lang); else pendingLang = lang; };
  const applyReadOnly = (p: string): void => {
    const ro = !isWritablePath(p);
    setReadOnly(ro);
    if (ctl) ctl.setReadOnly(ro);
    else pendingReadOnly = ro;
  };

  // Body-realized handles (captured once on mount) the reactive effects drive.
  let webviewCtl: WebviewController | null = null;
  let editorPaneHandle: BoxHandle | null = null;
  let previewPaneHandle: BoxHandle | null = null;
  let splitterHandle: BoxHandle | null = null;
  let eyeBtnHandle: BoxHandle | null = null;
  let bannerHandle: BoxHandle | null = null;
  let rowHandle: BoxHandle | null = null;
  let splitRatio = loadRatio();

  // Save debounce — coalesce keystrokes into one write after SAVE_DEBOUNCE_MS
  // idle. flushSave forces the pending write out immediately (on close).
  let saveCancel: (() => void) | null = null;
  const scheduleSave = (p: string, v: string): void => {
    saveCancel?.();
    saveCancel = timeout(SAVE_DEBOUNCE_MS, () => {
      saveCancel = null;
      void write(p, { type: "txt", creator: "text", body: v });
    });
  };
  const flushSave = (): void => {
    if (!saveCancel) return;
    saveCancel();
    saveCancel = null;
    const p = path();
    if (p && isWritablePath(p)) void write(p, { type: "txt", creator: "text", body: content() });
  };

  // Live preview — render the current content through pc-os/markdown into the
  // sandboxed Webview, debounced. Re-checks the controller after the async
  // render in case the pane unmounted meanwhile.
  const previewKind = (): PreviewKind => previewKindForPath(path());
  const previewShown = (): boolean => previewKind() !== null && previewOn();
  let previewCancel: (() => void) | null = null;
  async function doRenderPreview(): Promise<void> {
    const kind = previewKind();
    if (!kind || !webviewCtl || !previewOn()) return;
    const html = await renderPreview(content(), { html: kind === "html" });
    webviewCtl?.setSrcdoc(html);
  }
  const schedulePreview = (): void => {
    previewCancel?.();
    previewCancel = timeout(PREVIEW_DEBOUNCE_MS, () => { previewCancel = null; void doRenderPreview(); });
  };

  // Apply the split layout to the captured handles (called from the layout
  // effect AND each pane's controllerRef so the initial state lands even though
  // the effect first ran before mount).
  const applyLayout = (): void => {
    const shown = previewShown();
    // Concrete display value (not ""): the splitter's initial style:{display:none}
    // is an emotion CLASS, so an inline value must override it, not defer to it.
    splitterHandle?.setStyle("display", shown ? "block" : "none");
    previewPaneHandle?.setStyle("display", shown ? "flex" : "none");
    editorPaneHandle?.setStyle("flex", shown ? `${splitRatio} 1 0%` : "1 1 auto");
    if (shown) previewPaneHandle?.setStyle("flex", `${1 - splitRatio} 1 0%`);
  };
  const applyEyeState = (): void => {
    eyeBtnHandle?.setStyle("display", previewKind() !== null ? "flex" : "none");
    eyeBtnHandle?.setAttribute("aria-pressed", previewOn() ? "true" : "false");
    eyeBtnHandle?.setStyle("background", previewOn() ? "rgb(var(--c-accent) / 0.18)" : "transparent");
  };
  const applyBanner = (): void => { bannerHandle?.setStyle("display", readOnly() ? "block" : "none"); };

  async function load(p: string, seedEdited = false): Promise<void> {
    unfollow?.();
    unfollow = null;
    let body = "";
    try {
      body = await (await readBlob(p)).text();
    } catch (e) {
      console.warn("read failed", e);
    }
    setContent(body); // counts (setValue is suppressed → onChange won't fire)
    setPath(p);
    setEdited(seedEdited);
    applyDoc(body);
    applyLang(langForPath(p));
    applyReadOnly(p);
    setLineCol(ctl ? ctl.caret() : { line: 1, col: 1 });
    ctl?.focus();
    // Subscribe by inode so an external rename/move keeps the title in sync.
    try {
      const s = await stat(p);
      const id = s?.id;
      if (id != null) {
        unfollow = followById(id, {
          onPath: (np: string) => {
            setPath(np);
            applyLang(langForPath(np));
            applyReadOnly(np);
          },
        });
      }
    } catch {
      /* stat failed — no external-rename tracking for this file */
    }
  }
  let unfollow: (() => void) | null = null;

  // Reactive chrome: relayout + eye state when the preview kind / toggle change;
  // re-render the preview when the content / kind / toggle change.
  createEffect(() => { previewKind(); previewOn(); applyLayout(); applyEyeState(); });
  createEffect(() => { content(); previewKind(); previewOn(); if (previewShown()) schedulePreview(); });
  createEffect(() => { readOnly(); applyBanner(); });

  // Launch: each launch is its OWN window (NOT singleton — v1 parity: launching
  // Text while it's running opens a NEW document, never re-focuses). restoreDrafts
  // claims one unclaimed persisted draft (reload-surviving work, dirty state kept),
  // returning none once they are all open → then createDraft makes a fresh one. So
  // the first post-reload launch restores; subsequent launches open new documents.
  // Launched to open a specific file (Filer → pc-os/open → launchApp("text", path)):
  // skip the draft restore/create — onOpen loads that file post-mount.
  onOpen((p: string) => void load(p));
  void (async () => {
    if (launchArg()) return;
    const drafts = await docs.restoreDrafts(CFG);
    if (drafts.length) await load(drafts[0].path, drafts[0].edited);
    else await load(await docs.createDraft(CFG));
  })();

  // onChange fires only on LOCAL edits (CM suppresses programmatic setValue), so
  // it owns the live counts + the debounced persist; the preview-refresh effect
  // reacts to the content signal. Read-only / non-writable files never persist.
  const onChange = (v: string): void => {
    setContent(v);
    const p = path();
    if (p && isWritablePath(p)) scheduleSave(p, v);
  };

  // "New" opens a NEW window (v1 parity — same as re-launching), not a reload of
  // the current one.
  const doNew = async (): Promise<void> => launchNew(await docs.createDraft(CFG));
  const doOpen = async (): Promise<void> => {
    const p = await docs.open(CFG);
    if (p) await load(p);
  };
  const doSave = async (): Promise<void> => {
    const np = await docs.save(CFG, path());
    if (np) {
      setPath(np); // promoted out of /Drafts — no longer a draft, no delete prompt
      setEdited(false);
    }
  };
  // Duplicate inherits the source dirty flag (v1 document-window.js:271-295): a
  // duplicate of a dirty draft opens edited, so closing it prompts/trashes
  // instead of silently hard-deleting (an untouched draft is deleted on close).
  const doDuplicate = async (): Promise<void> => {
    const wasDirty = edited();
    const p = await docs.duplicate(CFG, path());
    if (p) await load(p, wasDirty);
  };

  const togglePreview = (): void => { setPreviewOn(!previewOn()); };

  // Splitter drag — resize the editor/preview ratio from the pointer position
  // relative to the row, clamped 0.2–0.8 and persisted on release (v1 wireSplitter).
  let dragging = false;
  const onSplitDown = (e: { pointerId: number }): void => {
    dragging = true;
    splitterHandle?.setPointerCapture(e.pointerId);
    splitterHandle?.setAttribute("data-dragging", "");
  };
  const onSplitMove = (e: { clientX: number }): void => {
    if (!dragging || !rowHandle) return;
    const r = rowHandle.getBoundingClientRect();
    if (!r.width) return;
    splitRatio = clampRatio((e.clientX - r.left) / r.width);
    applyLayout();
  };
  const onSplitUp = (e: { pointerId: number }): void => {
    if (!dragging) return;
    dragging = false;
    splitterHandle?.releasePointerCapture(e.pointerId);
    splitterHandle?.setAttribute("data-dragging", null);
    storageSet(SPLIT_KEY, String(splitRatio));
  };

  function openTitleMenu(e: MouseEvent): void {
    const p = path();
    const draft = docs.isDraftPath(CFG, p);
    const recents = docs.loadRecents(CFG).filter((r) => r !== p);
    const items: MenuEntry[] = [
      { label: "New", onSelect: () => void doNew() },
      { label: "Open…", onSelect: () => void doOpen() },
      {
        label: "Recents",
        disabled: recents.length === 0,
        onSelect: () => {}, // submenu parent — the flyout, not a click action
        items: recents.slice(0, 10).map((r) => ({ label: fileLabel(r), onSelect: () => void load(r) })),
      },
      { separator: true },
      { label: "Undo", disabled: !ctl?.canUndo(), onSelect: () => ctl?.undo() },
      { label: "Redo", disabled: !ctl?.canRedo(), onSelect: () => ctl?.redo() },
      { separator: true },
    ];
    if (draft) items.push({ label: "Save…", disabled: !p, onSelect: () => void doSave() });
    items.push({ label: "Duplicate", disabled: !p, onSelect: () => void doDuplicate() });
    openMenu({ x: e.clientX, y: e.clientY, items });
  }

  return (
    <Window
      title="Text"
      width={480}
      height={360}
      bodyPadding={0}
      document={{ fileIcon: CFG.fileIcon }}
      label={() => fileLabel(path())}
      dirty={() => edited()}
      onTitleClick={openTitleMenu}
      onBeforeClose={() => {
        flushSave();
        return docs.confirmClose(CFG, path(), edited());
      }}
      onClose={() => void docs.cleanupOnClose(CFG, path(), edited())}
    >
      <Box style={BODY_STYLE}>
        <Box controllerRef={(c: BoxHandle) => { bannerHandle = c; untrack(applyBanner); }} style={{ display: "none" }}>
          <Banner variant="readonly">Read only — this file lives on another machine.</Banner>
        </Box>
        <Box style={ROW_STYLE} controllerRef={(c: BoxHandle) => { rowHandle = c; }}>
          <Box style={EDITOR_PANE_STYLE} controllerRef={(c: BoxHandle) => { editorPaneHandle = c; untrack(applyLayout); }}>
            <CodeEditor
              doc=""
              style={EDITOR_STYLE}
              controllerRef={(c: CodeEditorController) => {
                ctl = c;
                if (pendingDoc !== null) { c.setValue(pendingDoc); pendingDoc = null; }
                if (pendingLang !== undefined) { c.setLanguage(pendingLang); pendingLang = undefined; }
                if (pendingReadOnly !== undefined) { c.setReadOnly(pendingReadOnly); pendingReadOnly = undefined; }
                c.focus();
              }}
              onChange={onChange}
              onUserEdit={() => { if (!edited()) setEdited(true); }}
              onSelectionChange={() => { if (ctl) setLineCol(ctl.caret()); }}
            />
          </Box>
          <Splitter
            orientation="vertical"
            style={{ display: "none" }}
            controllerRef={(c: BoxHandle) => { splitterHandle = c; }}
            onPointerDown={onSplitDown}
            onPointerMove={onSplitMove}
            onPointerUp={onSplitUp}
          />
          <Box style={PREVIEW_PANE_STYLE} controllerRef={(c: BoxHandle) => { previewPaneHandle = c; untrack(applyLayout); }}>
            <Webview srcdoc="" style={WEBVIEW_STYLE} controllerRef={(c: WebviewController) => { webviewCtl = c; untrack(schedulePreview); }} />
          </Box>
        </Box>
        <Statusbar selectable>
          <Text style={STAT_STYLE}>{() => `Line ${lineCol().line}, Col ${lineCol().col}`}</Text>
          <Text style={SEP_STYLE}>·</Text>
          <Text style={STAT_STYLE}>{() => plural(wordCount(content()), "word")}</Text>
          <Text style={SEP_STYLE}>·</Text>
          <Text style={STAT_STYLE}>{() => plural(content().length, "char")}</Text>
          <Box style={EYE_WRAP_STYLE}>
            <Box
              role="button"
              aria-label="Toggle preview"
              data-preview-toggle=""
              style={EYE_STYLE}
              controllerRef={(c: BoxHandle) => { eyeBtnHandle = c; untrack(applyEyeState); }}
              onClick={togglePreview}
            >
              <Icon name="eye" style={EYE_ICON_STYLE} />
            </Box>
          </Box>
        </Statusbar>
      </Box>
    </Window>
  );
}
