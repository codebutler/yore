// Page — the v2 rich-text word processor: a document Window over pc-os/documents
// + the Window `document` titlebar seams, with a contenteditable RichTextEditor
// and two formatting toolbars. Same single-document lifecycle as Text (draft
// create/restore, debounced VFS save, followById rename tracking, read-only on
// non-writable files, the New/Open…/Recents/Undo/Redo/Save…/Duplicate title
// menu) — only the editor + toolbar differ.
//
// Matches v1 legacy/apps/page: editing via document.execCommand (the RichTextEditor
// widget runs it host-side); toolbar buttons mousedown→preventDefault to keep the
// live selection; block-style / font / size are Select dropdowns. DEFERRED
// (backlog-gated): text-COLOR (foreColor) — no color-picker widget; the Link /
// FancyText / Clipart / Find / Print toolbar tools; PDF/Markdown Export (needs an
// exporter facade); the toolbar ACTIVE-STATE reflection (queryCommandState on
// selection move); inline title rename; collab/share (no network + #35 harness).
// Paste inserts PLAIN text (v1's default keeps SANITIZED HTML) — matching that
// needs an HTML sanitizer (the doc is persisted + re-rendered → stored-XSS guard).
import { Window, Box, Text, Toolbar, Statusbar, Select, Icon, Banner, RichTextEditor } from "pc-ui";
import { createSignal, createEffect, untrack } from "solid";
import type { StyleObject, BoxHandle, RichTextController, SelectOption } from "pc-ui";
import { readBlob, write, stat, followById, isWritablePath } from "pc-os/vfs";
import { timeout } from "pc-os/time";
import { openMenu } from "pc-os/menu";
import type { MenuEntry } from "pc-os/menu";
import * as docs from "pc-os/documents";
import type { DocumentConfig } from "pc-os/documents";
import { onOpen, launchArg } from "pc-os/lifecycle";

const CFG: DocumentConfig = {
  type: "page",
  appLabel: "Page",
  fileIcon: "px-file-text",
  folderIcon: "px-file-text",
  draftBody: { type: "page", creator: "page", body: "<p></p>" },
};
const SAVE_DEBOUNCE_MS = 400;

function fileLabel(p: string | null): string {
  return (p && docs.basename(p)) || "Untitled";
}
// Word/char counts from the editor's plain text (v1 page countDoc).
function countDoc(text: string): { words: number; chars: number } {
  const t = text.trim();
  if (!t) return { words: 0, chars: 0 };
  return { words: t.split(/\s+/).filter(Boolean).length, chars: t.length };
}
// Reading time at ~225 wpm; "<1 min" floor (v1 page). "" for an empty doc.
function readTime(words: number): string {
  if (!words) return "";
  const m = words / 225;
  return m < 1 ? "<1 min read" : `~${Math.round(m)} min read`;
}

// Toolbar 1 dropdowns (v1 page template.html).
const BLOCK_OPTS: SelectOption[] = [
  { value: "P", label: "Paragraph" }, { value: "H1", label: "Heading 1" }, { value: "H2", label: "Heading 2" },
  { value: "H3", label: "Heading 3" }, { value: "BLOCKQUOTE", label: "Quote" }, { value: "PRE", label: "Code" },
];
const FONT_OPTS: SelectOption[] = [
  { value: "Times New Roman", label: "Times New Roman", style: { fontFamily: "'Times New Roman', serif" } },
  { value: "Arial", label: "Arial", style: { fontFamily: "Arial, sans-serif" } },
  { value: "Courier New", label: "Courier New", style: { fontFamily: "'Courier New', monospace" } },
  { value: "Comic Sans MS", label: "Comic Sans MS", style: { fontFamily: "'Comic Sans MS', cursive" } },
  { value: "Impact", label: "Impact", style: { fontFamily: "Impact, sans-serif" } },
  { value: "Georgia", label: "Georgia", style: { fontFamily: "Georgia, serif" } },
];
const SIZE_OPTS: SelectOption[] = [
  { value: "2", label: "8" }, { value: "3", label: "12" }, { value: "4", label: "14" },
  { value: "5", label: "18" }, { value: "6", label: "24" }, { value: "7", label: "36" },
];
// Toolbar buttons — [glyph, execCommand, tooltip].
const INLINE_BTNS: [string, string, string][] = [
  ["bold-solid", "bold", "Bold"], ["italics-solid", "italic", "Italic"], ["underline-solid", "underline", "Underline"],
  ["strike-solid", "strikeThrough", "Strikethrough"], ["chevron-down", "subscript", "Subscript"], ["chevron-up", "superscript", "Superscript"],
];
const PARA_BTNS: [string, string, string][] = [
  ["text-align-left", "justifyLeft", "Align left"], ["text-align-center", "justifyCenter", "Center"], ["text-align-right", "justifyRight", "Align right"],
  ["bulletlist", "insertUnorderedList", "Bulleted list"], ["numbered-list", "insertOrderedList", "Numbered list"],
  ["outdent", "outdent", "Outdent"], ["indent", "indent", "Indent"],
  ["undo", "undo", "Undo"], ["redo", "redo", "Redo"],
];

