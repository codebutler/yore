// Page — rich-text word processor. One window per open file path,
// keyed by VFS inode id (survives renames via followById). Saves are
// debounced like Notes; HTML body is stored verbatim in the VFS entry.
// (Class names on inserted-content rules — `svg.fancytext`, `img.clipart`,
// `span.write-find-hit` — survive: they tag user-generated DOM that the
// shadow-adopted editor sheet matches. Everything chrome-side — body,
// banner, toolbar dividers, statusbar, link dialog — is built from
// pc-ui widgets with inline `style: {}` per STYLE-CONVENTIONS.md.)
//
// Real-port to pc-ui: defineApp is singleton-only and doesn't fit a
// multi-instance document app, so Page drives mountWindow directly per
// file but builds each window's body declaratively via the pc-ui widget
// catalog (Box / Label / Icon / Toolbar / Statusbar). Reactive state
// (createMutable on the entry) drives the banner text, statusbar counts,
// toolbar [data-active] flags, font/block selects, and color picker. The
// contenteditable editor host, find.js panel insertion, float.js popover,
// and cb-share-status are imperative — their APIs are inherently DOM-
// mutation based — and wired through ref callbacks.

import { createMutable, createEffect } from "solid-js";
import {
  importCss,
  Statusbar,
  Box,
  Text,
  Label,
  Icon,
  Button,
  Color,
  Select,
  Toolbar,
  ShareStatus,
  styled,
} from "pc-ui";
import { render } from "../../lib/pc-ui-dom/renderer.js";
import { activeWin } from "../../lib/pc-ui-dom/active-win.js";
import { activeCss } from "../../lib/pc-ui-dom/active-emotion.js";
import { makeEmotionInstance } from "../../lib/pc-ui-dom/emotion-css.js";
import { injectGlobalCss } from "../../lib/pc-ui-dom/inject-global.js";

// pc-ui's body wrapper sheet (defineApp's default; multi-instance apps
// can't use defineApp, but they still want the same `.pcui-app-body`
// reset/flex column behavior since the body component uses it).
const appBodySheet = importCss(import.meta.url, "../../lib/pc-ui-styles/app-body.css");

// ── Editor-body sheet (constructable, adopted into the window shadow) ─
// These rules can't be inlined: they apply to user-generated HTML inside
// the contenteditable editor (h1/h2/h3, blockquote, pre, a, inserted
// fancytext + clipart elements, transient find-hit spans), to the shadow
// host during print, and to the printed editor body. Selectors stay
// bound to the `.write-editor` class the editor host carries so the
// shadow-internal sheet matches the inline-styled host.
const EDITOR_BODY_CSS = `
/* Empty-editor placeholder + read-only host paint. */
.write-editor:empty::before {
  content: 'Start typing…';
  color: rgb(var(--c-fg) / 0.45);
  pointer-events: none;
}
.write-editor[contenteditable="false"] {
  background: rgb(var(--c-accent) / 0.04);
  cursor: var(--cursor-default);
}

/* Block-style defaults inside the contenteditable editor. The editor
   inherits its font from inline styles on the .write-editor host;
   headings/quote/pre need extra visual weight or they look identical
   to a paragraph (and the user can't tell whether formatBlock applied). */
.write-editor h1 { font-size: 1.8em; margin: 0.5em 0 0.3em; font-weight: 700; }
.write-editor h2 { font-size: 1.45em; margin: 0.5em 0 0.3em; font-weight: 700; }
.write-editor h3 { font-size: 1.2em; margin: 0.5em 0 0.3em; font-weight: 700; }
.write-editor blockquote {
  margin: 0.5em 0 0.5em 0;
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
.write-editor a {
  color: rgb(var(--c-accent));
  text-decoration: underline;
  cursor: var(--cursor-pointer);
}

/* Highlight in the editor for find matches. The .active match is the
   one Replace will act on next, so it gets a stronger color. */
.write-editor span.write-find-hit {
  background: rgb(var(--c-accent) / 0.25);
  border-radius: 1px;
}
.write-editor span.write-find-hit.active {
  background: rgb(var(--c-accent) / 0.5);
  color: rgb(var(--c-fg));
}

/* FancyText selected state inside the editor — outline + draws attention
   without modifying layout. Backspace/Delete on a selected FancyText
   removes it (handled in index.js). */
svg.fancytext {
  margin: 0 2px;
  max-width: 100%;
}
svg.fancytext.selected {
  outline: 2px dashed rgb(var(--c-accent));
  outline-offset: 2px;
  border-radius: 2px;
}

/* Inserted clipart inherits paragraph baseline so it sits inline with
   surrounding text. Size cap keeps a giant SVG from blowing out the
   page. The .selected outline mirrors svg.fancytext.selected; the float
   popover commits to inline \`style\` so margins set there override
   the defaults below. */
img.clipart {
  display: inline-block;
  vertical-align: middle;
  max-width: 160px;
  max-height: 120px;
  margin: 0 2px;
}
img.clipart.selected {
  outline: 2px dashed rgb(var(--c-accent));
  outline-offset: 2px;
  border-radius: 2px;
}

/* Print stylesheet — shadow-internal half. This sheet is adopted into the
   window's shadow root, so it can only reach nodes INSIDE the shadow (the
   editor body + chrome). The light-DOM half — hiding other windows, the
   desktop and titlebar, and neutralizing the cb-window frame — lives in
   a document-level sheet injected by printEntry (the shadow host gets a
   \`.printing\` class so :host(.printing) below activates in step). */
@media print {
  :host(.printing) .write-toolbar,
  :host(.printing) .write-status,
  :host(.printing) .write-banner,
  :host(.printing) .write-find-panel {
    display: none !important;
  }
  :host(.printing) .write-body {
    display: block !important;
    background: #fff !important;
  }
  :host(.printing) .write-editor {
    position: static !important;
    width: auto !important;
    height: auto !important;
    max-height: none !important;
    overflow: visible !important;
    padding: 0 !important;
    background: #fff !important;
    color: #000 !important;
    font-size: 12pt;
    line-height: 1.5;
  }
  /* Keep links underlined and visible — useful for printed reference. */
  :host(.printing) .write-editor a {
    color: #000 !important;
    text-decoration: underline !important;
  }
}
`;

// Built lazily so headless `bun test` environments without CSSStyleSheet
// don't fail at module evaluation. The single per-app sheet is shared
// across every Page window — same dual-publish pattern emotion-instance
// uses (one parse, many adopters).
let _editorBodySheet = null;
function editorBodySheet() {
  if (_editorBodySheet) return _editorBodySheet;
  if (typeof CSSStyleSheet !== "function") return null;
  const sheet = new CSSStyleSheet();
  try {
    sheet.replaceSync(EDITOR_BODY_CSS);
  } catch {
    sheet.replace(EDITOR_BODY_CSS).catch(() => {});
  }
  _editorBodySheet = sheet;
  return _editorBodySheet;
}

