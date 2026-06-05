// Text — the v2 plain-text editor: a single document Window over the
// pc-os/documents facade + the Window `document` titlebar seams. Implements
// the single-window document lifecycle:
//   • a draft is created (or restored) at launch; the titlebar shows the file
//     glyph + non-uppercased filename (the reactive `label` accessor)
//   • the first USER edit flips `edited` → the red close-button tint (`dirty`)
//   • the title click opens the document menu (New / Open… / Recents / Save… /
//     Duplicate), wired to the facade
//   • closing an edited draft prompts to delete it; an untouched draft closes
//     silently (confirmClose / cleanupOnClose)
//
// Matches v1 js/apps/text: a CodeMirror editor (the CodeEditor widget — plain
// text, no language) fills the window above a <cb-statusbar> with live counts.
// The editor mounts once; a file load drives content through the controller's
// setValue (suppressed, so it never trips dirty), and onUserEdit/onChange carry
// only LOCAL edits. DEFERRED (noted): the caret "Line N, Col N" status field
// (onSelectionChange + a caret read); inline double-click rename (host Window
// wiring — Save… promotes meanwhile); the markdown/html preview pane + splitter;
// collab (share.js / Yjs).
import { Window, Box, Text, CodeEditor, Statusbar } from "pc-ui";
import { createSignal } from "solid";
import type { CodeEditorController, CodeEditorLanguage, StyleObject } from "pc-ui";
import { readBlob, write } from "pc-os/vfs";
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
const SEP_STYLE: StyleObject = { opacity: 0.45, padding: "0 4px" };

export function App() {
  // vendor/solid/solid.mjs is @ts-nocheck; createSignal has no visible generic,
  // so narrowing the initial value to the union type it will carry is required.
  // oxlint-disable-next-line typescript/consistent-type-assertions
  const [path, setPath] = createSignal(null as string | null);
  const [content, setContent] = createSignal("");
  const [edited, setEdited] = createSignal(false);
  const [lineCol, setLineCol] = createSignal({ line: 1, col: 1 });

  // The CodeEditor mounts once; its controller arrives ASYNCHRONOUSLY (CM lazy-
  // loads). A file load before the controller is ready stashes its text in
  // pendingDoc, applied when controllerRef fires.
  let ctl: CodeEditorController | null = null;
  let pendingDoc: string | null = null;
  let pendingLang: CodeEditorLanguage | undefined;
  const applyDoc = (text: string): void => {
    if (ctl) ctl.setValue(text);
    else pendingDoc = text;
  };
  const applyLang = (lang: CodeEditorLanguage): void => {
    if (ctl) ctl.setLanguage(lang);
    else pendingLang = lang;
  };

  async function load(p: string, seedEdited = false): Promise<void> {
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
    setLineCol(ctl ? ctl.caret() : { line: 1, col: 1 });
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
  // it owns the live counts + persist. No compartment timers → persist
  // fire-and-forget per edit so a reload restores (a pc-os/time debounce is a
  // follow-up). onUserEdit (the input/delete subset) flips the dirty flag.
  const onChange = (v: string): void => {
    setContent(v);
    const p = path();
    if (p) void write(p, { type: "txt", creator: "text", body: v });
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
  const doDuplicate = async (): Promise<void> => {
    const p = await docs.duplicate(CFG, path());
    if (p) await load(p);
  };

  function openTitleMenu(e: MouseEvent): void {
    const p = path();
    const draft = docs.isDraftPath(CFG, p);
    const recents = docs.loadRecents(CFG).filter((r) => r !== p);
    const items: MenuEntry[] = [
      { label: "New", onSelect: () => void doNew() },
      { label: "Open…", onSelect: () => void doOpen() },
    ];
    if (recents.length) {
      items.push({ separator: true });
      // Flat items (the menu has no submenus yet) — recents as basename rows.
      for (const r of recents.slice(0, 10)) items.push({ label: fileLabel(r), onSelect: () => void load(r) });
    }
    items.push({ separator: true });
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
      onBeforeClose={() => docs.confirmClose(CFG, path(), edited())}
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
