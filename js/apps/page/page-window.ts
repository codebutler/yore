// page-window.ts — Page's DOM driver. The view (view.ts) builds the two format
// toolbars + statusbar as toolkit widgets and hands out an editor-host box (+ a
// color-input slot) via `.hostEl()`; this file owns those elements and
// everything genuinely DOM about a page window: the `.write-editor`
// contenteditable, all execCommand formatting, selection/Range surgery, the
// paste sanitizer, the link dialog, FancyText/Clipart insertion, print, and the
// find/float wiring. DOM-typed driver: checked with the real `dom` lib by
// tsconfig.drivers.json (whose `files` list also exempts it from the no-DOM
// gate), zero `any` — `.hostEl()` elements are cast once at entry.
// The rich-text CONTENT styling is adopted here as a
// shadow micro-sheet (the machines/stickies driver-owned-styles pattern); a
// generic RichTextBody widget is a future extraction once slide-text/burst
// reuse it. Pure logic is in page-model.ts; find.ts/float.ts are DOM-typed
// drivers over the shared `entry` (this file's PageEntry); export.js/share.js
// stay untouched .js seams.

import {
  editorSelection,
  savedRangeWithin,
  restoreRange,
  selectionInside,
} from "../../shadow-selection.ts";
import { createHistory, historyKeydown } from "../../undo-history.ts";
import { markDocumentEdited, type DocWin } from "../../document-window.ts";
import { setDocumentContext } from "../../awareness-state.ts";
import { readById, writeById, isWritablePath } from "../../vfs/index.ts";
import { parseSchemeUrl, hasScheme, dispatchUrl } from "../../url-schemes.ts";
import { customDialog } from "../../dialog.ts";
import { tooltip } from "../../tooltip.ts";
import { notify } from "../../notify.ts";
import { Box, FieldLabel, Input, Button } from "../../../sdk/gui/toolkit.ts";
import type { PageViewHandle } from "./view.ts";
import {
  SAVE_DEBOUNCE_MS,
  countDoc,
  pathLabel,
  readTimeLabel,
  sanitizeLinkUrl as modelSanitizeLinkUrl,
  isAllowedClipartSrc,
} from "./page-model.ts";

// The yore-window handle as this app uses it (setTitle/_history/_revert are
// stamped by app-mount / index.ts; see js/types/globals.d.ts for the shared
// optional declarations).
export interface PageWin extends HTMLElement {
  setTitle(label: string): void;
  // Declared explicitly (not just inherited) so the DOM-free index.ts — which
  // the no-DOM gate compiles WITHOUT the dom lib, where the HTMLElement base
  // fails to resolve — still sees the members it drives on the opaque handle.
  dataset: Record<string, string | undefined>;
  _history?: DocWin["_history"];
  _revert?: DocWin["_revert"];
}

// Structural slices of the .js seams (share.js / share-dialogs.js /
// undo-history.js are checkJs:false).
export interface PageShareModule {
  isSharing(entry: PageEntry): boolean;
  stopSharing(entry: PageEntry): unknown;
  pushLocal(entry: PageEntry): void;
}
export interface PageShareInfo {
  open(): void;
  toggle(): void;
  update(s: unknown): void;
  close(): void;
}
export type PageHistory = ReturnType<typeof createHistory>;

const sanitizeLinkUrl = (raw: string): string | null =>
  modelSanitizeLinkUrl(raw, (u) => {
    const p = parseSchemeUrl(u);
    return !!(p && hasScheme(p.scheme));
  });

// The execCommand states the toolbar reflects (must mirror view.ts's cmd sets).
const STATE_CMDS = [
  "bold",
  "italic",
  "underline",
  "strikeThrough",
  "subscript",
  "superscript",
  "justifyLeft",
  "justifyCenter",
  "justifyRight",
  "insertUnorderedList",
  "insertOrderedList",
];

export interface PageEntry {
  win: PageWin;
  view: PageViewHandle;
  driver: PageDriver | null;
  id: string | null;
  path: string | null;
  editor: HTMLElement | null;
  root: (Document | ShadowRoot) | null; // shadow content root (for shadow-selection)
  history: PageHistory | null;
  saveTimer: ReturnType<typeof setTimeout> | null;
  writable: boolean;
  isPeer: boolean;
  shareMod: PageShareModule | null;
  shareInfo: PageShareInfo | null;
  unfollow: (() => void) | null;
  // Consumed by share.js / find.ts / float.ts:
  collabRead: () => string;
  collabWrite: (html: string) => void;
  scheduleSaveOnFind?: () => void;
  scheduleSaveOnFloat?: () => void;
}