// ── Body-mounted dialog CSS (global) ────────────────────────────────────
// .ft-picker (rendered by the shared js/fancytext.js into a customDialog
// body) is appended to <body> via cb-dialog, which lives OUTSIDE every
// app's shadow root — adopted shadow sheets can't reach it. This used
// to live at the top of page/style.css; it emits globally via
// injectGlobalCss so the picker stays styled wherever it's invoked from
// (Page, Sheet, anywhere else openFancyTextPicker is called). The
// link-dialog rules went away — that dialog's chrome is now inline on
// the elements built by openLinkDialog().
injectGlobalCss(`
.cb-dialog:has(.ft-picker) {
  max-width: min(640px, 92vw);
  width: min(640px, 92vw);
}
.ft-picker {
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 100%;
  box-sizing: border-box;
}
.ft-picker .ft-label {
  font-family: 'Geist Mono', monospace;
  font-size: 12px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: rgb(var(--c-fg) / 0.6);
}
.ft-picker .ft-text {
  padding: 6px 8px;
  font-size: 14px;
  font-family: inherit;
  border: 1px solid rgb(var(--c-accent) / 0.35);
  background: var(--bg-input);
  color: rgb(var(--c-fg));
}
.ft-picker .ft-grid {
  display: grid;
  grid-template-columns: repeat(6, 1fr);
  gap: 4px;
  background: rgb(var(--c-accent) / 0.15);
  border: 1px solid rgb(var(--c-accent) / 0.4);
  padding: 4px;
}
.ft-picker .ft-tile {
  height: 56px;
  padding: 4px;
  background: var(--bg-input);
  border: 1px solid rgb(var(--c-accent) / 0.35);
  cursor: var(--cursor-pointer);
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
}
.ft-picker .ft-tile:hover {
  background: rgb(var(--c-accent) / 0.08);
  border-color: rgb(var(--c-accent) / 0.6);
}
.ft-picker .ft-tile[data-active="true"] {
  background: rgb(var(--c-accent) / 0.18);
  border: 2px solid rgb(var(--c-accent));
  padding: 3px;
}
.ft-picker .ft-tile svg {
  display: block;
  width: 100%;
  height: 100%;
}
`);

import { showWindowGroup, hideWindowGroup, TOPIC_BEFORE_CLOSE } from "../../window-actions.js";
import { on as busOn } from "../../bus.js";
import { mountWindow, getAllInstanceWindows } from "../../app-mount.js";
import {
  stat as vfsStat,
  readById,
  writeById,
  write as vfsWrite,
  mkdir as vfsMkdir,
  isWritablePath,
} from "../../vfs/index.js";
import { followById } from "../../follow-by-id.js";
import { customDialog } from "../../dialog.js";
import { tooltip } from "../../tooltip.js";
import { parseSchemeUrl, hasScheme, dispatchUrl } from "../../url-schemes.js";
import { markDocumentEdited } from "../../document-window.js";
import { makeShareInfo } from "../../collab/share-dialogs.js";
import { buildJoinUrl } from "../../collab/invite.js";
import { createHistory, historyKeydown } from "../../undo-history.js";
import {
  editorSelection,
  savedRangeWithin,
  restoreRange,
  selectionInside,
} from "../../shadow-selection.js";

const SAVE_DEBOUNCE_MS = 400;

const BLOCK_STYLES = [
  { value: "P", label: "Paragraph" },
  { value: "H1", label: "Heading 1" },
  { value: "H2", label: "Heading 2" },
  { value: "H3", label: "Heading 3" },
  { value: "BLOCKQUOTE", label: "Quote" },
  { value: "PRE", label: "Code" },
];

const FONT_FAMILIES = [
  { value: "Times New Roman", label: "Times New Roman", style: "font-family: 'Times New Roman', serif;" },
  { value: "Arial", label: "Arial", style: "font-family: Arial, sans-serif;" },
  { value: "Courier New", label: "Courier New", style: "font-family: 'Courier New', monospace;" },
  { value: "Comic Sans MS", label: "Comic Sans MS", style: "font-family: 'Comic Sans MS', cursive;" },
  { value: "Impact", label: "Impact", style: "font-family: Impact, sans-serif;" },
  { value: "Georgia", label: "Georgia", style: "font-family: Georgia, serif;" },
];

const FONT_SIZES = [
  { value: "2", label: "8" },
  { value: "3", label: "12" },
  { value: "4", label: "14" },
  { value: "5", label: "18" },
  { value: "6", label: "24" },
  { value: "7", label: "36" },
];

// Format-button specs for the first toolbar (text formatting). Each
// drives an execCommand and reads back via queryCommandState into
// `state.activeCmds`, which the declarative body binds to is-active.
const TEXT_FORMAT_BTNS = [
  { cmd: "bold", icon: "hackernoon/solid:bold-solid", title: "Bold" },
  { cmd: "italic", icon: "hackernoon/solid:italics-solid", title: "Italic" },
  { cmd: "underline", icon: "hackernoon/solid:underline-solid", title: "Underline" },
  { cmd: "strikeThrough", icon: "hackernoon/solid:strike-through-solid", title: "Strikethrough" },
  { cmd: "subscript", icon: "chevron-down", title: "Subscript" },
  { cmd: "superscript", icon: "chevron-up", title: "Superscript" },
];

// Format-button specs for the second toolbar (paragraph + structure).
const PARA_FORMAT_BTNS = [
  { cmd: "justifyLeft", icon: "text-align-left", title: "Align left" },
  { cmd: "justifyCenter", icon: "text-align-center", title: "Align center" },
  { cmd: "justifyRight", icon: "text-align-right", title: "Align right" },
];
const LIST_INDENT_BTNS = [
  { cmd: "insertUnorderedList", icon: "bulletlist", title: "Bulleted list" },
  { cmd: "insertOrderedList", icon: "hackernoon/regular:numbered-list", title: "Numbered list" },
  { cmd: "outdent", icon: "hackernoon/regular:outdent", title: "Decrease indent" },
  { cmd: "indent", icon: "hackernoon/regular:indent", title: "Increase indent" },
];
const UNDO_REDO_BTNS = [
  { cmd: "undo", icon: "undo", title: "Undo" },
  { cmd: "redo", icon: "redo", title: "Redo" },
];

// Per-window state lives on `win._instance`. The framework caches each
// cb-window by (app, instanceKey) — instanceKey is the stable inode.
// path is display-only and updated via followById.

function livePages() {
  return getAllInstanceWindows("page");
}
function isWinVisible(win) {
  return !win.classList.contains("minimized") && !win.dataset.closed;
}