const BODY_STYLE: StyleObject = { width: "100%", height: "100%", boxSizing: "border-box", display: "flex", flexDirection: "column", background: "var(--bg-window)" };
const EDITOR_WRAP_STYLE: StyleObject = { flex: "1 1 auto", minHeight: "0", display: "flex", flexDirection: "column" };
// v1 .write-editor — serif body, generous padding, var(--bg-input) page surface,
// 14px base, an empty-doc placeholder.
const EDITOR_STYLE: StyleObject = { flex: "1 1 auto", minHeight: "0", padding: "16px 20px", background: "var(--bg-input)", fontFamily: "'Times New Roman', serif", fontSize: "14px", lineHeight: "1.5", color: "rgb(var(--c-fg))", "&:empty::before": { content: "'Start typing…'", color: "rgb(var(--c-fg) / 0.4)" } };
// v1 toolbar buttons: compact 22px, 12px glyph (style.css:49-54).
const BTN_STYLE: StyleObject = { display: "inline-flex", alignItems: "center", justifyContent: "center", boxSizing: "border-box", width: "36px", height: "22px", padding: "0", borderRadius: "2px", cursor: "var(--cursor-pointer)", color: "rgb(var(--c-fg) / 0.8)", "&:hover": { background: "rgb(var(--c-accent) / 0.12)", color: "rgb(var(--c-accent))" } };
const BTN_ICON: StyleObject = { width: "14px", height: "14px" };
const STAT_PATH: StyleObject = { marginLeft: "auto", opacity: 0.7 };

