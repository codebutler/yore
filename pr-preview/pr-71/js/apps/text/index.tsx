// Text — the v2 plain-text editor: a single document Window over the
// pc-os/documents facade + the Window `document` titlebar seams. Implements
// the single-window document lifecycle:
//   • a draft is created (or restored) at launch; the titlebar shows the file
//     glyph + non-uppercased filename (the reactive `label` accessor)
//   • the first USER edit flips `edited` → the red close-button tint (`dirty`)
//   • the title click opens the document menu (New / Open… / Recents / Undo /
//     Redo / Save… / Duplicate), wired to the facade
//   • edits coalesce into one debounced VFS write (400ms); closing flushes
//   • an external Filer rename/move updates the title + path + language live
//     (followById on the file's inode); non-writable files open read-only
//   • closing an edited draft prompts to delete it; an untouched draft closes
//     silently (confirmClose / cleanupOnClose)
//
// Matches v1 js/apps/text: a CodeMirror editor (the CodeEditor widget — plain
// text, or markdown/html highlighting by extension) fills the window above a
// <cb-statusbar> with live Line/Col + word/char counts. The editor mounts once;
// a file load drives content through the controller's setValue (suppressed, so
// it never trips dirty), and onUserEdit/onChange carry only LOCAL edits.
// DEFERRED (backlog-gated): the markdown/html preview pane + splitter + eye-
// toggle (#27); inline double-click rename (host Window wiring — Save… promotes
// meanwhile); Move…/Export menu items (need a pc-os move/exporter facade);
// collab (share.js / Yjs — no network + #35 harness); followById onGone
// hide-on-delete (pc-os/lifecycle quits the whole app, not one window).
import { Window, Box, Text, CodeEditor, Statusbar } from "pc-ui";
import { createSignal } from "solid";
import type { CodeEditorController, CodeEditorLanguage, StyleObject } from "pc-ui";
import { readBlob, write, stat, followById, isWritablePath } from "pc-os/vfs";
import { timeout } from "pc-os/time";
import { openMenu } from "pc-os/menu";
import type { MenuEntry } from "pc-os/menu";
import * as docs from "pc-os/documents";
import type { DocumentConfig } from "pc-os/documents";

const CFG: DocumentConfig = {
  type: "txt",
  appLabel: "Text",
  fileIcon: "file-text",
  folderIcon: "file-text",
  draftBody: { type: "txt", creator: "text", body: "" },
};

// Edits coalesce into one VFS write after this idle gap (v1 SAVE_DEBOUNCE_MS).
const SAVE_DEBOUNCE_MS = 400;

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

// Editor syntax-highlighting language by file extension (v1 previewKindForPath /
// editorLanguageForPath): .md → markdown, .html → html, else plain text.
function langForPath(p: string | null): CodeEditorLanguage {
  const lower = (p ?? "").toLowerCase();
  if (lower.endsWith(".md")) return "markdown";
  if (lower.endsWith(".html")) return "html";
  return null;
}

// v1 .text-body — full-size flex column (editor fills, statusbar pinned bottom).
const BODY_STYLE: StyleObject = {
  width: "100%",
  height: "100%",
  boxSizing: "border-box",
  display: "flex",
  flexDirection: "column",
};
// The editor fills the body above the statusbar. The CodeEditor carries its own
// CM baseTheme (Geist Mono / token colors / no focus ring); here it just flexes
// to fill (override the widget's height:100% with flex-grow in this column).
const EDITOR_STYLE: StyleObject = { flex: "1 1 auto", minHeight: "0", height: "auto" };
const STAT_STYLE: StyleObject = { fontVariantNumeric: "tabular-nums" };
const SEP_STYLE: StyleObject = { opacity: 0.45, padding: "0 2px" };