export function create() {
  const pageDocumentCfg = {
    type: "page",
    appLabel: "Page",
    fileIcon: "px-file-text",
    folderIcon: "px-pen-square",
    draftBody: { type: "page", creator: "page", body: "<p></p>" },
    open: (p) => show(p),
    exporter: {
      formats: ["pdf", "html", "md"],
      async build(win, format) {
        const entry = win._instance;
        if (!entry?.editor) return null;
        if (format === "pdf") {
          const { pdfFromTallElement } = await import("../../export-pdf.js");
          return pdfFromTallElement(entry.editor, { background: "#ffffff" });
        }
        const { toHtmlDocument, toMarkdown } = await import("./export.js");
        return format === "html" ? toHtmlDocument(entry) : toMarkdown(entry);
      },
    },
    extraMenuItems: (win) => [
      { type: "separator" },
      {
        label: win._instance?.shareMod?.isSharing(win._instance) ? "Stop Collab" : "Collab…",
        action: () => onShareClick(win._instance),
      },
    ],
  };

  // Collab module is lazy — the network stack stays offline until the
  // user actually starts a collab. Cached for this app instance's lifetime.
  let _share = null;
  async function shareModule() {
    if (!_share) _share = await import("./share.js");
    return _share;
  }

  async function onShareClick(entry) {
    if (!entry) return;
    const mod = await shareModule();
    entry.shareMod = mod;
    if (mod.isSharing(entry)) {
      await mod.stopSharing(entry);
      return;
    }
    const link = await mod.startHost(entry, {
      onStatus: (s) => onShareStatus(entry, s),
      onStop: () => onShareStopped(entry),
    });
    if (link) {
      entry.shareInfo = makeShareInfo({
        app: "page",
        role: "host",
        link,
        parentWin: entry.win,
        onStop: () => mod.stopSharing(entry),
      });
      entry.shareInfo.open();
    }
  }

  function onShareStatus(entry, s) {
    const { role, state, memberCount, hostName, hostDocName } = s;
    entry.shareStatusEl?.set({ role, state, memberCount, hostName });
    entry.shareInfo?.update(s);
    if (role !== "peer") return;
    if (hostDocName) setPeerTitle(entry, hostDocName);
    const editable = state === "connected";
    if (entry.editor) entry.editor.setAttribute("contenteditable", editable ? "true" : "false");
    setBanner(
      entry,
      state === "connected"
        ? null
        : state === "connecting"
          ? "Connecting to host…"
          : "Host disconnected — this session is read only.",
    );
  }

  function onShareStopped(entry) {
    entry.shareInfo?.close();
    entry.shareInfo = null;
    entry.shareStatusEl?.clear();
    if (!entry.isPeer) applyWritability(entry);
  }

  // Peer windows have no file; the host's document name arrives over the
  // session and becomes the window title.
  function setPeerTitle(entry, name) {
    if (!entry.win || !name) return;
    entry.win.setTitle(name);
  }

  // Mount a transient fileless window for a joining peer. No instanceKey →
  // fresh window; no document config → no draft/rename/recents.
  // `descriptor` is { roomId, secret, hostPubkey }.
  async function mountPeerWindow(descriptor) {
    bindLifecycleListeners();
    const win = await mountWindow({
      app: "page",
      title: "page-peer:" + (descriptor.hostPubkey?.slice(0, 8) || "session"),
      label: "Connecting…",
      minimized: true,
      width: 720,
      height: 540,
      isolated: true,
      styles: [appBodySheet, editorBodySheet()].filter(Boolean),
      body: () => {
        const container = document.createElement("div");
        container.classList.add("pcui-app-body");
        return container;
      },
      setup: (mountedWin, root) => {
        const entry = makeEntry(mountedWin, root, { id: null, path: null, isPeer: true });
        mountedWin._instance = entry;
        mountBody(entry);
        wirePageWindow(entry, { peer: true });
        entry.ready = (async () => {
          const mod = await shareModule();
          entry.shareMod = mod;
          entry.shareInfo = makeShareInfo({
            app: "page",
            role: "peer",
            parentWin: entry.win,
            link: buildJoinUrl({
              scheme: "page",
              secret: descriptor.secret,
              hostPubkey: descriptor.hostPubkey,
            }),
            onStop: () => mod.stopSharing(entry),
          });
          await mod.startPeer(entry, descriptor, {
            onStatus: (s) => onShareStatus(entry, s),
            onStop: () => {
              try {
                entry.shareInfo?.close();
              } catch {}
              entry.shareInfo = null;
              try {
                entry.win.dataset.closed = "1";
              } catch {}
              hideWindowGroup(entry.win);
            },
          });
        })().catch((e) => console.error("[page] peer join failed:", e));
      },
    });
    showWindowGroup(win);
  }

  async function openUrl(url) {
    const u = url instanceof URL ? url : null;
    if (!u) {
      if (typeof url === "string") show();
      return;
    }
    const { parseJoinParams, roomIdForSecret } = await import("../../collab/invite.js");
    const params = parseJoinParams(u);
    if (!params) {
      show();
      return;
    }
    const roomId = await roomIdForSecret(params.secret);
    await mountPeerWindow({ roomId, secret: params.secret, hostPubkey: params.hostPubkey });
  }

  let beforeCloseUnsub = null;
  const onPageHide = () => {
    for (const win of livePages()) flushSave(win._instance);
  };

  function isVisible() {
    return livePages().some(isWinVisible);
  }

  function bindLifecycleListeners() {
    if (beforeCloseUnsub) return;
    beforeCloseUnsub = busOn(TOPIC_BEFORE_CLOSE, (win) => {
      const entry = win._instance;
      if (!entry || win.getAttribute("app") !== "page") return;
      flushSave(entry);
      entry.unfollow?.();
      if (entry.saveTimer) {
        clearTimeout(entry.saveTimer);
        entry.saveTimer = null;
      }
      // Stop any active collab so peers are notified when the owner closes.
      if (entry.shareMod?.isSharing(entry)) entry.shareMod.stopSharing(entry);
      // Tear down the Solid root so reactive bindings / effects are GC'd
      // along with the cb-window.
      try {
        entry.disposeRoot?.();
      } catch {}
      entry.disposeRoot = null;
    });
    window.addEventListener("pagehide", onPageHide);
  }

  async function show(path) {
    bindLifecycleListeners();
    let target = path;
    if (!target) {
      const { restoreDrafts, createDraft } = await import("../../document-window.js");
      if (getAllInstanceWindows("page").length === 0) {
        const opened = await restoreDrafts(pageDocumentCfg);
        if (opened > 0) return;
      }
      target = await createDraft(pageDocumentCfg);
    }
    let entryStat = await vfsStat(target).catch(() => null);
    if (!entryStat) {
      if (!isWritablePath(target)) {
        console.warn("[page] cannot open missing read-only file:", target);
        return;
      }
      await ensureParentFolders(target).catch(() => null);
      const created = await vfsWrite(target, { type: "page", creator: "page", body: "<p></p>" });
      entryStat = created;
    }
    const id = entryStat.id;
    const win = await mountWindow({
      app: "page",
      instanceKey: id,
      title: "page:" + id,
      label: pathLabel(entryStat.path),
      document: pageDocumentCfg,
      minimized: true,
      width: 720,
      height: 540,
      isolated: true,
      styles: [appBodySheet, editorBodySheet()].filter(Boolean),
      body: () => {
        const container = document.createElement("div");
        container.classList.add("pcui-app-body");
        return container;
      },
      setup: (mountedWin, root) => {
        const entry = makeEntry(mountedWin, root, { id, path: entryStat.path });
        mountedWin._instance = entry;
        mountBody(entry);
        wirePageWindow(entry);
      },
    });
    await win._instance.ready;
    showWindowGroup(win);
    setTimeout(() => win._instance.editor?.focus(), 80);
  }

  function hide() {
    for (const win of livePages()) {
      if (isWinVisible(win)) {
        flushSave(win._instance);
        hideWindowGroup(win);
      }
    }
  }

  function openFile(entry) {
    if (entry?.path) show(entry.path);
  }

  function onQuit() {
    try {
      _share?.stopActive();
    } catch {}
    try {
      beforeCloseUnsub?.();
    } catch {}
    beforeCloseUnsub = null;
    window.removeEventListener("pagehide", onPageHide);
  }

  return { show, hide, isVisible, openFile, openUrl, onQuit };
}

// Construct the per-window state container + reactive state slice.
// path is exposed both via state.path (for reactive bindings) and a
// get/set on the entry (so existing modules that look at entry.path —
// export.js, find.js — keep working without churn).
function makeEntry(win, root, { id, path, isPeer = false }) {
  const state = createMutable({
    /** @type {string|null} */
    path,
    /** @type {string|null} */
    bannerText: null,
    bannerVisible: false,
    /** @type {Record<string, boolean>} */
    activeCmds: {},
    blockStyle: "P",
    fontFamily: "Times New Roman",
    fontSize: "3",
    foreColor: "#000000",
    wordsText: "0 words",
    charsText: "0 chars",
    readTimeText: "<1 min",
    pathText: path || "",
    writable: true,
  });
  return {
    win,
    root,
    state,
    editor: null,
    bodyEl: null,
    toolbar: null,
    shareStatusEl: null,
    saveTimer: null,
    disposeRoot: null,
    id,
    isPeer,
    get path() {
      return state.path;
    },
    set path(v) {
      state.path = v;
    },
  };
}