export function App() {
  // oxlint-disable-next-line typescript/consistent-type-assertions
  const [path, setPath] = createSignal(null as string | null);
  const [edited, setEdited] = createSignal(false);
  const [readOnly, setReadOnly] = createSignal(false);
  const [stats, setStats] = createSignal({ words: 0, chars: 0 });
  const updateStats = (): void => { setStats(countDoc(ctl?.getText() ?? "")); };
  const statusLeft = (): string => {
    const { words, chars } = stats();
    const rt = readTime(words);
    return `${words} ${words === 1 ? "word" : "words"}  ·  ${chars} ${chars === 1 ? "char" : "chars"}${rt ? "  ·  " + rt : ""}`;
  };

  let ctl: RichTextController | null = null;
  let pendingHtml: string | null = null;
  let pendingReadOnly: boolean | undefined;
  let bannerHandle: BoxHandle | null = null;
  const applyBanner = (): void => { bannerHandle?.setStyle("display", readOnly() ? "block" : "none"); };
  const applyHtml = (html: string): void => { if (ctl) ctl.setHtml(html); else pendingHtml = html; };
  const applyReadOnly = (p: string): void => {
    const ro = !isWritablePath(p);
    setReadOnly(ro);
    if (ctl) ctl.setReadOnly(ro);
    else pendingReadOnly = ro;
  };

  let saveCancel: (() => void) | null = null;
  const scheduleSave = (p: string, body: string): void => {
    saveCancel?.();
    saveCancel = timeout(SAVE_DEBOUNCE_MS, () => {
      saveCancel = null;
      void write(p, { type: "page", creator: "page", body });
    });
  };
  const flushSave = (): void => {
    if (!saveCancel) return;
    saveCancel();
    saveCancel = null;
    const p = path();
    if (p && isWritablePath(p) && ctl) void write(p, { type: "page", creator: "page", body: ctl.getHtml() });
  };

  let unfollow: (() => void) | null = null;
  async function load(p: string, seedEdited = false): Promise<void> {
    unfollow?.();
    unfollow = null;
    let body = "<p></p>";
    try {
      body = (await (await readBlob(p)).text()) || "<p></p>";
    } catch (e) {
      console.warn("read failed", e);
    }
    setPath(p);
    setEdited(seedEdited);
    applyHtml(body);
    applyReadOnly(p);
    updateStats();
    ctl?.focus();
    try {
      const s = await stat(p);
      const id = s?.id;
      if (id != null) unfollow = followById(id, { onPath: (np: string) => { setPath(np); applyReadOnly(np); } });
    } catch { /* no rename tracking */ }
  }

  // Reactive read-only banner (its initial apply runs untracked in the
  // controllerRef so the signal read doesn't pollute App's render scope).
  createEffect(() => { readOnly(); applyBanner(); });

  // Launched to open a specific file (Filer → pc-os/open → launchApp("page", path)):
  // skip the draft restore/create — onOpen loads that file post-mount.
  onOpen((p: string) => void load(p));
  void (async () => {
    if (launchArg()) return;
    const drafts = await docs.restoreDrafts(CFG);
    if (drafts.length) await load(drafts[0].path, drafts[0].edited);
    else await load(await docs.createDraft(CFG));
  })();

  // RichTextEditor onChange fires on LOCAL edits (setHtml suppressed) — own the
  // dirty flag + the debounced persist. Read-only files never persist.
  const onChange = (html: string): void => {
    if (!edited()) setEdited(true);
    updateStats();
    const p = path();
    if (p && isWritablePath(p)) scheduleSave(p, html);
  };

  const doNew = async (): Promise<void> => load(await docs.createDraft(CFG));
  const doOpen = async (): Promise<void> => { const p = await docs.open(CFG); if (p) await load(p); };
  const doSave = async (): Promise<void> => { const np = await docs.save(CFG, path()); if (np) { setPath(np); setEdited(false); } };
  const doDuplicate = async (): Promise<void> => { const wasDirty = edited(); const p = await docs.duplicate(CFG, path()); if (p) await load(p, wasDirty); };

  function openTitleMenu(e: MouseEvent): void {
    const p = path();
    const draft = docs.isDraftPath(CFG, p);
    const recents = docs.loadRecents(CFG).filter((r) => r !== p);
    const items: MenuEntry[] = [
      { label: "New", onSelect: () => void doNew() },
      { label: "Open…", onSelect: () => void doOpen() },
      { label: "Recents", disabled: recents.length === 0, onSelect: () => {}, items: recents.slice(0, 10).map((r) => ({ label: fileLabel(r), onSelect: () => void load(r) })) },
      { separator: true },
      { label: "Undo", onSelect: () => ctl?.exec("undo") },
      { label: "Redo", onSelect: () => ctl?.exec("redo") },
      { separator: true },
    ];
    if (draft) items.push({ label: "Save…", disabled: !p, onSelect: () => void doSave() });
    items.push({ label: "Duplicate", disabled: !p, onSelect: () => void doDuplicate() });
    openMenu({ x: e.clientX, y: e.clientY, items });
  }

  // ── toolbar helpers ───────────────────────────────────────────────────────
  const toolBtn = (glyph: string, cmd: string, title: string) => (
    <Box role="button" aria-label={title} data-page-cmd={cmd} style={BTN_STYLE}
      onPointerDown={(e: MouseEvent) => e.preventDefault()} onClick={() => ctl?.exec(cmd)}>
      <Icon name={glyph} style={BTN_ICON} />
    </Box>
  );
  const fmtSelect = (opts: SelectOption[], def: string, cmd: string, wrap?: (v: string) => string, width?: number) => (
    <Select value={def} options={opts} width={width} data-page-select={cmd}
      onOpen={(e: MouseEvent) => openMenu({ x: e.clientX, y: e.clientY, items: opts.map((o) => ({ label: o.label, onSelect: () => ctl?.exec(cmd, wrap ? wrap(o.value) : o.value) })) })} />
  );

  return (
    <Window
      title="Page"
      width={720}
      height={540}
      bodyPadding={0}
      document={{ fileIcon: CFG.fileIcon }}
      label={() => fileLabel(path())}
      dirty={() => edited()}
      onTitleClick={openTitleMenu}
      onBeforeClose={() => { flushSave(); return docs.confirmClose(CFG, path(), edited()); }}
      onClose={() => void docs.cleanupOnClose(CFG, path(), edited())}
    >
      <Box style={BODY_STYLE}>
        <Box controllerRef={(c: BoxHandle) => { bannerHandle = c; untrack(applyBanner); }} style={{ display: "none" }}>
          <Banner variant="readonly">Read only — this file lives on another machine.</Banner>
        </Box>
        <Toolbar>
          {fmtSelect(BLOCK_OPTS, "P", "formatBlock", (v) => `<${v}>`, 78)}
          {fmtSelect(FONT_OPTS, "Times New Roman", "fontName", undefined, 128)}
          {fmtSelect(SIZE_OPTS, "3", "fontSize", undefined, 41)}
          {INLINE_BTNS.map(([g, c, t]) => toolBtn(g, c, t))}
        </Toolbar>
        <Toolbar>
          {PARA_BTNS.map(([g, c, t]) => toolBtn(g, c, t))}
        </Toolbar>
        <Box style={EDITOR_WRAP_STYLE}>
          <RichTextEditor
            style={EDITOR_STYLE}
            controllerRef={(c: RichTextController) => {
              ctl = c;
              if (pendingHtml !== null) { c.setHtml(pendingHtml); pendingHtml = null; }
              if (pendingReadOnly !== undefined) { c.setReadOnly(pendingReadOnly); pendingReadOnly = undefined; }
              updateStats();
              c.focus();
            }}
            onChange={onChange}
          />
        </Box>
        <Statusbar selectable>
          <Text data-page-status="">{() => statusLeft()}</Text>
          <Text style={STAT_PATH}>{() => fileLabel(path())}</Text>
        </Statusbar>
      </Box>
    </Window>
  );
}
