// Text — the v2 plain-text editor: a single document Window over the
// pc-os/documents facade + the Window `document` titlebar seams. Implements
// the single-window document lifecycle:
//   • a draft is created (or restored) at launch; the titlebar shows the file
//     glyph + non-uppercased filename (the reactive `label` accessor)
//   • the first edit flips `edited` → the red close-button tint (`dirty` accessor)
//   • the title click opens the document menu (New / Open… / Recents / Save… /
//     Duplicate), wired to the facade
//   • closing an edited draft prompts to delete it; an untouched draft closes
//     silently (confirmClose / cleanupOnClose)
//
// Matches v1 js/apps/text visuals: a full-bleed editor surface above a
// <cb-statusbar> with live counts. DEFERRED (noted): the CodeMirror editor
// (createCodeEditor port) — a native TextArea stands in; the caret-derived
// "Line N, Col N" status field (needs a TextArea selection seam); inline
// double-click rename (needs host Window wiring — the Save… menu promotes
// meanwhile); the markdown/html preview pane + splitter; collab (share.js / Yjs).
// Multi-window (one window per open file) is the next slice.
import { Window, Box, Text, TextArea, Statusbar } from "pc-ui";
import { createSignal } from "solid";
import type { ElementSpec, StyleObject } from "pc-ui";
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

// v1 .text-body — full-size flex column (editor fills, statusbar pinned bottom).
const BODY_STYLE: StyleObject = {
  width: "100%",
  height: "100%",
  boxSizing: "border-box",
  display: "flex",
  flexDirection: "column",
};
// The editor surface. v1 mounts CodeMirror here; the TextArea stand-in matches
// the plain-text look — full-bleed, monospace, no chrome of its own.
const EDITOR_STYLE: StyleObject = {
  flex: "1 1 auto",
  width: "100%",
  minHeight: "0",
  boxSizing: "border-box",
  border: "0",
  outline: "none",
  // The full-bleed editor fills the window body, so the form-control recipe's
  // accent focus ring would frame the entire area — override it off here (the
  // base outline:none doesn't cover the :focus state the recipe sets).
  "&:focus": { outline: "none" },
  resize: "none",
  padding: "8px 10px",
  fontFamily: '"Geist Mono", "Share Tech Mono", monospace',
  fontSize: "14px",
  lineHeight: "1.5",
  background: "var(--bg-window)",
  color: "rgb(var(--c-fg))",
};
const STAT_STYLE: StyleObject = { fontVariantNumeric: "tabular-nums" };
const SEP_STYLE: StyleObject = { opacity: 0.45, padding: "0 4px" };

export function App() {
  // vendor/solid/solid.mjs is @ts-nocheck; createSignal has no visible generic,
  // so narrowing the initial value to the union type it will carry is required.
  // oxlint-disable-next-line typescript/consistent-type-assertions
  const [path, setPath] = createSignal(null as string | null);
  const [content, setContent] = createSignal("");
  const [edited, setEdited] = createSignal(false);
  // Bumped on every file LOAD so the editor subtree rebuilds with the new
  // content as its build-time value — keystrokes (which only setContent) leave
  // loadGen untouched, so the native textarea keeps its focus + caret.
  const [loadGen, setLoadGen] = createSignal(0);
  let loaded = ""; // initial content of the current editor instance

  async function load(p: string, seedEdited = false): Promise<void> {
    let body = "";
    try {
      body = await (await readBlob(p)).text();
    } catch (e) {
      console.warn("read failed", e);
    }
    loaded = body;
    setContent(body);
    setPath(p);
    setEdited(seedEdited);
    setLoadGen((g: number) => g + 1);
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

  // No compartment timers (no setTimeout) → persist fire-and-forget on each edit
  // so a reload restores the content. (A pc-os/time debounce is a follow-up.)
  function onInput(v: string): void {
    setContent(v);
    if (!edited()) setEdited(true);
    const p = path();
    if (p) void write(p, { type: "txt", creator: "text", body: v });
  }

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

  // The editor rebuilds only when loadGen changes (a file load) — see above.
  const editor = (): ElementSpec => {
    loadGen();
    return <TextArea value={loaded} onInput={onInput} style={EDITOR_STYLE} />;
  };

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
        {editor}
        <Statusbar selectable>
          <Text style={STAT_STYLE}>{() => `${wordCount(content())} words`}</Text>
          <Text style={SEP_STYLE}>·</Text>
          <Text style={STAT_STYLE}>{() => `${content().length} chars`}</Text>
        </Statusbar>
      </Box>
    </Window>
  );
}