// Render the declarative body into the .pcui-app-body container. The
// active emotion css instance lives on the per-window shadow root so
// emotion's generated classes land in the right sheet.
function mountBody(entry) {
  activeWin.current = entry.win;
  activeCss.current = makeEmotionInstance(/** @type {any} */ (entry.win).$root);
  try {
    const container = entry.root.querySelector(".pcui-app-body");
    entry.disposeRoot = render(() => PageBody(entry), container);
  } finally {
    activeWin.current = null;
    activeCss.current = null;
  }
}

// ── styled() helpers — repeating shapes in this app ───────────────────
// Per STYLE-CONVENTIONS.md, repeating shapes that don't warrant a widget
// variant get a `styled(Base, {...})` baked-in. The bare class names from
// the deleted style.css are gone; the visual contract IS the inline
// style object below.

// Body wrapper — fills the cb-body shadow flex slot. The .write-* class
// names that used to live on this layer are gone; we keep `.write-body`
// and `.write-editor` and `.write-status` on the editor host as anchors
// for the shadow-adopted print sheet (@media print rules above target
// .write-* selectors so display can be neutralized in step). pcui-app-body
// rules from the shared body sheet still cascade.
const PageBodyShell = styled(Box, {
  width: "100%",
  height: "100%",
  minWidth: "480px",
  minHeight: "360px",
  boxSizing: "border-box",
  display: "flex",
  flexDirection: "column",
  background: "var(--bg-window)",
  color: "rgb(var(--c-fg))",
});

// Read-only / collab banner. Built on Box (not Label) because
// `styled(Label, …)` doesn't compose — Label ignores `style:` and only
// honours its recipe-driven `variant` / `className`. Box accepts
// `style:`, which is what makes styled() bake in the deleted .write-banner
// rules. Hidden via the boolean `hidden` attribute; when hidden the row
// fully collapses (the prior Label-based banner kept its padding row
// even when hidden, because the Label recipe's `display: block` won the
// cascade over `[hidden] { display: none }`).
const Banner = styled(Box, {
  flex: "0 0 auto",
  padding: "4px 10px",
  background: "rgb(var(--c-accent) / 0.08)",
  borderBottom: "1px solid rgb(var(--c-accent) / 0.3)",
  color: "rgb(var(--c-fg))",
  fontSize: "12px",
});

// Toolbar — the shared Toolbar widget stamps `class="pcui-toolbar"`
// directly on the host (via h's `class:` setter, NOT via the emotion
// `style:` channel). Two facts follow:
//
//   1. Passing `style: {...}` to Toolbar would cause the renderer's
//      writeStyleProp to write `el.className = …` after the toolbar
//      widget already set the class attribute — wiping `pcui-toolbar`.
//      So host-level overrides (flex-wrap, row-gap, fontSize) ride on
//      `el.style.X = ...` inline writes via ref().
//   2. Per-child sizing (cb-select / input[type=color] sized to 22px)
//      can't be inline-styled per child (the Select widget doesn't
//      forward style overrides to its <cb-select>). The deleted
//      style.css used descendant selectors; we keep that here via a
//      single tag-scoped <style> appended inside the toolbar host.
const PageToolbar = (props, ...children) =>
  Toolbar(
    {
      ...props,
      ref: (el) => {
        // Host-level overrides — wrap onto a second row when narrow.
        el.style.flexWrap = "wrap";
        el.style.rowGap = "4px";
        el.style.fontSize = "12px";
        // Per-child sizing — tag a data attribute then ship a single
        // style block scoped to it. Idempotent across re-renders.
        if (!el._pageToolbarStyle) {
          el.dataset.pageToolbarHost = "1";
          const s = document.createElement("style");
          s.textContent = `
            [data-page-toolbar-host="1"] > cb-select,
            [data-page-toolbar-host="1"] > input[type="color"] {
              height: 22px;
              font-size: 12px;
            }
            [data-page-toolbar-host="1"] > cb-select {
              padding-top: 0;
              padding-bottom: 0;
            }
            [data-page-toolbar-host="1"] > input[type="color"] {
              width: 30px;
              padding: 1px;
            }
          `;
          el.appendChild(s);
          el._pageToolbarStyle = s;
        }
        if (typeof props?.ref === "function") props.ref(el);
      },
    },
    ...children,
  );

// Vertical divider between toolbar groups. 1px wide, accent-tinted, stretches
// to the toolbar's height via align-self.
const Divider = styled(Box, {
  width: "1px",
  alignSelf: "stretch",
  background: "rgb(var(--c-accent) / 0.3)",
  margin: "2px 2px",
});

// Flex spacer — pushes everything after it to the right edge of the toolbar.
const Spacer = styled(Box, { flex: "1 1 auto" });

// Editor host — flexible scrolling pane with the serif body face and
// padded gutter. The class `.write-editor` is kept on the element so
// (a) the shadow-adopted block-style/print rules above match it, and
// (b) the find.js / float.js modules can find it via parentNode lookups.
const EditorPane = styled(Box, {
  flex: "1 1 auto",
  overflowY: "auto",
  padding: "16px 20px",
  fontFamily: "'Times New Roman', Times, serif",
  fontSize: "14px",
  lineHeight: 1.5,
  background: "var(--bg-input)",
  color: "rgb(var(--c-fg))",
  outline: 0,
});

// Statusbar inner layout — pcui Statusbar already pins the chrome; this
// just spaces the count cluster, path, and share chip. `gap` takes a
// numeric pixel value because the renderer's writeStyleProp routes
// `gap` through normalizeGap() which expects `number` (uniform) or
// `{x, y}` (row/column) — passing a string like "12px" makes it
// silently coerce to 0.
const StatusInner = (props, ...children) =>
  Statusbar(
    {
      ...props,
      style: {
        justifyContent: "space-between",
        gap: 12,
        ...(props?.style || null),
      },
    },
    ...children,
  );

// Word/char/readtime cluster — inline-flex with a gap, lives inside the
// statusbar's left half.
const StatusCount = styled(Box, { display: "inline-flex", gap: 12 });

// Path text — single-line ellipsis when the path is wider than its slot.
// Statusbar's recipe already sets nowrap+overflow:hidden on direct
// children, so this is mostly a hook for the styled() pattern (and for
// readability of the body component below).
const PathLabel = styled(Label, {
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
});

// ── declarative body component ────────────────────────────────────────

