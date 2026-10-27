import { pageEditorHistory } from "./editor-history.ts";
// Page's editing controller — the DOM-free successor to page-window.ts
// (#627 Phase 5 stage 2, ticket #862). Everything that used to be a
// contenteditable, an `execCommand`, a `Range`, a `DOMParser` sanitizer, a
// `ClipboardEvent` or a `window.print()` now goes through
// the retained `RichTextEditor` — so this file names no DOM type, reads no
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

import { createPagePersistence } from "./persistence.ts";
import { checkpointPageDocument, loadPageDocument } from "./document-storage.ts";
import { encodeRichTextDocument, richTextDocumentPolicy } from "../../sdk/gui/rich-text-codec.ts";
import { receivePagePeerSnapshot, receivePagePeerStructuralSnapshot } from "./peer-snapshot.ts";
import type { PagePeerSnapshot } from "./share-binding.ts";
import { YoreError } from "../../sdk/std/errors.ts";
import { createHistory, type HistoryLabel } from "../../sdk/lib/history.ts";
import { markDocumentEdited, type DocWin } from "../../sdk/system/documents.ts";
import { DOC_TEXT_CAP, setDocumentContext } from "../../sdk/system/awareness.ts";
import { readById, writeById, isWritablePath, readBlob } from "../../sdk/system/files.ts";
import { parseSchemeUrl, hasScheme, dispatchUrl, fromExternalLink } from "../../sdk/system/urls.ts";
import { customDialog } from "../../sdk/system/dialog.ts";
import { notify } from "../../sdk/system/notify.ts";
import { readSystemClipboard } from "../../sdk/system/clipboard.ts";
import { openContextMenu } from "../../sdk/gui/menu.ts";
import {
  Menu,
  Box,
  Button,
  type Color,
  Input,
  type RichTextContextMenuRequest,
  type RichTextEditor,
  type RichTextFormatCommand,
  type RichTextRange,
  Text,
} from "../../sdk/gui/toolkit.ts";
import type { PageViewHandle } from "./view.ts";
import { createWindowInstanceKey } from "../../sdk/system/windows/internal/window-instance.ts";
import { isWindowDocumentEdited } from "../../sdk/system/windows/internal/window-policy-state.ts";
import {
  SAVE_DEBOUNCE_MS,
  countDoc,
  pageCountDeleted,
  pageCountInserted,
  pageCountSnapshot,
  type PageCountSnapshot,
  dropLabel,
  dropMarkup,
  PICTURE_MAX_BYTES,
  pageFormatLabel,
  pageInputLabel,
  pathLabel,
  readTimeLabel,
  sanitizeLinkUrl as modelSanitizeLinkUrl,
} from "./page-model.ts";
import { colorPaint } from "../../sdk/gui/canvas-surface.ts";
import { environmentOf } from "../../sdk/gui/environment.ts";

/** The yore-window handle as this app uses it. `DocWin` is the document-window
 *  layer's own typed shape — document history/version policy is installed by
 *  the owning lifecycle, never re-declared locally. */
export interface PageWin extends DocWin {}

// Structural slices of the collab seam (share.ts).
export interface PageShareModule {
  isSharing(entry: PageEntry): boolean;
  stopSharing(entry: PageEntry): unknown;
  pushLocal(entry: PageEntry): Promise<void>;
}
export interface PageShareInfo {
  open(): void;
  toggle(): void;
  update(s: unknown): void;
  close(): void;
}
export type PageHistory = Pick<
  ReturnType<typeof createHistory>,
  "isEnabled" | "canUndo" | "canRedo" | "timeline" | "subscribe"
> & {
  undo(): unknown;
  redo(): unknown;
  jumpTo(position: number): unknown;
  commit?: ReturnType<typeof createHistory>["commit"];
  labelNext?: ReturnType<typeof createHistory>["labelNext"];
  sync?: ReturnType<typeof createHistory>["sync"];
  changed?: () => void;
};