export function App() {
  // vendor/solid/solid.mjs is @ts-nocheck; createSignal has no visible generic,
  // so narrowing the initial value to the union type it will carry is required.
  // oxlint-disable-next-line typescript/consistent-type-assertions
  const [path, setPath] = createSignal(null as string | null);
  const [content, setContent] = createSignal("");
  const [edited, setEdited] = createSignal(false);
  const [lineCol, setLineCol] = createSignal({ line: 1, col: 1 });

  // The CodeEditor mounts once; its controller arrives ASYNCHRONOUSLY (CM lazy-
  // loads). A file load before the controller is ready stashes its text/lang/
  // read-only in the pending* fields, applied when controllerRef fires.
  let ctl: CodeEditorController | null = null;
  let pendingDoc: string | null = null;
  let pendingLang: CodeEditorLanguage | undefined;
  let pendingReadOnly: boolean | undefined;
  const applyDoc = (text: string): void => {
    if (ctl) ctl.setValue(text);
    else pendingDoc = text;
  };
  const applyLang = (lang: CodeEditorLanguage): void => {
    if (ctl) ctl.setLanguage(lang);
    else pendingLang = lang;
  };
  const applyReadOnly = (p: string): void => {
    const ro = !isWritablePath(p);
    if (ctl) ctl.setReadOnly(ro);
    else pendingReadOnly = ro;
  };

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

  // followById on the open file's inode — an EXTERNAL Filer rename/move (the
  // inode survives; the path changes) refreshes the title (via the reactive
  // label over path()), the editor language, and writability. onGone (external
  // delete) is deferred: pc-os/lifecycle quits the whole app, and there is no
  // per-window close seam to hide just this window yet.
  let unfollow: (() => void) | null = null;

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

  // Launch: each launch is its OWN window (NOT singleton — v1 parity: launching
  // Text while it's running opens a NEW document, never re-focuses). restoreDrafts
  // claims one unclaimed persisted draft (reload-surviving work, dirty state kept),
  // returning none once they are all open → then createDraft makes a fresh one. So
  // the first post-reload launch restores; subsequent launches open new documents.
  void (async () => {
    const drafts = await docs.restoreDrafts(CFG);
    if (drafts.length) await load(drafts[0].path, drafts[0].edited);
    else await load(await docs.createDraft(CFG));
  })();

  // onChange fires only on LOCAL edits (CM suppresses programmatic setValue), so
  // it owns the live counts + the debounced persist. onUserEdit (the input/delete
  // subset) flips the dirty flag. Read-only / non-writable files never persist.
  const onChange = (v: string): void => {
    setContent(v);
    const p = path();
    if (p && isWritablePath(p)) scheduleSave(p, v);
  };

  const doNew = async (): Promise<void> => load(await docs.createDraft(CFG));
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
      width={560}
      height={440}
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
        <CodeEditor
          doc=""
          style={EDITOR_STYLE}
          controllerRef={(c: CodeEditorController) => {
            ctl = c;
            if (pendingDoc !== null) {
              c.setValue(pendingDoc);
              pendingDoc = null;
            }
            if (pendingLang !== undefined) {
              c.setLanguage(pendingLang);
              pendingLang = undefined;
            }
            if (pendingReadOnly !== undefined) {
              c.setReadOnly(pendingReadOnly);
              pendingReadOnly = undefined;
            }
            c.focus();
          }}
          onChange={onChange}
          onUserEdit={() => { if (!edited()) setEdited(true); }}
          onSelectionChange={() => { if (ctl) setLineCol(ctl.caret()); }}
        />
        <Statusbar selectable>
          <Text style={STAT_STYLE}>{() => `Line ${lineCol().line}, Col ${lineCol().col}`}</Text>
          <Text style={SEP_STYLE}>·</Text>
          <Text style={STAT_STYLE}>{() => plural(wordCount(content()), "word")}</Text>
          <Text style={SEP_STYLE}>·</Text>
          <Text style={STAT_STYLE}>{() => plural(content().length, "char")}</Text>
        </Statusbar>
      </Box>
    </Window>
  );
}