function PageBody(entry) {
  const state = entry.state;

  // Shadow-adopted print sheet targets `.write-body`, `.write-toolbar`,
  // `.write-banner`, `.write-status` to hide non-editor chrome during
  // print — keep those classes on the relevant hosts via ref().
  // (`.write-editor` is set on EditorPane below.)

  return PageBodyShell(
    {
      ref: (el) => {
        el.classList.add("write-body");
        entry.bodyEl = el;
        // Toolbar queries (find.js, float.js) used to scope themselves to
        // .write-body; the editor's parent is now this same div, which is
        // what they need.
        entry.toolbar = el;
      },
    },
    // Banner — always present (even when "hidden"), so its padding +
    // border row collapses-but-stays at 9px high. Pre-refactor the
    // banner was a Label and labelRecipe.baseStyle's `display: block`
    // beat `[hidden] { display: none }` so an empty-text Label kept
    // its row; reproduce the same visible-height behavior with a
    // Box that contains a Text leaf (empty string when "hidden").
    Banner(
      { ref: (el) => el.classList.add("write-banner") },
      Text(null, () => state.bannerText || ""),
    ),
    PageToolbar(
      { ref: (el) => el.classList.add("write-toolbar") },
      blockStyleSelect(entry),
      fontFamilySelect(entry),
      fontSizeSelect(entry),
      Divider({}),
      ...TEXT_FORMAT_BTNS.map((spec) => cmdBtn(entry, spec)),
      Divider({}),
      colorInput(entry),
    ),
    PageToolbar(
      { ref: (el) => el.classList.add("write-toolbar") },
      ...PARA_FORMAT_BTNS.map((spec) => cmdBtn(entry, spec)),
      Divider({}),
      ...LIST_INDENT_BTNS.map((spec) => cmdBtn(entry, spec)),
      Divider({}),
      iconBtn({
        icon: "link",
        title: "Insert / edit link",
        onClick: () => openLinkDialog(entry),
        disabled: () => !state.writable,
      }),
      iconBtn({
        icon: "sparkles",
        title: "Insert FancyText",
        onClick: () => insertFancyText(entry),
        disabled: () => !state.writable,
      }),
      iconBtn({
        icon: "image",
        title: "Insert Clipart",
        onClick: () => insertClipart(entry),
        disabled: () => !state.writable,
      }),
      Divider({}),
      ...UNDO_REDO_BTNS.map((spec) => cmdBtn(entry, spec)),
      Spacer({}),
      iconBtn({
        icon: "search",
        title: "Find & replace (Ctrl/⌘+F)",
        onClick: async () => {
          const { openFind } = await import("./find.js");
          openFind(entry);
        },
      }),
      iconBtn({
        icon: "printer",
        title: "Print (Ctrl/⌘+P)",
        onClick: () => printEntry(entry),
      }),
    ),
    EditorPane({
      // Kept as a class so the shadow-adopted editor sheet (h1/h2/h3,
      // find-hit, print rules) can target it. Per STYLE-CONVENTIONS.md
      // `style: { className }` is deprecated, so we set it on the host
      // via ref() — the renderer's writeStyleProp would emit a warning
      // on the style.className path.
      id: "write-editor",
      contenteditable: "true",
      spellcheck: "false",
      ref: (el) => {
        el.classList.add("write-editor");
        entry.editor = el;
      },
    }),
    StatusInner(
      { ref: (el) => el.classList.add("write-status") },
      StatusCount(
        {},
        Label({ text: () => state.wordsText }),
        Label({ text: () => state.charsText }),
        Label({ text: () => state.readTimeText }),
      ),
      PathLabel({ text: () => state.pathText }),
      ShareStatus({
        hidden: true,
        ref: (el) => {
          entry.shareStatusEl = el;
          el.addEventListener("click", () => entry.shareInfo?.toggle());
        },
      }),
    ),
  );
}

// Toolbar button bound to an execCommand. The data-active attribute
// follows state.activeCmds[cmd], refreshed on selectionchange + after
// each command — the shared `.pcui-toolbar > button[data-active="true"]`
// selector in pc-ui-dom/widgets/toolbar.js paints the pressed-down look.
function cmdBtn(entry, { cmd, icon, title }) {
  return iconBtn({
    icon,
    title,
    "data-cmd": cmd,
    "data-active": () => (entry.state.activeCmds[cmd] ? "true" : null),
    disabled: () => !entry.state.writable,
    onMouseDown: (e) => e.preventDefault(),
    onClick: () => {
      entry.editor?.focus();
      document.execCommand(cmd, false, null);
      refreshActiveState(entry);
    },
    ref: (el) => {
      el.dataset.cmd = cmd;
    },
  });
}

function iconBtn(opts) {
  const { icon, title, onClick, onMouseDown, disabled, ref, ...rest } = opts;
  return Button({
    onClick,
    onMouseDown,
    disabled,
    ref: (el) => {
      if (title) tooltip(el, title);
      if (typeof ref === "function") ref(el);
    },
    label: Icon({ name: icon, size: 14 }),
    ...rest,
  });
}

function blockStyleSelect(entry) {
  return Select({
    options: BLOCK_STYLES,
    value: () => entry.state.blockStyle,
    disabled: () => !entry.state.writable,
    onChange: (value) => {
      entry.editor?.focus();
      // formatBlock takes either '<H1>' or 'H1' depending on the browser —
      // angle-bracketed form works in every engine we care about.
      document.execCommand("formatBlock", false, "<" + value + ">");
    },
    ref: (el) => {
      tooltip(el, "Paragraph style");
    },
  });
}

function fontFamilySelect(entry) {
  return Select({
    options: FONT_FAMILIES,
    value: () => entry.state.fontFamily,
    disabled: () => !entry.state.writable,
    onChange: (value) => {
      entry.editor?.focus();
      document.execCommand("fontName", false, value);
    },
    ref: (el) => {
      tooltip(el, "Font");
    },
  });
}

function fontSizeSelect(entry) {
  return Select({
    options: FONT_SIZES,
    value: () => entry.state.fontSize,
    disabled: () => !entry.state.writable,
    onChange: (value) => {
      entry.editor?.focus();
      document.execCommand("fontSize", false, value);
    },
    ref: (el) => {
      tooltip(el, "Size");
    },
  });
}

function colorInput(entry) {
  return Color({
    value: "#000000",
    disabled: () => !entry.state.writable,
    onInput: (e) => {
      entry.editor?.focus();
      document.execCommand("foreColor", false, e.target.value);
    },
    ref: (el) => {
      tooltip(el, "Color");
    },
  });
}

function wirePageWindow(entry, opts = {}) {
  // Collab status chip and editor body callbacks. collabRead/collabWrite
  // let the binding read/apply the editor body through the app's own
  // sanitizer.
  entry.collabRead = () => serializeBody(entry.editor);
  entry.collabWrite = (html) => {
    setEditorContent(entry.editor, html);
    updateStatus(entry);
  };
  applyWritability(entry);
  // Undo history over the editor HTML. Typed + programmatic edits all
  // funnel through scheduleSave → commit(); rapid typing within ~500ms
  // coalesces into one step. Disabled during a live collab session — a
  // whole-document restore would clobber peers, so the Yjs binding owns
  // undo then. sync() adopts the loaded body as the baseline.
  entry.history = createHistory({
    snapshot: () => serializeBody(entry.editor),
    restore: (html) => {
      setEditorContent(entry.editor, html);
      scheduleSave(entry);
      updateStatus(entry);
    },
    enabled: () => !entry.shareMod?.isSharing(entry),
    coalesceMs: 500,
    max: 100,
  });
  entry.win._history = entry.history;
  if (opts.peer) {
    // Peer window: no file. Editor starts read-only + empty; the session's
    // sync fills it and onShareStatus flips editability once connected.
    if (entry.editor) entry.editor.setAttribute("contenteditable", "false");
    entry.ready = Promise.resolve();
  } else {
    entry.ready = loadInto(entry).then(() => {
      updateStatus(entry);
      entry.history.sync();
    });
  }
  wireEditorEvents(entry);
  if (opts.peer) return;
  entry.unfollow = followById(
    entry.id,
    /** @type {any} */ ({
      onPath: (newPath) => {
        entry.state.path = newPath;
        updateTitle(entry);
        applyWritability(entry);
        updateStatus(entry);
      },
      onGone: () => {
        hideWindowGroup(entry.win);
        entry.unfollow?.();
      },
    }),
  );
}