// The execCommand states the toolbar reflects (must mirror view.ts's cmd sets).
const STATE_CMDS: readonly RichTextFormatCommand[] = [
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
  surface: RichTextEditor | null;
  history: PageHistory | null;
  saveTimer: ReturnType<typeof setTimeout> | null;
  writable: boolean;
  isPeer: boolean;
  shareMod: PageShareModule | null;
  shareInfo: PageShareInfo | null;
  unfollow: (() => void) | null;
  // Consumed by share.ts / find.ts / float.ts:
  collabRead: () => string;
  collabCheckpoint: () => Promise<string>;
  collabCheckpointDocument: () => Promise<PagePeerSnapshot>;
  collabWrite: (html: string) => Promise<void>;
  collabWriteTree?: (snapshot: PagePeerSnapshot) => Promise<void>;
  collabWriteStructuralTree?: (snapshot: PagePeerSnapshot) => Promise<void>;
  scheduleSaveOnFind?: (label?: string) => void;
  scheduleSaveOnFloat?: () => void;
}

export const pageWindowInstanceKey = createWindowInstanceKey<PageEntry>("page");

export interface PageDriver {
  ready: Promise<void>;
  exec(cmd: RichTextFormatCommand): void;
  formatBlock(tag: string): void;
  fontName(name: string): void;
  fontSize(size: string): void;
  /** Capture the editor selection before the color popover steals focus. */
  beginColor(): void;
  setColor(color: Color): void;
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
  cancelPendingUi(): void;
  applyWritability(): void;
  syncHistory(): void;
}

const EMBED_DELETE_LABELS = {
  clipart: "Delete Clipart",
  fancytext: "Delete Fancy Text",
  picture: "Delete Picture",
} as const;

const STATUS_INCREMENTAL_THRESHOLD = 100_000;
const AWARENESS_SELECTION_LIMIT = 2_000;