export interface PageDriver {
  ready: Promise<void>;
  exec(cmd: string): void;
  formatBlock(tag: string): void;
  fontName(name: string): void;
  fontSize(size: string): void;
  openLink(): void;
  insertFancyText(): void;
  insertClipart(): void;
  openFind(focusReplace?: boolean): void;
  print(): void;
  flushSave(): Promise<unknown> | void;
  scheduleSave(): void;
  loadInto(): Promise<void>;
  /** Document-menu "Revert to ▸": reload the record, refresh status + history. */
  revert(): Promise<void>;
  focus(): void;
  applyWritability(): void;
  syncHistory(): void;
}

// Shadow-adopted rich-text content sheet (the parts of the classic style.css
// that PAINTED inside the window's shadow — the editor body + block styles +
// find highlights + inline floatables + find-panel/float-popover chrome + the
// shadow half of the print sheet). The body-mounted dialog rules from the old
// sheet were DEAD (dialogs live outside the shadow) and are intentionally
// dropped. Print-hide targets include yore-statusbar (the toolbar is a toolkit
// `Toolbar` div — it never rendered the `<yore-toolbar>` tag, so a print-hide
// rule targeting that tag was dead and has been removed).
const CONTENT_CSS = `
.write-editor {
  flex: 1 1 auto;
  overflow-y: auto;
  padding: 16px 20px;
  font-family: 'Times New Roman', Times, serif;
  font-size: 14px;
  line-height: 1.5;
  background: var(--bg-input);
  color: rgb(var(--c-fg));
  outline: 0;
}
.write-editor:empty::before {
  content: 'Start typing…';
  color: rgb(var(--c-fg) / 0.45);
  pointer-events: none;
}
.write-editor[contenteditable="false"] {
  background: rgb(var(--c-accent) / 0.04);
  cursor: var(--cursor-default);
}
.write-editor h1 { font-size: 1.8em; margin: 0.5em 0 0.3em; font-weight: 700; }
.write-editor h2 { font-size: 1.45em; margin: 0.5em 0 0.3em; font-weight: 700; }
.write-editor h3 { font-size: 1.2em; margin: 0.5em 0 0.3em; font-weight: 700; }
.write-editor blockquote {
  margin: 0.5em 0;
  padding: 4px 0 4px 12px;
  border-left: 3px solid rgb(var(--c-accent) / 0.4);
  color: rgb(var(--c-fg) / 0.7);
  font-style: italic;
}
.write-editor pre {
  margin: 0.5em 0;
  padding: 8px 10px;
  background: rgb(var(--c-accent) / 0.06);
  border: 1px solid rgb(var(--c-accent) / 0.3);
  font-family: 'Geist Mono', Menlo, monospace;
  font-size: 13px;
  white-space: pre-wrap;
}
.write-editor a { color: rgb(var(--c-accent)); text-decoration: underline; cursor: var(--cursor-pointer); }
.write-editor span.write-find-hit { background: rgb(var(--c-accent) / 0.25); border-radius: 1px; }
.write-editor span.write-find-hit.active { background: rgb(var(--c-accent) / 0.5); color: rgb(var(--c-fg)); }
svg.fancytext { margin: 0 2px; max-width: 100%; }
svg.fancytext.selected { outline: 2px dashed rgb(var(--c-accent)); outline-offset: 2px; border-radius: 2px; }
img.clipart { display: inline-block; vertical-align: middle; max-width: 160px; max-height: 120px; margin: 0 2px; }
img.clipart.selected { outline: 2px dashed rgb(var(--c-accent)); outline-offset: 2px; border-radius: 2px; }
.write-find-panel {
  flex: 0 0 auto;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 4px 6px;
  background: rgb(var(--c-accent) / 0.06);
  border-bottom: 1px solid rgb(var(--c-accent) / 0.3);
}
.write-find-panel .write-find-row { display: flex; align-items: center; gap: 4px; }
.write-find-panel input[type="search"], .write-find-panel input[type="text"] {
  flex: 1 1 auto; min-width: 80px; height: 22px; padding: 0 6px;
  font-family: 'Geist Mono', monospace; font-size: 12px;
}
.write-find-panel button {
  height: 22px; border: 1px solid rgb(var(--c-accent) / 0.35); background: var(--bg-button);
  color: rgb(var(--c-fg) / 0.85); padding: 0 8px; font-family: 'Geist Mono', monospace;
  font-size: 12px; cursor: var(--cursor-pointer);
}
.write-find-panel button:hover { background: rgb(var(--c-accent) / 0.1); }
.write-find-panel .write-find-count {
  min-width: 44px; text-align: right; font-family: 'Geist Mono', monospace;
  font-size: 11px; color: rgb(var(--c-fg) / 0.6);
}
.write-find-panel .write-find-toggle { font-family: 'Geist Mono', monospace; font-size: 11px; color: rgb(var(--c-fg) / 0.7); }
.write-float-popover {
  position: absolute; z-index: 5; display: flex; gap: 2px; padding: 2px;
  background: var(--bg-window); border: 1px solid rgb(var(--c-accent) / 0.5);
  border-radius: 4px; box-shadow: 0 2px 8px rgb(0 0 0 / 0.3); color: rgb(var(--c-fg));
}
.write-float-popover .write-float-btn {
  border: none; background: transparent; color: rgb(var(--c-fg) / 0.85);
  width: 26px; height: 24px; font-size: 14px; line-height: 1;
  cursor: var(--cursor-pointer); border-radius: 3px;
}
.write-float-popover .write-float-btn:hover { background: rgb(var(--c-accent) / 0.15); color: rgb(var(--c-fg)); }
.write-float-popover .write-float-btn[data-active="true"] { background: rgb(var(--c-accent) / 0.3); color: rgb(var(--c-fg)); }
@media print {
  :host(.printing) yore-statusbar,
  :host(.printing) .write-banner,
  :host(.printing) .write-find-panel { display: none !important; }
  :host(.printing) .write-editor {
    position: static !important; width: auto !important; height: auto !important;
    max-height: none !important; overflow: visible !important; padding: 0 !important;
    background: #fff !important; color: #000 !important; font-size: 12pt; line-height: 1.5;
  }
  :host(.printing) .write-editor a { color: #000 !important; text-decoration: underline !important; }
}`;