// Toolbar uses document.execCommand — deprecated but still universally
// supported, and the only zero-build option for inline rich-text editing.
// Buttons keep focus on the editor by preventDefault'ing mousedown so
// the click handler runs the command against the live selection.
function wireEditorEvents(entry) {
  const editor = entry.editor;
  if (!editor) return;

  editor.addEventListener("input", () => {
    markDocumentEdited(entry.win);
    scheduleSave(entry);
    updateStatus(entry);
  });
  editor.addEventListener("blur", () => flushSave(entry));

  // Cmd/Ctrl+F (and Cmd/Ctrl+H for replace) toggles the find panel.
  // Listen on the editor + the panel area so the shortcut works
  // whether focus is in the editor body or the find inputs.
  editor.addEventListener("keydown", async (e) => {
    if (historyKeydown(entry.history, e)) return;
    if (!(e.metaKey || e.ctrlKey)) return;
    if (e.key === "f" || e.key === "F") {
      e.preventDefault();
      const { openFind } = await import("./find.js");
      openFind(entry);
    } else if (e.key === "h" || e.key === "H") {
      e.preventDefault();
      const { openFind } = await import("./find.js");
      openFind(entry, { focusReplace: true });
    }
  });

  // Provide a save hook the find module can call after replacements.
  entry.scheduleSaveOnFind = () => {
    scheduleSave(entry);
    updateStatus(entry);
  };

  document.addEventListener("selectionchange", () => {
    if (!editor.isConnected) return;
    if (!selectionInside(entry.root, editor)) return;
    refreshActiveState(entry);
  });

  // Sanitize on paste so a rich Word/web paste can't smuggle in
  // scripts, on* handlers, raw <img> from the open internet, or
  // javascript: URLs. Plain-text paste (Ctrl/Shift+V) bypasses this
  // path and inserts text only.
  editor.addEventListener("paste", (e) => {
    if (entry.state.writable === false) return;
    const cd = e.clipboardData;
    if (!cd) return;
    if (e.shiftKey) {
      e.preventDefault();
      const text = cd.getData("text/plain");
      if (text) document.execCommand("insertText", false, text);
      scheduleSave(entry);
      updateStatus(entry);
      return;
    }
    const html = cd.getData("text/html");
    if (!html) return; // let plain-text paste flow through natively
    e.preventDefault();
    const frag = sanitizeFragment(html);
    if (!frag.firstChild) return;
    // savedRangeWithin pierces the shadow boundary on Safari/Firefox; fall
    // back to appending when the caret isn't inside the editor.
    const r = savedRangeWithin(entry.root, editor);
    if (!r) {
      editor.appendChild(frag);
    } else {
      r.deleteContents();
      r.insertNode(frag);
      r.collapse(false);
      restoreRange(entry.root, r);
    }
    scheduleSave(entry);
    updateStatus(entry);
  });

  // Inline-image selection + float popover. Clicking a FancyText or
  // clipart element marks it selected and pops up the float toolbar;
  // clicking anywhere else clears the selection and hides the popover.
  editor.addEventListener("click", async (e) => {
    // Anchors with a registered custom scheme — browsers won't follow
    // `buddies:xyz` natively, so route through the in-app dispatcher.
    const anchor = e.target.closest("a[href]");
    if (anchor) {
      const href = anchor.getAttribute("href");
      const parsedScheme = parseSchemeUrl(href);
      if (parsedScheme && hasScheme(parsedScheme.scheme)) {
        e.preventDefault();
        await dispatchUrl(href);
        return;
      }
    }
    const floatable = e.target.closest("svg.fancytext, img.clipart");
    clearImageSelection(editor);
    if (floatable) {
      floatable.classList.add("selected");
      const { showFloatPopover } = await import("./float.js");
      showFloatPopover(entry, floatable);
    } else {
      const { hideFloatPopover } = await import("./float.js");
      hideFloatPopover(entry);
    }
  });

  // Float popover commits via inline style on the target element;
  // schedule a save so the change persists.
  entry.scheduleSaveOnFloat = () => {
    scheduleSave(entry);
    updateStatus(entry);
  };

  editor.addEventListener("dblclick", async (e) => {
    const ft = e.target.closest("svg.fancytext");
    if (!ft) return;
    e.preventDefault();
    const { openFancyTextPicker, renderFancyText } = await import("../../fancytext.js");
    const result = await openFancyTextPicker({
      initialText: ft.getAttribute("data-text") || "",
      initialStyle: Number(ft.getAttribute("data-style")) || null,
    });
    if (!result) {
      editor.focus();
      return;
    }
    const replacement = renderFancyText(result.text, result.styleId);
    if (!replacement) return;
    ft.replaceWith(replacement);
    replacement.classList.add("selected");
    scheduleSave(entry);
    updateStatus(entry);
  });

  editor.addEventListener("keydown", (e) => {
    if (e.key !== "Backspace" && e.key !== "Delete") return;
    const sel = editor.querySelector("svg.fancytext.selected, img.clipart.selected");
    if (!sel) return;
    e.preventDefault();
    sel.remove();
    scheduleSave(entry);
    updateStatus(entry);
    import("./float.js").then(({ hideFloatPopover }) => hideFloatPopover(entry));
  });
}

async function insertFancyText(entry) {
  // Save the current Range before the dialog steals focus.
  const editor = entry.editor;
  const savedRange = savedRangeWithin(entry.root, editor);
  const { openFancyTextPicker, renderFancyText } = await import("../../fancytext.js");
  const result = await openFancyTextPicker({ initialText: "", initialStyle: null });
  if (!result) {
    editor.focus();
    return;
  }
  const svg = renderFancyText(result.text, result.styleId);
  if (!svg) return;
  editor.focus();
  insertNodeAtRange(entry.root, editor, svg, savedRange);
  scheduleSave(entry);
  updateStatus(entry);
}

async function insertClipart(entry) {
  const editor = entry.editor;
  const savedRange = savedRangeWithin(entry.root, editor);
  const { openClipartPicker } = await import("../../clipart.js");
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
  insertNodeAtRange(entry.root, editor, img, savedRange);
  scheduleSave(entry);
  updateStatus(entry);
}