const attrEsc = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function createPageDriver(entry: PageEntry, initial?: string): PageDriver {
  const view = entry.view;
  const customLinkAllowed = (raw: string): boolean => {
    const parsed = parseSchemeUrl(raw);
    return !!parsed && hasScheme(parsed.scheme);
  };
  const sanitizeLinkUrl = (raw: string): string | null =>
    modelSanitizeLinkUrl(raw, customLinkAllowed);
  const surface = view.editor.onCustomLinkPolicy(customLinkAllowed);
  const documentPolicy = richTextDocumentPolicy(customLinkAllowed);
  entry.surface = surface;
  let retired = false;
  const retiredError = new YoreError("Page editing owner retired", "EDITOR_RETIRED");
  let awarenessTimer: ReturnType<typeof setTimeout> | null = null;
  function cancelPendingUi(): void {
    if (entry.saveTimer) clearTimeout(entry.saveTimer);
    entry.saveTimer = null;
    if (awarenessTimer) clearTimeout(awarenessTimer);
    awarenessTimer = null;
  }
  surface.own(() => {
    retired = true;
    cancelPendingUi();
  });
  const active = () => !retired && !entry.win.isClosed();

  // ── persistence + status ────────────────────────────────────────────────
  let statusCount: PageCountSnapshot | null = null;
  function updateStatus(sample?: {
    readonly inputType: string;
    readonly data: string | null;
  }): void {
    // The RENDERED text, exactly as `editor.innerText` was — NOT the offset
    // space (which inserts a newline per block boundary).
    if (!sample) statusCount = null;
    let counts: { words: number; chars: number };
    if (sample && statusCount) {
      const next = surface.getText();
      const selection = surface.selection();
      const caret = selection?.from === selection?.to ? (selection?.from ?? null) : null;
      statusCount =
        sample.inputType === "insertText"
          ? pageCountInserted(statusCount, next, sample.data, caret)
          : pageCountDeleted(statusCount, next, sample.inputType, caret);
    }
    if (statusCount) counts = statusCount;
    else {
      const rendered = surface.plainText();
      statusCount =
        rendered.length >= STATUS_INCREMENTAL_THRESHOLD
          ? pageCountSnapshot(rendered, surface.getText())
          : null;
      counts = statusCount ?? countDoc(rendered);
    }
    const { words, chars } = counts;
    view.setStatus({ words, chars, readTime: readTimeLabel(words), path: entry.path || "" });
  }

  let loaded = false;
  const persistence = createPagePersistence((body) =>
    writeById(entry.id!, { type: "page", creator: "page", body }, { window: entry.win }),
  );

  async function loadInto(): Promise<void> {
    await persistence.settled();
    if (retired) throw retiredError;
    const rec = await readById(entry.id!);
    if (!rec || typeof rec.body !== "string")
      throw new YoreError(`Page content unavailable: ${entry.path ?? entry.id}`, "ENOENT");
    if (retired) throw retiredError;
    const admitted = await loadPageDocument(rec.body, surface, documentPolicy);
    if (!active()) throw retiredError;
    persistence.loaded(admitted);
    loaded = true;
  }

  function flushSave(): Promise<void> {
    if (entry.saveTimer) {
      clearTimeout(entry.saveTimer);
      entry.saveTimer = null;
    }
    // A failed initial read cannot turn the empty editor into a write. Closed
    // draft windows may already have had their records deleted by close policy.
    if (
      retired ||
      !loaded ||
      entry.win.isClosed() ||
      !entry.id ||
      entry.writable === false ||
      entry.isPeer
    )
      return persistence.settled();
    return persistence.save(checkpointPageDocument(surface, documentPolicy));
  }

  function saveInBackground(): void {
    void flushSave().catch((err: unknown) => {
      console.error("[page] save failed:", err);
      const readonly = !!err && typeof err === "object" && "code" in err && err.code === "EROFS";
      notify(
        readonly
          ? `"${entry.path}" is read-only — changes not saved.`
          : `Could not save "${entry.path}".`,
        { title: "Page", timeout: 5000 },
      );
    });
  }

  // `label` names the history step this change records (the History panel).
  function scheduleSave(label?: HistoryLabel): void {
    if (!active()) return;
    if (entry.shareMod?.isSharing(entry)) entry.shareMod.pushLocal(entry);
    entry.history?.commit?.(label);
    entry.history?.changed?.();
    if (entry.saveTimer) clearTimeout(entry.saveTimer);
    entry.saveTimer = setTimeout(saveInBackground, SAVE_DEBOUNCE_MS);
  }

  // ── formatting ────────────────────────────────────────────────────────────
  // Formatting reaches the save funnel through the editor's own input event;
  // name the step here in case that event carries no recognisable type.
  const nameNext = (command: string) => entry.history?.labelNext?.(pageFormatLabel(command));
  function exec(cmd: RichTextFormatCommand): void {
    if (cmd !== "undo" && cmd !== "redo") nameNext(cmd);
    surface.format(cmd);
    refreshActiveState();
  }
  const formatBlock = (tag: string) => {
    nameNext("formatBlock");
    surface.format("formatBlock", "<" + tag + ">");
  };
  const fontName = (name: string) => {
    nameNext("fontName");
    surface.format("fontName", name);
  };
  const fontSize = (size: string) => {
    nameNext("fontSize");
    surface.format("fontSize", size);
  };
  // The color popover is a focusable body-mounted panel, so opening it moves
  // focus out of the contenteditable — which is exactly how a browser drops
  // the selection `foreColor` needs. Save the range as the popover opens and
  // put it back before the command, the same save/restore the FancyText,
  // Clipart and Link inserts below already do.
  let colorRange: RichTextRange | null = null;
  const beginColor = () => {
    colorRange = surface.selection();
  };
  // A theme colour or a light/dark pair stays live in the document, so the
  // text follows the accent and the mode (HTML export resolves it).
  const setColor = (color: Color) => {
    surface.focus();
    if (colorRange) surface.select(colorRange);
    nameNext("foreColor");
    surface.textColor(colorPaint(color));
  };

  function refreshActiveState(): void {
    const { active, block } = surface.formatState(STATE_CMDS);
    view.setActiveCmds(new Set(active));
    view.setBlockStyle(!block || block === "DIV" ? "P" : block);
  }

  // ── inserts (FancyText / Clipart / links) ────────────────────────────────
  async function insertObject(
    markup: string,
    saved: RichTextRange | null,
    original: string,
    label: string,
  ): Promise<void> {
    if (surface.getHtml() !== original) {
      notify(
        "The document changed while the picker was open. Select the insertion location again.",
        { title: "Page", timeout: 5000 },
      );
      return;
    }
    try {
      await surface.insertInline(markup, saved ?? undefined);
      if (!active()) return;
      markDocumentEdited(entry.win);
      scheduleSave(label);
      updateStatus();
    } catch (error) {
      console.error("[page] object insertion failed:", error);
      notify("Could not insert the object.", { title: "Page", timeout: 5000 });
    }
  }

  async function insertFancyText(): Promise<void> {
    const original = surface.getHtml();
    const saved = surface.selection();
    const { openFancyTextPicker, renderFancyTextMarkup } =
      await import("../../sdk/lib/fancytext.ts");
    if (!active()) return;
    const result = await openFancyTextPicker({ initialText: "", initialStyle: null }, entry.win);
    if (!active()) return;
    if (!result) {
      surface.focus();
      return;
    }
    const markup = renderFancyTextMarkup(result.text, result.styleId);
    if (!markup) return;
    surface.focus();
    await insertObject(markup, saved, original, "Insert Fancy Text");
  }

  async function insertClipart(): Promise<void> {
    const original = surface.getHtml();
    const saved = surface.selection();
    const { openClipartPicker } = await import("../../sdk/lib/clipart.ts");
    if (!active()) return;
    const result = await openClipartPicker(entry.win);
    if (!active()) return;
    if (!result) {
      surface.focus();
      return;
    }
    const markup =
      `<img src="${attrEsc(result.dataUrl)}" alt="${attrEsc(result.title)}"` +
      ` class="clipart" data-clipart-id="${attrEsc(result.id)}">`;
    surface.focus();
    await insertObject(markup, saved, original, "Insert Clipart");
  }

  // ── dropped files (Filer, the desktop, another app's file drag) ─────────
  // An image becomes a picture — its bytes in the document, so the page
  // keeps it wherever it goes — and any other file a link Filer opens.
  async function dropFiles(paths: readonly string[], x: number, y: number): Promise<void> {
    if (!surface.isEditable()) return;
    const original = surface.getHtml();
    const at = surface.offsetAt(x, y);
    const range = at === null ? (surface.selection() ?? undefined) : { from: at, to: at };
    const dropped: { kind: "picture" | "link"; markup: string }[] = [];
    for (const path of paths) {
      let bytes: Uint8Array | null = null;
      try {
        const blob = await readBlob(path);
        if (blob.size <= PICTURE_MAX_BYTES) bytes = new Uint8Array(await blob.arrayBuffer());
      } catch {
        // A folder or an unreadable file is linked by name.
      }
      dropped.push(dropMarkup({ path, bytes }));
    }
    if (!active() || !dropped.length) return;
    surface.focus();
    await insertObject(
      dropped.map((item) => item.markup).join(" "),
      range ?? null,
      original,
      dropLabel(dropped.map((item) => item.kind)),
    );
  }
  surface
    .allowDrop()
    .dropFilter("files")
    .onDrop((e) => void dropFiles(e.paths, e.x, e.y));

  async function openLink(): Promise<void> {
    const original = surface.getHtml();
    const saved = surface.selection();
    const anchor = saved ? surface.linkAt(saved.from) : null;
    const selectionText = surface.selectedText();

    // Toolkit widgets — the classic `.write-link-*` classes were never
    // actually styled by any stylesheet (dead CSS; the plain <label>/<input>/
    // <button> markup rendered entirely off the adopted base sheet), so the
    // bare toolkit widget defaults reproduce exactly what painted.
    const wrap = new Box();
    const field = (labelText: string, type: "text" | "url", value: string, ph: string) => {
      const row = new Box().mB(8);
      row.child(new Text(labelText).style("caption").flexCol().mB(2));
      const input = new Input({ bare: true }).wFull().type(type);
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
    const pending = customDialog({
      parent: entry.win,
      title: anchor ? "Edit Link" : "Insert Link",
      body: wrap,
    });
    if (anchor) {
      wrap.child(
        new Button()
          .text("Remove link")
          .minW(0)
          .onClick(() => {
            removeRequested = true;
            pending.accept();
          }),
      );
    }

    const ok = await pending.result();
    if (!active()) return;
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
    if (surface.getHtml() !== original) {
      notify("The document changed while the link dialog was open. Select the link again.", {
        title: "Page",
        timeout: 5000,
      });
      return;
    }
    const applyLink = async (link: { href: string | null; text?: string }, label: string) => {
      try {
        await surface.setLink(range, link.href, link.text);
        if (!active()) return;
        scheduleSave(label);
        updateStatus();
      } catch (error) {
        console.error("[page] link edit failed:", error);
        if (active()) notify("Could not update the link.", { title: "Page", timeout: 5000 });
      }
    };
    if (anchor && removeRequested) {
      await applyLink({ href: null }, "Remove Link");
      return;
    }
    const url = sanitizeLinkUrl(urlInput.getValue());
    if (!url) {
      surface.focus();
      return;
    }
    const text = (textInput.getValue() || url).trim();
    surface.focus();
    await applyLink({ href: url, text }, "Link");
  }

  // ── find / print ─────────────────────────────────────────────────────────
  async function openFind(focusReplace = false): Promise<void> {
    const { openFind: open } = await import("./find.ts");
    if (!active()) return;
    open(entry, { focusReplace });
  }

  function print(): void {
    surface.print({ margin: "normal" });
  }

  // ── writability ───────────────────────────────────────────────────────────
  function applyWritability(): void {
    const writable = isWritablePath(entry.path!);
    entry.writable = writable;
    surface.setEditable(writable);
    view.setBanner(writable ? null : "Read only — this file lives on another machine.");
  }

  // Push buffer text onto the awareness bus for Butler (debounced with status).
  function publishAwareness(): void {
    if (!active()) return;
    if (awarenessTimer) clearTimeout(awarenessTimer);
    awarenessTimer = setTimeout(() => {
      awarenessTimer = null;
      const large = surface.length() > DOC_TEXT_CAP;
      const selection = surface.selection();
      const largeSelection =
        !!selection && selection.to - selection.from > AWARENESS_SELECTION_LIMIT;
      const offsetText = large || largeSelection ? surface.getText() : "";
      setDocumentContext({
        appId: "page",
        path: entry.path,
        title: pathLabel(entry.path) || "Page",
        dirty: isWindowDocumentEdited(entry.win),
        text: large ? offsetText.slice(0, DOC_TEXT_CAP + 1) : surface.plainText(),
        selection:
          selection && largeSelection
            ? offsetText.slice(selection.from, selection.from + AWARENESS_SELECTION_LIMIT + 1)
            : surface.selectedText() || null,
      });
    }, 250);
  }

  // ── surface events ────────────────────────────────────────────────────────
  surface.onError((error) => {
    if (!active()) return;
    console.error("[page] editing failed:", error);
    notify("Could not apply the editor operation.", { title: "Page", timeout: 5000 });
  });
  surface.onInput((sample) => {
    markDocumentEdited(entry.win);
    scheduleSave(pageInputLabel(sample.inputType) ?? undefined);
    updateStatus(sample);
    refreshActiveState();
    publishAwareness();
  });
  surface.onBlur(saveInBackground);

  surface.onKeys((k) => {
    // Undo/redo first, and NEVER consumed when the history stack is disabled
    // (a live share) — historyKeydown returns false and the browser's own
    // contenteditable undo takes over, exactly as before.
    const key = k.key.toLowerCase();
    const modified = k.modifiers.ctrl || k.modifiers.meta;
    if (modified && (key === "z" || key === "y") && entry.history?.isEnabled()) {
      undoRedo(key === "y" || (key === "z" && k.modifiers.shift) ? "redo" : "undo");
      return { type: "prevent-default" };
    }
    if (k.key === "Backspace" || k.key === "Delete") {
      const selected = surface.selectedEmbed();
      if (selected) {
        void surface
          .removeEmbed(selected.id)
          .then(async () => {
            if (!active()) return;
            markDocumentEdited(entry.win);
            scheduleSave(EMBED_DELETE_LABELS[selected.kind]);
            updateStatus();
            const floats = await import("./float.ts");
            if (active()) floats.hideFloatPopover(entry);
          })
          .catch((error: unknown) => {
            console.error("[page] object deletion failed:", error);
            notify("Could not delete the object.", { title: "Page", timeout: 5000 });
          });
        return { type: "prevent-default" };
      }
    }
    if (!modified) return;
    if (k.key === "f" || k.key === "F") {
      void openFind(false);
      return { type: "prevent-default" };
    } else if (k.key === "h" || k.key === "H") {
      void openFind(true);
      return { type: "prevent-default" };
    } else if (k.key === "p" || k.key === "P") {
      print();
      return { type: "prevent-default" };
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
      if (!active()) return;
      scheduleSave("Paste");
      updateStatus();
    });
    return { insertHtml: sample.html };
  });

  surface.onSelectionChange(() => refreshActiveState());

  // ── context menu ──────────────────────────────────────────────────────────
  // The Ctrl/⌘ keys stay the primary route; the menu calls the same paths.
  // Undo/redo: the document history, or the editor's own stack while a live
  // share disables ours (the keyboard path's rule).
  function undoRedo(kind: "undo" | "redo"): void {
    if (entry.history?.isEnabled()) {
      if (kind === "undo") entry.history.undo();
      else entry.history.redo();
    } else surface.format(kind);
  }

  // Menu Paste cannot ask the browser to paste (`execCommand("paste")` is
  // refused to pages), so it reads the system clipboard's TEXT — Ctrl/⌘+V
  // keeps the rich, sanitized paste. A pasted web link to an internal URL
  // comes back as the internal URL, as the document paste handler does.
  async function pasteText(at: RichTextRange, source: string): Promise<void> {
    try {
      const raw = await readSystemClipboard();
      if (!active()) return;
      if (surface.getHtml() !== source) {
        notify("The document changed while paste was pending. Select the paste location again.", {
          title: "Page",
          timeout: 5000,
        });
        return;
      }
      if (!raw) {
        notify("Nothing to paste, or the clipboard is not available to Page.", {
          title: "Page",
          timeout: 4000,
        });
        return;
      }
      const text = fromExternalLink(raw.trim()) ?? raw;
      surface.focus();
      await surface.pasteText(at, text);
      if (!active()) return;
      markDocumentEdited(entry.win);
      scheduleSave("Paste");
      updateStatus();
    } catch (error) {
      console.error("[page] paste failed:", error);
      if (active()) notify("Could not paste into the document.", { title: "Page", timeout: 5000 });
    }
  }

  function contextMenu(request: RichTextContextMenuRequest): Menu {
    const source = surface.getHtml();
    const editable = request.editable && entry.writable !== false;
    const selection = request.selection;
    const hasText = !!selection && selection.from !== selection.to;
    const history = entry.history;
    const sharing = !history?.isEnabled();
    // Opening the menu takes focus from the editor, and with it the browser
    // selection; every command puts the request's selection back first.
    const run = (fn: () => unknown) => () => {
      surface.focus();
      if (selection) surface.select(selection);
      return fn();
    };
    const item = (label: string, icon: string | null, hint: string | null, enabled: boolean) =>
      new Menu(label).icon(icon).shortcutHint(hint).enabled(enabled);
    return new Menu().replaceItems([
      item("Undo", "undo", "Ctrl+Z", editable && (sharing || !!history?.canUndo())).onClick(
        run(() => undoRedo("undo")),
      ),
      item("Redo", "redo", "Ctrl+Y", editable && (sharing || !!history?.canRedo())).onClick(
        run(() => undoRedo("redo")),
      ),
      new Menu().separator(),
      item("Cut", "cut", "Ctrl+X", editable && hasText).onClick(run(() => surface.format("cut"))),
      item("Copy", "copy", "Ctrl+C", hasText).onClick(run(() => surface.format("copy"))),
      item("Paste", "clipboard", "Ctrl+V", editable && !!selection).onClick(() => {
        if (selection) return pasteText(selection, source);
      }),
      item("Select All", null, "Ctrl+A", true).onClick(() => {
        surface.focus();
        surface.select({ from: 0, to: surface.length() });
      }),
      new Menu().separator(),
      item("Bold", "bold-solid", "Ctrl+B", editable).onClick(run(() => exec("bold"))),
      item("Italic", "italics-solid", "Ctrl+I", editable).onClick(run(() => exec("italic"))),
      item(request.link ? "Edit Link…" : "Link…", "link", null, editable).onClick(
        run(() => openLink()),
      ),
    ]);
  }

  surface.onContextMenu((request) => {
    openContextMenu(request.x, request.y, contextMenu(request), environmentOf(surface));
  });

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
      const original = surface.getHtml();
      const { openFancyTextPicker, renderFancyTextMarkup } =
        await import("../../sdk/lib/fancytext.ts");
      if (!active()) return;
      const result = await openFancyTextPicker(
        {
          initialText: surface.embedAttr(e.id, "data-text") || "",
          initialStyle: (Number(surface.embedAttr(e.id, "data-style")) || null) as null,
        },
        entry.win,
      );
      if (!active()) return;
      if (!result) {
        surface.focus();
        return;
      }
      const markup = renderFancyTextMarkup(result.text, result.styleId);
      if (!markup) return;
      if (surface.getHtml() !== original) {
        notify("The document changed while the picker was open. Select the object again.", {
          title: "Page",
          timeout: 5000,
        });
        return;
      }
      try {
        const replaced = await surface.replaceEmbed(e.id, markup);
        if (!active() || !replaced) return;
        surface.setEmbedSelected(replaced);
        markDocumentEdited(entry.win);
        scheduleSave("Edit Fancy Text");
        updateStatus();
      } catch (error) {
        console.error("[page] object replacement failed:", error);
        notify("Could not replace the object.", { title: "Page", timeout: 5000 });
      }
      return;
    }
    if (e) {
      surface.setEmbedSelected(e.id);
      const { showFloatPopover } = await import("./float.ts");
      if (!active()) return;
      showFloatPopover(entry, e.id);
    } else {
      surface.setEmbedSelected(null);
      const { hideFloatPopover } = await import("./float.ts");
      if (!active()) return;
      hideFloatPopover(entry);
    }
  });

  // Save hooks the find/float helpers call after their own mutations.
  entry.scheduleSaveOnFind = (label) => {
    scheduleSave(label);
    updateStatus();
  };
  entry.scheduleSaveOnFloat = () => {
    markDocumentEdited(entry.win);
    scheduleSave("Wrap");
    updateStatus();
  };
  entry.collabRead = () => surface.getHtml();
  entry.collabCheckpoint = () => surface.checkpointHtml();
  entry.collabCheckpointDocument = async () => {
    const snapshot = await surface.checkpointDocument();
    return {
      html: snapshot.html,
      treeBody: encodeRichTextDocument(snapshot.tree, documentPolicy),
    };
  };
  entry.collabWrite = async (html: string) => {
    await surface.receiveHtml(html);
    if (!active()) throw retiredError;
    updateStatus();
  };
  entry.collabWriteTree = async (snapshot: PagePeerSnapshot) => {
    await receivePagePeerSnapshot(snapshot, documentPolicy, surface);
    if (!active()) throw retiredError;
    updateStatus();
  };
  entry.collabWriteStructuralTree = async (snapshot: PagePeerSnapshot) => {
    await receivePagePeerStructuralSnapshot(snapshot, documentPolicy, surface);
    if (!active()) throw retiredError;
    updateStatus();
  };

  const ready = (async () => {
    if (!entry.isPeer) {
      if (initial === undefined) await loadInto();
      else {
        const admitted = await loadPageDocument(initial, surface, documentPolicy);
        if (!active()) throw retiredError;
        persistence.loaded(admitted);
        loaded = true;
      }
    } else {
      surface.setEditable(false);
      await surface.checkpointHtml();
      if (!active()) throw retiredError;
    }
    entry.history = surface.history()
      ? pageEditorHistory(
          surface,
          () => !entry.shareMod?.isSharing(entry),
          (error) => {
            console.error("[page] history failed:", error);
            notify("Could not apply document history.", { title: "Page", timeout: 5000 });
          },
        )
      : createHistory({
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
    applyWritability();
    updateStatus();
    refreshActiveState();
    entry.history?.sync?.();
  })();

  const driver: PageDriver = {
    ready,
    exec,
    formatBlock,
    fontName,
    fontSize,
    beginColor,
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
      entry.history?.sync?.();
    },
    cancelPendingUi,
    focus: () => {
      if (!active()) return;
      surface.focus();
      refreshActiveState();
    },
    applyWritability,
    syncHistory: () => entry.history?.sync?.(),
  };
  return driver;
}
