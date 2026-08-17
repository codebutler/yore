// Page's editing controller — the DOM-free successor to page-window.ts
// (#627 Phase 5 stage 2, ticket #862). Everything that used to be a
// contenteditable, an `execCommand`, a `Range`, a `DOMParser` sanitizer, a
// `ClipboardEvent` or a `window.print()` now goes through
// `sdk/platform/rich-text.ts`'s `RichTextSurface` and
// `sdk/platform/print.ts` — so this file names no DOM type, reads no
// `document`/`window`, and is compiled DOM-free by the no-DOM gate.
//
// What stayed here is what was always program logic: persistence and the
// save debounce, the status counts, the link dialog, the FancyText/Clipart
// pickers, undo/redo wiring, writability, and the Butler awareness push.
//
// The content sheet below is the surface's `contentCss` — the rich-text
// CONTENT styling, adopted into the window's shadow root by the surface. The
// find panel and float popover, which used to be styled from here too, are
// toolkit widgets now (find.ts / float.ts) and carry their own fluent styles.

import {
  attachRichText,
  type HtmlPolicy,
  type RichTextSurface,
} from "../../../sdk/platform/rich-text.ts";
import { HIT_ACTIVE_CLASS, HIT_CLASS } from "../../../sdk/platform/rich-text.ts";
import { printDocument } from "../../../sdk/platform/print.ts";
import { createHistory, historyKeydown } from "../../undo-history.ts";
import { markDocumentEdited, type DocWin } from "../../document-window.ts";
import { setDocumentContext } from "../../awareness-state.ts";
import { readById, writeById, isWritablePath } from "../../vfs/index.ts";
import { parseSchemeUrl, hasScheme, dispatchUrl } from "../../url-schemes.ts";
import { customDialog } from "../../dialog.ts";
import { notify } from "../../notify.ts";
import { Box, Button, FieldLabel, Input } from "../../../sdk/gui/toolkit.ts";
import type { PageViewHandle } from "./view.ts";
import {
  SAVE_DEBOUNCE_MS,
  countDoc,
  pathLabel,
  readTimeLabel,
  sanitizeLinkUrl as modelSanitizeLinkUrl,
  isAllowedClipartSrc,
} from "./page-model.ts";

/** The yore-window handle as this app uses it. `DocWin` is the document-window
 *  layer's own typed shape — Decision 6 is explicit that `_history`/`_revert`
 *  are CONSUMED from there, never re-declared locally (a local copy silently
 *  drifts from what `js/document-window.ts` actually calls). */
export interface PageWin extends DocWin {
  setTitle: (label: string) => void;
}

// Structural slices of the collab seam (share.ts).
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

/** Page's sanitize policy — the declarative form of what `sanitizeFragment` /
 *  `sanitizeBody` did inline, built from `page-model.ts`'s pure predicates.
 *  Passed ONCE to `attachRichText`, so `setHtml`, every insert and the paste
 *  verdict all sanitize through it without Page naming it again. */
const PAGE_POLICY: HtmlPolicy = {
  dropTags: ["script", "iframe", "object", "embed", "link", "meta", "style"],
  dropAttrPrefixes: ["on"],
  urlAttrs: ["href", "src"],
  allowUrl(attr, url) {
    if (/^\s*javascript:/i.test(url)) return false;
    // Only href gets the protocol allowlist; a src that survives dropElement
    // below is already a bundled/inline clipart image.
    return attr !== "href" || sanitizeLinkUrl(url) != null;
  },
  dropElement(tagName, attr) {
    // An <img> whose src isn't allowed clipart is REMOVED, not merely
    // stripped — the editor never inserts arbitrary remote images, so
    // anything else came from a hostile paste or peer.
    return tagName === "IMG" && !isAllowedClipartSrc(attr("src"));
  },
};

/** The embed recognizer — EXACTLY the selector the old click handler matched
 *  (`closest("svg.fancytext, img.clipart")`). Recognizing the markers a
 *  document already carries is what keeps pre-port files working; nothing
 *  here writes a marker (design doc, "Embeds are RECOGNIZED, never
 *  re-marked"). */