// Link dialog. Three flows in one entry point:
//   1. Cursor is inside an existing <a>      → edit (pre-fill, allow remove).
//   2. Selection has text, no link           → wrap selection with createLink.
//   3. Empty selection, no link              → insert "<a>text</a>" at cursor.
//
// Styling is inline (`el.style.X = ...`) on the elements built below —
// the dialog mounts inside <body> via customDialog, so it lives in light
// DOM (no shadow-adopted sheet reaches it). Putting the chrome on the
// elements directly keeps the contract self-contained.
async function openLinkDialog(entry) {
  const editor = entry.editor;
  const savedRange = savedRangeWithin(entry.root, editor);

  const anchor = savedRange ? findAncestorAnchor(savedRange.startContainer, editor) : null;
  const selectionText = savedRange ? savedRange.toString() : "";

  // Helper — apply the dialog's per-label/per-input look as inline style.
  // Keeps the dialog visually identical to the deleted .write-link-*
  // rules from style.css without depending on a separate stylesheet.
  const applyLabelStyle = (el) => {
    el.style.fontFamily = "'Geist Mono', monospace";
    el.style.fontSize = "12px";
    el.style.textTransform = "uppercase";
    el.style.letterSpacing = "0.04em";
    el.style.color = "rgb(var(--c-fg) / 0.6)";
  };
  const applyInputStyle = (el) => {
    el.style.padding = "6px 8px";
    el.style.fontSize = "14px";
    el.style.fontFamily = "inherit";
    el.style.border = "1px solid rgb(var(--c-accent) / 0.35)";
    el.style.background = "var(--bg-input)";
    el.style.color = "rgb(var(--c-fg))";
  };

  const wrap = document.createElement("div");
  // Container layout — flex column with a small gap, narrow min-width so
  // the dialog doesn't grow as wide as the FancyText picker.
  wrap.style.display = "flex";
  wrap.style.flexDirection = "column";
  wrap.style.gap = "6px";
  wrap.style.minWidth = "320px";

  const textLabel = document.createElement("label");
  textLabel.textContent = "Text";
  applyLabelStyle(textLabel);
  const textInput = document.createElement("input");
  textInput.type = "text";
  applyInputStyle(textInput);
  textInput.value = anchor ? anchor.textContent : selectionText;
  textInput.placeholder = "Link text";

  const urlLabel = document.createElement("label");
  urlLabel.textContent = "URL";
  applyLabelStyle(urlLabel);
  const urlInput = document.createElement("input");
  urlInput.type = "url";
  applyInputStyle(urlInput);
  urlInput.value = anchor?.getAttribute("href") || "";
  urlInput.placeholder = "https://…";

  wrap.append(textLabel, textInput, urlLabel, urlInput);

  // Remove-link affordance only makes sense when editing an existing link.
  let removeRequested = false;
  if (anchor) {
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "Remove link";
    // Inline chrome — matches the deleted .write-link-remove rules.
    remove.style.marginTop = "6px";
    remove.style.alignSelf = "flex-start";
    remove.style.padding = "4px 10px";
    remove.style.border = "1px solid rgb(var(--c-accent) / 0.35)";
    remove.style.background = "var(--bg-button)";
    remove.style.color = "rgb(var(--c-fg))";
    remove.style.cursor = "var(--cursor-pointer)";
    remove.style.fontFamily = "inherit";
    remove.style.fontSize = "12px";
    remove.addEventListener("mouseenter", () => {
      remove.style.background = "rgb(var(--c-accent) / 0.1)";
    });
    remove.addEventListener("mouseleave", () => {
      remove.style.background = "var(--bg-button)";
    });
    remove.addEventListener("click", () => {
      removeRequested = true;
      /** @type {HTMLElement | null} */ (
        document.querySelector(".cb-dialog .cb-dialog-btn.primary")
      )?.click();
    });
    wrap.appendChild(remove);
  }

  const ok = await customDialog({ title: anchor ? "Edit Link" : "Insert Link", body: wrap });
  if (!ok) {
    editor.focus();
    return;
  }

  if (anchor && removeRequested) {
    // Replace the <a> with its own text content.
    const text = document.createTextNode(anchor.textContent);
    anchor.replaceWith(text);
    scheduleSave(entry);
    return;
  }

  const url = sanitizeLinkUrl(urlInput.value);
  if (!url) {
    editor.focus();
    return;
  }
  const text = (textInput.value || url).trim();

  editor.focus();
  restoreRange(entry.root, savedRange);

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
    insertNodeAtRange(entry.root, editor, a, savedRange);
  }
  scheduleSave(entry);
  updateStatus(entry);
}

function findAncestorAnchor(node, editor) {
  let cur = node;
  while (cur && cur !== editor) {
    if (cur.nodeType === 1 && cur.tagName === "A") return cur;
    cur = cur.parentNode;
  }
  return null;
}