// Document-level (light-DOM) print half — hides everything but the printing
// window and flattens its frame. Idempotent, injected on first print.
const PRINT_STYLE_ID = "yore-page-print-style";
const PRINT_DOC_CSS = `
@media print {
  html.write-printing, html.write-printing body { background: #fff !important; overflow: visible !important; }
  html.write-printing body > *:not(.yore-window), html.write-printing .yore-window:not(.printing) { display: none !important; }
  html.write-printing .yore-window.printing {
    position: static !important; width: auto !important; height: auto !important;
    max-width: none !important; max-height: none !important; box-shadow: none !important;
    border: none !important; background: #fff !important; overflow: visible !important; transform: none !important;
  }
  html.write-printing .yore-window.printing yore-titlebar { display: none !important; }
  html.write-printing .yore-window.printing yore-body {
    display: block !important; position: static !important; width: auto !important; height: auto !important;
    max-height: none !important; overflow: visible !important; background: #fff !important;
  }
  @page { margin: 0.75in; }
}`;

export function createPageDriver(
  editorHost: unknown,
  colorHost: unknown,
  entry: PageEntry,
): PageDriver {
  const host = editorHost as HTMLElement;
  const view = entry.view;

  const editor = document.createElement("div");
  editor.className = "write-editor";
  editor.setAttribute("contenteditable", "true");
  editor.setAttribute("spellcheck", "false");
  host.appendChild(editor);
  entry.editor = editor;
  entry.root = host.getRootNode() as ShadowRoot | Document;

  // Adopt the rich-text content sheet into this window's shadow root (once).
  const rootNode = host.getRootNode() as ShadowRoot | Document;
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(CONTENT_CSS);
  rootNode.adoptedStyleSheets = [...rootNode.adoptedStyleSheets, sheet];

  // Color picker (a known toolkit gap) — driver-owned in the view's slot.
  const colorInput = document.createElement("input");
  colorInput.type = "color";
  colorInput.value = "#000000";
  colorInput.style.cssText = "width:30px;height:22px;padding:1px;";
  tooltip(colorInput, "Color");
  (colorHost as HTMLElement).appendChild(colorInput);
  colorInput.addEventListener("input", () => {
    editor.focus();
    document.execCommand("foreColor", false, colorInput.value);
  });

  // ── persistence + status ────────────────────────────────────────────────
  function serializeBody(): string {
    if (!editor.querySelector("span.write-find-hit")) return editor.innerHTML;
    const clone = editor.cloneNode(true) as HTMLElement;
    for (const span of clone.querySelectorAll("span.write-find-hit")) {
      const parent = span.parentNode!;
      while (span.firstChild) parent.insertBefore(span.firstChild, span);
      parent.removeChild(span);
    }
    return clone.innerHTML;
  }

  function sanitizeBody(body: HTMLElement): void {
    for (const node of body.querySelectorAll("script, iframe, object, embed, link, meta, style"))
      node.remove();
    for (const img of body.querySelectorAll("img")) {
      if (!isAllowedClipartSrc(img.getAttribute("src"))) img.remove();
    }
    for (const a of body.querySelectorAll("a[href]")) {
      if (!sanitizeLinkUrl(a.getAttribute("href")!)) a.removeAttribute("href");
    }
    for (const el of body.querySelectorAll("*")) {
      for (const attr of Array.from(el.attributes)) {
        const name = attr.name.toLowerCase();
        if (name.startsWith("on")) {
          el.removeAttribute(attr.name);
          continue;
        }
        if ((name === "href" || name === "src") && /^\s*javascript:/i.test(attr.value)) {
          el.removeAttribute(attr.name);
        }
      }
    }
  }

  function setEditorContent(html: string): void {
    while (editor.firstChild) editor.removeChild(editor.firstChild);
    if (!html) return;
    const doc = new DOMParser().parseFromString(html, "text/html");
    sanitizeBody(doc.body);
    for (const node of Array.from(doc.body.childNodes)) editor.appendChild(node);
  }

  function sanitizeFragment(html: string): DocumentFragment {
    const doc = new DOMParser().parseFromString(html, "text/html");
    sanitizeBody(doc.body);
    const frag = document.createDocumentFragment();
    for (const node of Array.from(doc.body.childNodes)) frag.appendChild(node);
    return frag;
  }

  function updateStatus(): void {
    const { words, chars } = countDoc(editor.innerText || "");
    view.setStatus({ words, chars, readTime: readTimeLabel(words), path: entry.path || "" });
  }

  async function loadInto(): Promise<void> {
    let body = "";
    try {
      const rec = await readById(entry.id!);
      body = rec?.body || "";
    } catch {
      body = "";
    }
    setEditorContent(body);
  }

  function flushSave(): Promise<unknown> | void {
    if (entry.saveTimer) {
      clearTimeout(entry.saveTimer);
      entry.saveTimer = null;
    }
    if (!entry.id || entry.writable === false) return;
    return writeById(entry.id, { type: "page", creator: "page", body: serializeBody() }).catch(
      (err: { code?: string } | null) => {
        console.error("[page] save failed:", err);
        const msg =
          err && err.code === "EROFS"
            ? `"${entry.path}" is read-only — changes not saved.`
            : `Could not save "${entry.path}".`;
        notify(msg, { title: "Page", timeout: 5000 });
      },
    );
  }

  function scheduleSave(): void {
    if (entry.shareMod?.isSharing(entry)) entry.shareMod.pushLocal(entry);
    entry.history?.commit();
    if (entry.saveTimer) clearTimeout(entry.saveTimer);
    entry.saveTimer = setTimeout(() => flushSave(), SAVE_DEBOUNCE_MS);
  }

  // ── formatting (execCommand) ──────────────────────────────────────────────
  function exec(cmd: string): void {
    editor.focus();
    document.execCommand(cmd, false, undefined);
    refreshActiveState();
  }
  function formatBlock(tag: string): void {
    editor.focus();
    document.execCommand("formatBlock", false, "<" + tag + ">");
  }
  function fontName(name: string): void {
    editor.focus();
    document.execCommand("fontName", false, name);
  }
  function fontSize(size: string): void {
    editor.focus();
    document.execCommand("fontSize", false, size);
  }

  function refreshActiveState(): void {
    const active = new Set<string>();
    for (const cmd of STATE_CMDS) {
      try {
        if (document.queryCommandState(cmd)) active.add(cmd);
      } catch {
        /* unsupported */
      }
    }
    view.setActiveCmds(active);
    let cur = "";
    try {
      cur = (document.queryCommandValue("formatBlock") || "").toUpperCase();
    } catch {
      /* swallow */
    }
    cur = cur.replace(/[<>]/g, "");
    if (!cur || cur === "DIV") cur = "P";
    view.setBlockStyle(cur);
  }

  // ── Range-based insertion (FancyText / Clipart / links) ──────────────────
  function insertNodeAtRange(node: Node, range: Range | null): void {
    const useRange = range && editor.contains(range.startContainer) ? range : null;
    const sel = editorSelection(entry.root!);
    if (!sel) return;
    if (useRange) {
      sel.removeAllRanges();
      sel.addRange(useRange);
    } else {
      const fallback = document.createRange();
      fallback.selectNodeContents(editor);
      fallback.collapse(false);
      sel.removeAllRanges();
      sel.addRange(fallback);
    }
    const before = document.createTextNode("​");
    const after = document.createTextNode("​");
    const frag = document.createDocumentFragment();
    frag.appendChild(before);
    frag.appendChild(node);
    frag.appendChild(after);
    const r = sel.getRangeAt(0);
    r.deleteContents();
    r.insertNode(frag);
    const place = document.createRange();
    place.setStartAfter(after);
    place.collapse(true);
    sel.removeAllRanges();
    sel.addRange(place);
  }

  function clearImageSelection(): void {
    for (const el of editor.querySelectorAll("svg.fancytext.selected, img.clipart.selected")) {
      el.classList.remove("selected");
    }
  }

  async function insertFancyText(): Promise<void> {
    const savedRange = savedRangeWithin(entry.root!, editor);
    const { openFancyTextPicker, renderFancyText } = await import("../../fancytext.ts");
    const result = await openFancyTextPicker({ initialText: "", initialStyle: null });
    if (!result) {
      editor.focus();
      return;
    }
    const svg = renderFancyText(result.text, result.styleId);
    if (!svg) return;
    editor.focus();
    insertNodeAtRange(svg, savedRange);
    scheduleSave();
    updateStatus();
  }

  async function insertClipart(): Promise<void> {
    const savedRange = savedRangeWithin(entry.root!, editor);
    const { openClipartPicker } = await import("../../clipart.ts");
    const result = await openClipartPicker();
    if (!result) {
      editor.focus();
      return;
    }
    const img = document.createElement("img");
    img.src = result.dataUrl;
    img.alt = result.title;
    img.className = "clipart";
    img.setAttribute("data-clipart-id", result.id);
    editor.focus();
    insertNodeAtRange(img, savedRange);
    scheduleSave();
    updateStatus();
  }

  function findAncestorAnchor(node: Node | null): HTMLAnchorElement | null {
    let cur: Node | null = node;
    while (cur && cur !== editor) {
      if (cur.nodeType === 1 && (cur as Element).tagName === "A") return cur as HTMLAnchorElement;
      cur = cur.parentNode;
    }
    return null;
  }

  async function openLink(): Promise<void> {
    const savedRange = savedRangeWithin(entry.root!, editor);
    const anchor = savedRange ? findAncestorAnchor(savedRange.startContainer) : null;
    const selectionText = savedRange ? savedRange.toString() : "";

    // Toolkit widgets — the classic `.write-link-*` classes were never
    // actually styled by any stylesheet (dead CSS; the plain <label>/<input>/
    // <button> markup rendered entirely off the adopted base sheet), so the
    // bare toolkit widget defaults reproduce exactly what painted.
    const wrap = new Box();
    const field = (labelText: string, type: string, value: string, ph: string) => {
      const row = new Box().mB(8);
      row.child(new FieldLabel(labelText).flexCol().mB(2));
      const input = new Input({ bare: true }).w("100%").boxBorder();
      (input.el as HTMLInputElement).type = type;
      input.value(value);
      input.placeholder(ph);
      row.child(input);
      wrap.child(row);
      return input;
    };
    const textInput = field(
      "Text",
      "text",
      anchor ? anchor.textContent || "" : selectionText,
      "Link text",
    );
    const urlInput = field("URL", "url", anchor?.getAttribute("href") || "", "https://…");

    let removeRequested = false;
    if (anchor) {
      const remove = new Button("Remove link").minW(0);
      remove.onClick(() => {
        removeRequested = true;
        document.querySelector<HTMLButtonElement>(".yore-dialog .yore-dialog-btn.primary")?.click();
      });
      wrap.child(remove);
    }

    const ok = await customDialog({ title: anchor ? "Edit Link" : "Insert Link", body: wrap });
    if (!ok) {
      editor.focus();
      return;
    }
    if (anchor && removeRequested) {
      anchor.replaceWith(document.createTextNode(anchor.textContent || ""));
      scheduleSave();
      return;
    }
    const url = sanitizeLinkUrl(urlInput.getValue());
    if (!url) {
      editor.focus();
      return;
    }
    const text = (textInput.getValue() || url).trim();
    editor.focus();
    restoreRange(entry.root!, savedRange);
    if (anchor) {
      anchor.setAttribute("href", url);
      anchor.setAttribute("target", "_blank");
      anchor.setAttribute("rel", "noopener noreferrer");
      if (text && text !== anchor.textContent) anchor.textContent = text;
    } else {
      const a = document.createElement("a");
      a.href = url;
      a.setAttribute("target", "_blank");
      a.setAttribute("rel", "noopener noreferrer");
      a.textContent = text;
      insertNodeAtRange(a, savedRange);
    }
    scheduleSave();
    updateStatus();
  }

  // ── find / print ─────────────────────────────────────────────────────────
  async function openFind(focusReplace = false): Promise<void> {
    const { openFind: open } = await import("./find.ts");
    open(entry, { focusReplace });
  }

  function ensurePrintStyle(): void {
    if (document.getElementById(PRINT_STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = PRINT_STYLE_ID;
    style.textContent = PRINT_DOC_CSS;
    document.head.appendChild(style);
  }

  function print(): void {
    ensurePrintStyle();
    const shadowHost = entry.root instanceof ShadowRoot ? entry.root.host : null;
    entry.win.classList.add("printing");
    shadowHost?.classList.add("printing");
    document.documentElement.classList.add("write-printing");
    const cleanup = () => {
      entry.win.classList.remove("printing");
      shadowHost?.classList.remove("printing");
      document.documentElement.classList.remove("write-printing");
      window.removeEventListener("afterprint", cleanup);
    };
    window.addEventListener("afterprint", cleanup);
    try {
      window.print();
    } catch (err) {
      console.error("[page] print failed:", err);
      cleanup();
    }
    setTimeout(cleanup, 0);
  }

  // ── writability ───────────────────────────────────────────────────────────
  function applyWritability(): void {
    const writable = isWritablePath(entry.path!);
    entry.writable = writable;
    editor.setAttribute("contenteditable", writable ? "true" : "false");
    view.setBanner(writable ? null : "Read only — this file lives on another machine.");
  }

  // Push buffer text onto cb.awareness for Butler (debounced with status).
  let awarenessTimer: ReturnType<typeof setTimeout> | null = null;
  function publishAwareness(): void {
    if (awarenessTimer) clearTimeout(awarenessTimer);
    awarenessTimer = setTimeout(() => {
      awarenessTimer = null;
      setDocumentContext({
        appId: "page",
        path: entry.path,
        title: pathLabel(entry.path) || "Page",
        dirty: !!(entry.win as PageWin & { _documentEdited?: boolean })._documentEdited,
        text: editor.innerText || "",
        selection: window.getSelection()?.toString() || null,
      });
    }, 250);
  }

  // ── editor events ─────────────────────────────────────────────────────────
  editor.addEventListener("input", () => {
    markDocumentEdited(entry.win);
    scheduleSave();
    updateStatus();
    publishAwareness();
  });
  editor.addEventListener("blur", () => flushSave());

  editor.addEventListener("keydown", async (e: KeyboardEvent) => {
    if (historyKeydown(entry.history!, e)) return;
    if (e.key === "Backspace" || e.key === "Delete") {
      const sel = editor.querySelector("svg.fancytext.selected, img.clipart.selected");
      if (sel) {
        e.preventDefault();
        sel.remove();
        scheduleSave();
        updateStatus();
        const { hideFloatPopover } = await import("./float.ts");
        hideFloatPopover(entry);
        return;
      }
    }
    if (!(e.metaKey || e.ctrlKey)) return;
    if (e.key === "f" || e.key === "F") {
      e.preventDefault();
      openFind(false);
    } else if (e.key === "h" || e.key === "H") {
      e.preventDefault();
      openFind(true);
    }
  });

  editor.addEventListener("paste", (evt: Event) => {
    // ClipboardEvent carries shiftKey at runtime (it's a UIEvent subclass in
    // practice for paste triggered by keyboard) — the lib type omits it.
    const e = evt as ClipboardEvent & { shiftKey?: boolean };
    if (entry.writable === false) return;
    const cd = e.clipboardData;
    if (!cd) return;
    if (e.shiftKey) {
      e.preventDefault();
      const text = cd.getData("text/plain");
      if (text) document.execCommand("insertText", false, text);
      scheduleSave();
      updateStatus();
      return;
    }
    const html = cd.getData("text/html");
    if (!html) return;
    e.preventDefault();
    const frag = sanitizeFragment(html);
    if (!frag.firstChild) return;
    const r = savedRangeWithin(entry.root!, editor);
    if (!r) {
      editor.appendChild(frag);
    } else {
      r.deleteContents();
      r.insertNode(frag);
      r.collapse(false);
      restoreRange(entry.root!, r);
    }
    scheduleSave();
    updateStatus();
  });

  editor.addEventListener("click", async (e: MouseEvent) => {
    const target = e.target as HTMLElement | null;
    const anchor = target?.closest("a[href]");
    if (anchor) {
      const href = anchor.getAttribute("href")!;
      const parsed = parseSchemeUrl(href);
      if (parsed && hasScheme(parsed.scheme)) {
        e.preventDefault();
        await dispatchUrl(href);
        return;
      }
    }
    const floatable = target?.closest("svg.fancytext, img.clipart") as
      | HTMLElement
      | SVGElement
      | null
      | undefined;
    clearImageSelection();
    if (floatable) {
      floatable.classList.add("selected");
      const { showFloatPopover } = await import("./float.ts");
      showFloatPopover(entry, floatable);
    } else {
      const { hideFloatPopover } = await import("./float.ts");
      hideFloatPopover(entry);
    }
  });

  editor.addEventListener("dblclick", async (e: MouseEvent) => {
    const ft = (e.target as HTMLElement | null)?.closest("svg.fancytext");
    if (!ft) return;
    e.preventDefault();
    const { openFancyTextPicker, renderFancyText } = await import("../../fancytext.ts");
    const result = await openFancyTextPicker({
      initialText: ft.getAttribute("data-text") || "",
      initialStyle: (Number(ft.getAttribute("data-style")) || null) as null,
    });
    if (!result) {
      editor.focus();
      return;
    }
    const replacement = renderFancyText(result.text, result.styleId);
    if (!replacement) return;
    ft.replaceWith(replacement);
    replacement.classList.add("selected");
    scheduleSave();
    updateStatus();
  });

  document.addEventListener("selectionchange", () => {
    if (!editor.isConnected) return;
    if (!selectionInside(entry.root!, editor)) return;
    refreshActiveState();
  });

  // Save hooks the find/float helpers call after their own mutations.
  entry.scheduleSaveOnFind = () => {
    scheduleSave();
    updateStatus();
  };
  entry.scheduleSaveOnFloat = () => {
    scheduleSave();
    updateStatus();
  };
  entry.collabRead = () => serializeBody();
  entry.collabWrite = (html: string) => {
    setEditorContent(html);
    updateStatus();
  };

  entry.history = createHistory({
    snapshot: () => serializeBody(),
    restore: (html: string) => {
      setEditorContent(html);
      scheduleSave();
      updateStatus();
    },
    enabled: () => !entry.shareMod?.isSharing(entry),
    coalesceMs: 500,
    max: 100,
  });

  const ready = (async () => {
    if (!entry.isPeer) {
      await loadInto();
    } else {
      editor.setAttribute("contenteditable", "false");
    }
    applyWritability();
    updateStatus();
    entry.history!.sync();
  })();

  const driver: PageDriver = {
    ready,
    exec,
    formatBlock,
    fontName,
    fontSize,
    openLink: () => void openLink(),
    insertFancyText: () => void insertFancyText(),
    insertClipart: () => void insertClipart(),
    openFind: (fr) => void openFind(fr),
    print,
    flushSave,
    scheduleSave,
    loadInto,
    revert: async () => {
      await loadInto();
      updateStatus();
      entry.history?.sync();
    },
    focus: () => editor.focus(),
    applyWritability,
    syncHistory: () => entry.history?.sync(),
  };
  return driver;
}

// pagehide flush residue (the one genuine `window` global), parked here.
export function bindPageHide(fn: () => void): () => void {
  window.addEventListener("pagehide", fn);
  return () => window.removeEventListener("pagehide", fn);
}