const PAGE_EMBEDS = [
  { selector: "svg.fancytext", kind: "fancytext" },
  { selector: "img.clipart", kind: "clipart" },
] as const;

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
  surface: RichTextSurface | null;
  history: PageHistory | null;
  saveTimer: ReturnType<typeof setTimeout> | null;
  writable: boolean;
  isPeer: boolean;
  shareMod: PageShareModule | null;
  shareInfo: PageShareInfo | null;
  unfollow: (() => void) | null;
  // Consumed by share.ts / find.ts / float.ts:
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
  setColor(value: string): void;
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

// The rich-text CONTENT sheet, adopted into the window's shadow root by the
// surface. It is the same sheet page-window.ts carried, minus the find-panel
// and float-popover chrome (those are toolkit widgets now) and with the find
// highlight rules re-keyed to the platform's own hit classes — the surface
// owns the paint, so it owns the class names.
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
.write-editor span.${HIT_CLASS} { background: rgb(var(--c-accent) / 0.25); border-radius: 1px; }
.write-editor span.${HIT_CLASS}.${HIT_ACTIVE_CLASS} { background: rgb(var(--c-accent) / 0.5); color: rgb(var(--c-fg)); }
svg.fancytext { margin: 0 2px; max-width: 100%; }
svg.fancytext.selected { outline: 2px dashed rgb(var(--c-accent)); outline-offset: 2px; border-radius: 2px; }
img.clipart { display: inline-block; vertical-align: middle; max-width: 160px; max-height: 120px; margin: 0 2px; }
img.clipart.selected { outline: 2px dashed rgb(var(--c-accent)); outline-offset: 2px; border-radius: 2px; }
@media print {
  :host(.printing) yore-statusbar,
  :host(.printing) [role="search"],
  :host(.printing) [role="status"] { display: none !important; }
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

const attrEsc = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function createPageDriver(entry: PageEntry): PageDriver {
  const view = entry.view;
  // `attachPlatform` is the typed counterpart to `.hostEl()`: the widget hands
  // its own node to the platform capability and gives back the capability's
  // surface — this file never holds an element of any kind.
  const surface = view.editorHost.attachPlatform((el) =>
    attachRichText(el, {
      className: "write-editor",
      contentCss: CONTENT_CSS,
      policy: PAGE_POLICY,
      embeds: PAGE_EMBEDS,
      spellcheck: false,
    }),
  );
  entry.surface = surface;

  // ── persistence + status ────────────────────────────────────────────────
  function updateStatus(): void {
    // The RENDERED text, exactly as `editor.innerText` was — NOT the offset
    // space (which inserts a newline per block boundary).
    const { words, chars } = countDoc(surface.plainText());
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
    surface.setHtml(body);
  }

  function flushSave(): Promise<unknown> | void {
    if (entry.saveTimer) {
      clearTimeout(entry.saveTimer);
      entry.saveTimer = null;
    }
    if (!entry.id || entry.writable === false) return;
    return writeById(entry.id, { type: "page", creator: "page", body: surface.getHtml() }).catch(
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

  // ── formatting ────────────────────────────────────────────────────────────
  function exec(cmd: string): void {
    surface.format(cmd);
    refreshActiveState();
  }
  const formatBlock = (tag: string) => surface.format("formatBlock", "<" + tag + ">");
  const fontName = (name: string) => surface.format("fontName", name);
  const fontSize = (size: string) => surface.format("fontSize", size);
  const setColor = (value: string) => surface.format("foreColor", value);

  function refreshActiveState(): void {
    const { active, block } = surface.formatState(STATE_CMDS);
    view.setActiveCmds(active);
    view.setBlockStyle(!block || block === "DIV" ? "P" : block);
  }

  // ── inserts (FancyText / Clipart / links) ────────────────────────────────
  async function insertFancyText(): Promise<void> {
    const saved = surface.selection();
    const { openFancyTextPicker, renderFancyTextMarkup } = await import("../../fancytext.ts");
    const result = await openFancyTextPicker({ initialText: "", initialStyle: null });
    if (!result) {
      surface.focus();
      return;
    }
    const markup = renderFancyTextMarkup(result.text, result.styleId);
    if (!markup) return;
    surface.focus();
    surface.insertInline(markup, saved ?? undefined);
    scheduleSave();
    updateStatus();
  }

  async function insertClipart(): Promise<void> {
    const saved = surface.selection();
    const { openClipartPicker } = await import("../../clipart.ts");
    const result = await openClipartPicker();
    if (!result) {
      surface.focus();
      return;
    }
    const markup =
      `<img src="${attrEsc(result.dataUrl)}" alt="${attrEsc(result.title)}"` +
      ` class="clipart" data-clipart-id="${attrEsc(result.id)}">`;
    surface.focus();
    surface.insertInline(markup, saved ?? undefined);
    scheduleSave();
    updateStatus();
  }

  async function openLink(): Promise<void> {
    const saved = surface.selection();
    const anchor = saved ? surface.linkAt(saved.from) : null;
    const selectionText = surface.selectedText();

    // Toolkit widgets — the classic `.write-link-*` classes were never
    // actually styled by any stylesheet (dead CSS; the plain <label>/<input>/
    // <button> markup rendered entirely off the adopted base sheet), so the
    // bare toolkit widget defaults reproduce exactly what painted.
    const wrap = new Box();
    const field = (labelText: string, type: string, value: string, ph: string) => {
      const row = new Box().mB(8);
      row.child(new FieldLabel(labelText).flexCol().mB(2));
      const input = new Input({ bare: true }).w("100%").boxBorder().type(type);
      input.value(value);
      input.placeholder(ph);
      row.child(input);
      wrap.child(row);
      return input;
    };
    const textInput = field("Text", "text", anchor ? anchor.text : selectionText, "Link text");
    const urlInput = field("URL", "url", anchor?.href || "", "https://…");

    // "Remove link" stays a BODY button, exactly where it painted before. It
    // used to accept the dialog by `document.querySelector`-ing the primary
    // button and clicking it — a global reach into the dialog's own chrome
    // that a DOM-free program cannot do and should not want to. `customDialog`
    // exposes `.primary.accept()` on the promise it returns for precisely this.
    let removeRequested = false;
    const pending = customDialog({ title: anchor ? "Edit Link" : "Insert Link", body: wrap });
    if (anchor) {
      wrap.child(
        new Button("Remove link").minW(0).onClick(() => {
          removeRequested = true;
          pending.primary.accept();
        }),
      );
    }

    const ok = await pending;
    if (!ok) {
      surface.focus();
      return;
    }
    // No selection → END of the document, which is where the classic
    // `insertNodeAtRange` fallback put it (`selectNodeContents(editor)` +
    // `collapse(false)`). A `{ from: 0 }` fallback would silently retarget the
    // link to the START of the document — a behavior change, not a port.
    const end = surface.length();
    // When the dialog was opened ON an existing link, address THAT anchor by
    // its own span rather than by the caret offset: the caret may sit on the
    // anchor's trailing boundary, an offset the map shares with the next leaf,
    // and re-deriving the anchor from it would miss (edit/remove would then
    // silently insert instead). The classic code held a live Range for the
    // same reason.
    const range = anchor ? { from: anchor.from, to: anchor.to } : (saved ?? { from: end, to: end });
    if (anchor && removeRequested) {
      surface.setLink(range, { href: null });
      scheduleSave();
      return;
    }
    const url = sanitizeLinkUrl(urlInput.getValue());
    if (!url) {
      surface.focus();
      return;
    }
    const text = (textInput.getValue() || url).trim();
    surface.focus();
    if (saved) surface.select(saved);
    surface.setLink(range, { href: url, text });
    scheduleSave();
    updateStatus();
  }

  // ── find / print ─────────────────────────────────────────────────────────
  async function openFind(focusReplace = false): Promise<void> {
    const { openFind: open } = await import("./find.ts");
    open(entry, { focusReplace });
  }

  function print(): void {
    printDocument({
      host: surface.contentHost(),
      docCss: PRINT_DOC_CSS,
      styleId: PRINT_STYLE_ID,
      docClass: "write-printing",
      printingClass: "printing",
    });
  }

  // ── writability ───────────────────────────────────────────────────────────
  function applyWritability(): void {
    const writable = isWritablePath(entry.path!);
    entry.writable = writable;
    surface.setEditable(writable);
    view.setBanner(writable ? null : "Read only — this file lives on another machine.");
  }

  // Push buffer text onto the awareness bus for Butler (debounced with status).
  let awarenessTimer: ReturnType<typeof setTimeout> | null = null;
  function publishAwareness(): void {
    if (awarenessTimer) clearTimeout(awarenessTimer);
    awarenessTimer = setTimeout(() => {
      awarenessTimer = null;
      setDocumentContext({
        appId: "page",
        path: entry.path,
        title: pathLabel(entry.path) || "Page",
        dirty: !!entry.win._documentEdited,
        text: surface.plainText(),
        selection: surface.selectedText() || null,
      });
    }, 250);
  }

  // ── surface events ────────────────────────────────────────────────────────
  surface.onInput(() => {
    markDocumentEdited(entry.win);
    scheduleSave();
    updateStatus();
    publishAwareness();
  });
  surface.onBlur(() => flushSave());

  surface.onKeys((k) => {
    // Undo/redo first, and NEVER consumed when the history stack is disabled
    // (a live share) — historyKeydown returns false and the browser's own
    // contenteditable undo takes over, exactly as before.
    if (historyKeydown(entry.history!, k)) return;
    if (k.key === "Backspace" || k.key === "Delete") {
      const selected = surface.selectedEmbed();
      if (selected) {
        k.preventDefault();
        surface.removeEmbed(selected.id);
        scheduleSave();
        updateStatus();
        void import("./float.ts").then((m) => m.hideFloatPopover(entry));
        return;
      }
    }
    if (!(k.meta || k.ctrl)) return;
    if (k.key === "f" || k.key === "F") {
      k.preventDefault();
      void openFind(false);
    } else if (k.key === "h" || k.key === "H") {
      k.preventDefault();
      void openFind(true);
    }
  });

  surface.onPaste((sample) => {
    if (entry.writable === false) return "default";
    if (sample.shift) {
      // Plain-text paste. `insertText` goes through execCommand, so it fires
      // `input` and the handler above does the save/status/dirty work.
      return { insertText: sample.text };
    }
    if (!sample.html) return "default";
    // Sanitized markup insert is Range surgery — it does NOT fire `input`, so
    // schedule the save/status the way the old paste handler did explicitly.
    // (It also did not call markDocumentEdited; that stays as it was.)
    queueMicrotask(() => {
      scheduleSave();
      updateStatus();
    });
    return { insertHtml: sample.html };
  });

  surface.onSelectionChange(() => refreshActiveState());

  // Registered BEFORE onEmbedClick: a consumed link click stops the embed
  // handler from also running, reproducing the single click handler's early
  // `return` after dispatching an internal URL.
  surface.onLinkClick((href) => {
    const parsed = parseSchemeUrl(href);
    if (!parsed || !hasScheme(parsed.scheme)) return false;
    void dispatchUrl(href);
    return true;
  });

  surface.onEmbedClick(async (e) => {
    if (e?.double) {
      if (e.kind !== "fancytext") return;
      const { openFancyTextPicker, renderFancyTextMarkup } = await import("../../fancytext.ts");
      const result = await openFancyTextPicker({
        initialText: surface.embedAttr(e.id, "data-text") || "",
        initialStyle: (Number(surface.embedAttr(e.id, "data-style")) || null) as null,
      });
      if (!result) {
        surface.focus();
        return;
      }
      const markup = renderFancyTextMarkup(result.text, result.styleId);
      if (!markup) return;
      const replaced = surface.replaceEmbed(e.id, markup);
      if (replaced) surface.setEmbedSelected(replaced);
      scheduleSave();
      updateStatus();
      return;
    }
    if (e) {
      surface.setEmbedSelected(e.id);
      const { showFloatPopover } = await import("./float.ts");
      showFloatPopover(entry, e.id);
    } else {
      surface.setEmbedSelected(null);
      const { hideFloatPopover } = await import("./float.ts");
      hideFloatPopover(entry);
    }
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
  entry.collabRead = () => surface.getHtml();
  entry.collabWrite = (html: string) => {
    surface.setHtml(html);
    updateStatus();
  };

  entry.history = createHistory({
    snapshot: () => surface.getHtml(),
    restore: (html: string) => {
      surface.setHtml(html);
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
      surface.setEditable(false);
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
    setColor,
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
    focus: () => surface.focus(),
    applyWritability,
    syncHistory: () => entry.history?.sync(),
  };
  return driver;
}