// Allowlist of safe link protocols. Anything else (javascript:, data:,
// vbscript:, file:) is rejected at insert time AND at sanitize time
// (see setEditorContent below). Relative paths and fragment links
// pass through. Registered custom schemes (see js/url-schemes.js) are
// also allowed — clicks on them are dispatched via dispatchUrl().
function sanitizeLinkUrl(raw) {
  const url = (raw || "").trim();
  if (!url) return null;
  if (/^(#|\/|\.{0,2}\/)/.test(url)) return url; // relative / fragment
  if (/^(https?|mailto|tel):/i.test(url)) return url;
  const parsed = parseSchemeUrl(url);
  if (parsed && hasScheme(parsed.scheme)) return url;
  return null;
}

// Document-level (light-DOM) half of the print stylesheet. The app's own
// style.css is adopted into the window's shadow root, so it can only reach
// the editor body + chrome inside the shadow (those rules use :host(.printing)
// — see the @media print block there). The rules below target nodes that live
// OUTSIDE the shadow — <html>, <body>, sibling windows/desktop chrome, the
// light-DOM cb-titlebar, the cb-window frame, and the cb-body shadow host —
// so they can't be expressed from inside the shadow and have to be injected
// at the document level. Idempotent: only added once, the first time a page
// window prints.
const PRINT_STYLE_ID = "cb-page-print-style";
const PRINT_DOC_CSS = `
@media print {
  html.write-printing,
  html.write-printing body {
    background: #fff !important;
    overflow: visible !important;
  }
  html.write-printing body > *:not(cb-window),
  html.write-printing cb-window:not(.printing) {
    display: none !important;
  }
  html.write-printing cb-window.printing {
    position: static !important;
    width: auto !important;
    height: auto !important;
    max-width: none !important;
    max-height: none !important;
    box-shadow: none !important;
    border: none !important;
    background: #fff !important;
    overflow: visible !important;
    transform: none !important;
  }
  html.write-printing cb-window.printing cb-titlebar {
    display: none !important;
  }
  /* Let the cb-body shadow host (and its chrome) flow naturally so the
     editor content paginates instead of being clipped to the window box. */
  html.write-printing cb-window.printing cb-body {
    display: block !important;
    position: static !important;
    width: auto !important;
    height: auto !important;
    max-height: none !important;
    overflow: visible !important;
    background: #fff !important;
  }
  @page { margin: 0.75in; }
}`;

function ensurePrintStyle() {
  if (document.getElementById(PRINT_STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = PRINT_STYLE_ID;
  style.textContent = PRINT_DOC_CSS;
  document.head.appendChild(style);
}

// Mark the window as the print target, fire the browser dialog, and
// drop the marker once printing finishes (or the dialog is dismissed).
// Two layers cooperate: `.write-printing` on <html> + `.printing` on the
// cb-window drive the document-level sheet (hide everything else, flatten
// the window frame); `.printing` on the cb-body shadow host activates the
// shadow-adopted :host(.printing) rules that style the editor body.
function printEntry(entry) {
  if (!entry.win) return;
  ensurePrintStyle();
  const host = entry.root?.host || null; // cb-body (shadow host)
  entry.win.classList.add("printing");
  host?.classList.add("printing");
  document.documentElement.classList.add("write-printing");
  const cleanup = () => {
    entry.win.classList.remove("printing");
    host?.classList.remove("printing");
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
  // Safari does not always fire afterprint when the dialog is cancelled;
  // double-cleanup on next tick covers that case.
  setTimeout(cleanup, 0);
}

function clearImageSelection(editor) {
  for (const el of editor.querySelectorAll("svg.fancytext.selected, img.clipart.selected")) {
    el.classList.remove("selected");
  }
}

// Insert `node` at the saved Range (or at end of editor if range is null
// or no longer valid). Surrounds the node with zero-width-space sentinels
// so the caret can land on either side — contenteditable otherwise
// refuses to place the caret adjacent to an inline SVG block.
// `root` is the editor's content root (the window's shadow root) so the
// Selection is resolved shadow-aware on Safari/Firefox — document.getSelection
// would otherwise report the shadow host, not the in-editor caret.
function insertNodeAtRange(root, editor, node, range) {
  const useRange = range && editor.contains(range.startContainer) ? range : null;
  const sel = editorSelection(root);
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
  // Place caret after the trailing sentinel.
  const place = document.createRange();
  place.setStartAfter(after);
  place.collapse(true);
  sel.removeAllRanges();
  sel.addRange(place);
}

// Refresh reactive is-active flags + block-style select to match the
// browser's current command state for the live selection. Driven by
// selectionchange + after every toolbar click.
function refreshActiveState(entry) {
  const next = {};
  for (const spec of [...TEXT_FORMAT_BTNS, ...PARA_FORMAT_BTNS, ...LIST_INDENT_BTNS, ...UNDO_REDO_BTNS]) {
    try {
      next[spec.cmd] = !!document.queryCommandState(spec.cmd);
    } catch {
      next[spec.cmd] = false;
    }
  }
  entry.state.activeCmds = next;
  let cur = "";
  try {
    cur = (document.queryCommandValue("formatBlock") || "").toUpperCase();
  } catch {
    /* swallow */
  }
  // Browsers return either 'h1' or '<h1>' — normalize both. Empty
  // string (or 'div') means "no block style applied" → Paragraph.
  cur = cur.replace(/[<>]/g, "");
  if (!cur || cur === "DIV") cur = "P";
  if (BLOCK_STYLES.some((b) => b.value === cur)) entry.state.blockStyle = cur;
}

function applyWritability(entry) {
  if (!entry.editor) return;
  const writable = isWritablePath(entry.state.path);
  entry.state.writable = writable;
  entry.editor.setAttribute("contenteditable", writable ? "true" : "false");
  // Banner text is owned by setBanner; for read-only files we want the
  // default "lives on another machine" message.
  if (!writable) {
    setBanner(entry, "Read only — this file lives on another machine.");
  } else {
    setBanner(entry, null);
  }
}

function updateTitle(entry) {
  if (!entry.win) return;
  entry.win.setTitle(pathLabel(entry.state.path));
}

async function loadInto(entry) {
  let body = "";
  try {
    const rec = await readById(entry.id);
    body = rec?.body || "";
  } catch {
    body = "";
  }
  if (entry.editor) setEditorContent(entry.editor, body);
}

// Replace the editor's contents with sanitized DOM built from `html`.
// We never assign `innerHTML` directly — DOMParser builds the fragment
// off-document, we strip dangerous nodes/attributes, then move the
// vetted children into the editor with appendChild. Docs round-trip
// through the VFS and could arrive from a peer, so this guards against
// `<script>`, inline event handlers, and `javascript:` URLs.
//
// <img> elements are only kept if their src is a bundled SVG data: URL
// or an /img/clipart/ path — the editor never inserts arbitrary
// remote images, so anything else came from a hostile paste/peer.
function setEditorContent(editor, html) {
  while (editor.firstChild) editor.removeChild(editor.firstChild);
  if (!html) return;
  const doc = new DOMParser().parseFromString(html, "text/html");
  sanitizeBody(doc.body);
  for (const node of Array.from(doc.body.childNodes)) editor.appendChild(node);
}

// Parse `html`, sanitize, and return a DocumentFragment of the result.
// Used by the paste handler so external markup goes through the same
// rules as VFS-round-tripped markup.
function sanitizeFragment(html) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  sanitizeBody(doc.body);
  const frag = document.createDocumentFragment();
  for (const node of Array.from(doc.body.childNodes)) frag.appendChild(node);
  return frag;
}

// Mutates `body` in place: removes script-like nodes, strips disallowed
// <img> and <a href>, drops on* event-handler attributes, and rejects
// javascript: URLs. Shared by setEditorContent and sanitizeFragment.
function sanitizeBody(body) {
  for (const node of body.querySelectorAll("script, iframe, object, embed, link, meta, style")) {
    node.remove();
  }
  for (const img of body.querySelectorAll("img")) {
    if (!isAllowedClipartSrc(img.getAttribute("src"))) img.remove();
  }
  for (const a of body.querySelectorAll("a[href]")) {
    if (!sanitizeLinkUrl(a.getAttribute("href"))) a.removeAttribute("href");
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

function isAllowedClipartSrc(src) {
  if (!src) return false;
  // Picker insertions are inlined as data: URLs; the bundle-path branch covers
  // any doc that references the shared bundle directly. Accept the relative
  // form (subpath-safe) as well as the legacy root-absolute form.
  if (src.startsWith("img/clipart/") || src.startsWith("/img/clipart/")) return true;
  return /^data:image\/svg\+xml;base64,[A-Za-z0-9+/=]+$/.test(src);
}

function flushSave(entry) {
  if (entry.saveTimer) {
    clearTimeout(entry.saveTimer);
    entry.saveTimer = null;
  }
  if (!entry.editor || !entry.id) return;
  if (entry.state.writable === false) return;
  // editor.innerHTML reads, not assigns — safe. Find highlights are
  // presentation-only and stripped through a clone so the live panel
  // isn't disturbed mid-search.
  writeById(entry.id, { type: "page", creator: "page", body: serializeBody(entry.editor) }).catch(
    (err) => {
      console.error("[page] save failed:", err);
      showSaveErrorToast(entry, err);
    },
  );
}

function showSaveErrorToast(entry, err) {
  const toast = document.createElement("div");
  toast.className = "cb-toast";
  const msg =
    err && err.code === "EROFS"
      ? `"${pathLabel(entry.state.path)}" is read-only — changes not saved.`
      : `Could not save "${pathLabel(entry.state.path)}".`;
  toast.textContent = msg;
  document.body.appendChild(toast);
  setTimeout(() => toast.remove(), 5000);
}

// Read the editor body for persistence. Strips the find panel's
// presentation-only highlight spans via a cloned subtree so the live
// editor (and an open find panel's match list) isn't mutated.
function serializeBody(editor) {
  if (!editor.querySelector("span.write-find-hit")) return editor.innerHTML;
  const clone = editor.cloneNode(true);
  for (const span of clone.querySelectorAll("span.write-find-hit")) {
    const parent = span.parentNode;
    while (span.firstChild) parent.insertBefore(span.firstChild, span);
    parent.removeChild(span);
  }
  return clone.innerHTML;
}

function scheduleSave(entry) {
  // Push live edits to collab peers immediately (the file save below is
  // debounced; peers shouldn't wait on it). No-op unless a session is on.
  if (entry.shareMod?.isSharing(entry)) entry.shareMod.pushLocal(entry);
  // Record an undo step (no-op during a collab session — see history gate).
  entry.history?.commit();
  if (entry.saveTimer) clearTimeout(entry.saveTimer);
  entry.saveTimer = setTimeout(() => flushSave(entry), SAVE_DEBOUNCE_MS);
}

// Single owner of the read-only banner: null hides it, a string shows it.
// Used for both file-readonly and collab connecting/disconnected states.
function setBanner(entry, text) {
  if (text) {
    entry.state.bannerText = text;
    entry.state.bannerVisible = true;
  } else {
    entry.state.bannerVisible = false;
  }
}

function updateStatus(entry) {
  const { words, chars } = countDoc(entry.editor);
  entry.state.wordsText = words + (words === 1 ? " word" : " words");
  entry.state.charsText = chars + (chars === 1 ? " char" : " chars");
  // Reading time at ~225 wpm. Floor < 1 min reads as "<1 min" so a
  // sub-minute doc doesn't disappear into "0 min".
  const mins = words / 225;
  entry.state.readTimeText = mins < 1 ? "<1 min" : Math.round(mins) + " min";
  entry.state.pathText = entry.state.path || "";
}

function countDoc(editor) {
  if (!editor) return { words: 0, chars: 0 };
  const text = (editor.innerText || "").trim();
  if (!text) return { words: 0, chars: 0 };
  const words = text.split(/\s+/).filter(Boolean).length;
  return { words, chars: text.length };
}

function pathLabel(path) {
  if (!path) return "Page";
  const base = path.slice(path.lastIndexOf("/") + 1);
  return base || "Page";
}

// Walk from /Home down to the parent of `path`, mkdir-ing each segment.
// mkdir is idempotent in userFS so existing folders are no-ops.
async function ensureParentFolders(path) {
  const parts = path.split("/").slice(1, -1); // drop leading '' and the file name
  let cur = "";
  for (const seg of parts) {
    cur += "/" + seg;
    if (cur === "/Home") continue; // always present
    try {
      await vfsMkdir(cur);
    } catch (err) {
      // mkdir on an existing folder throws on some backends — ignore.
      if (err?.code !== "EEXIST" && err?.code !== "EISDIR") throw err;
    }
  }
}
