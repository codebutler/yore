// Page — rich-text word processor. One window per open file path,
// keyed by VFS inode id (survives renames via followById). Saves are
// debounced like Notes; HTML body is stored verbatim in the VFS entry.
// (Internal CSS / DOM uses `write-*` class names — historical, predates
// the app's rename from Write → Doc → Page; kept to avoid a sprawling
// stylesheet churn.)
//
// Real-port to pc-ui: defineApp is singleton-only and doesn't fit a
// multi-instance document app, so Page drives mountWindow directly per
// file but builds each window's body declaratively via h() / VStack /
// Statusbar. Reactive state (createMutable on the entry) drives the
// banner text, statusbar counts, toolbar [is-active] flags, font/block
// selects, and color picker. The contenteditable editor host, find.js
// panel insertion, float.js popover, and cb-share-status are imperative
// — their APIs are inherently DOM-mutation based — and wired through
// ref callbacks.

import { createMutable, createEffect } from "solid-js";
import { importCss, h, VStack, Statusbar } from "pc-ui";
import { render } from "../../lib/pc-ui-dom/renderer.js";
import { activeWin } from "../../lib/pc-ui-dom/active-win.js";
import { activeCss } from "../../lib/pc-ui-dom/active-emotion.js";
import { makeEmotionInstance } from "../../lib/pc-ui-dom/emotion-css.js";

// pc-ui's body wrapper sheet (defineApp's default; multi-instance apps
// can't use defineApp, but they still want the same `.pcui-app-body`
// reset/flex column behavior since the body component uses it).
const appBodySheet = importCss(import.meta.url, "../../lib/pc-ui-styles/app-body.css");

// Adopted into this window's shadow root by mountWindow (via the manifest's
// `styles`), not the global document — the window is isolated, so the page's
// CSS can't leak in and ours can't leak out. Tokens/cursor vars still inherit
// through the boundary; the shared base + glyphs come from js/app-styles.js.
// Kept as a promise; resolveAppSheets awaits it.
const styleSheet = importCss(import.meta.url, "./style.css");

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
  { cmd: "bold", icon: "px-bold-solid", title: "Bold" },
  { cmd: "italic", icon: "px-italics-solid", title: "Italic" },
  { cmd: "underline", icon: "px-underline-solid", title: "Underline" },
  { cmd: "strikeThrough", icon: "px-strike-solid", title: "Strikethrough" },
  { cmd: "subscript", icon: "px-chevron-down", title: "Subscript" },
  { cmd: "superscript", icon: "px-chevron-up", title: "Superscript" },
];

// Format-button specs for the second toolbar (paragraph + structure).
const PARA_FORMAT_BTNS = [
  { cmd: "justifyLeft", icon: "px-text-align-left", title: "Align left" },
  { cmd: "justifyCenter", icon: "px-text-align-center", title: "Align center" },
  { cmd: "justifyRight", icon: "px-text-align-right", title: "Align right" },
];
const LIST_INDENT_BTNS = [
  { cmd: "insertUnorderedList", icon: "px-bulletlist", title: "Bulleted list" },
  { cmd: "insertOrderedList", icon: "px-numbered-list", title: "Numbered list" },
  { cmd: "outdent", icon: "px-outdent", title: "Decrease indent" },
  { cmd: "indent", icon: "px-indent", title: "Increase indent" },
];
const UNDO_REDO_BTNS = [
  { cmd: "undo", icon: "px-undo", title: "Undo" },
  { cmd: "redo", icon: "px-redo", title: "Redo" },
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
      styles: [appBodySheet, styleSheet],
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
      styles: [appBodySheet, styleSheet],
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

// ── declarative body component ────────────────────────────────────────

function PageBody(entry) {
  const state = entry.state;

  return h(
    "div",
    {
      class: "write-body",
      ref: (el) => {
        entry.bodyEl = el;
        // Toolbar queries (find.js, float.js) used to scope themselves to
        // .write-body; the editor's parent is now this same div, which is
        // what they need.
        entry.toolbar = el;
      },
    },
    h("div", {
      class: "write-banner",
      hidden: () => !state.bannerVisible,
      text: () => state.bannerText || "",
    }),
    h(
      "cb-toolbar",
      { class: "write-toolbar" },
      blockStyleSelect(entry),
      fontFamilySelect(entry),
      fontSizeSelect(entry),
      h("span", { class: "write-divider" }),
      ...TEXT_FORMAT_BTNS.map((spec) => cmdBtn(entry, spec)),
      h("span", { class: "write-divider" }),
      colorInput(entry),
    ),
    h(
      "cb-toolbar",
      { class: "write-toolbar write-toolbar-2" },
      ...PARA_FORMAT_BTNS.map((spec) => cmdBtn(entry, spec)),
      h("span", { class: "write-divider" }),
      ...LIST_INDENT_BTNS.map((spec) => cmdBtn(entry, spec)),
      h("span", { class: "write-divider" }),
      iconBtn({
        className: "write-btn write-link-btn",
        icon: "px-link",
        title: "Insert / edit link",
        onClick: () => openLinkDialog(entry),
        disabled: () => !state.writable,
      }),
      iconBtn({
        className: "write-btn write-fancytext-btn",
        icon: "px-sparkles",
        title: "Insert FancyText",
        onClick: () => insertFancyText(entry),
        disabled: () => !state.writable,
      }),
      iconBtn({
        className: "write-btn write-clipart-btn",
        icon: "px-image",
        title: "Insert Clipart",
        onClick: () => insertClipart(entry),
        disabled: () => !state.writable,
      }),
      h("span", { class: "write-divider" }),
      ...UNDO_REDO_BTNS.map((spec) => cmdBtn(entry, spec)),
      h("span", { class: "write-spacer" }),
      iconBtn({
        className: "write-btn write-find-btn",
        icon: "px-search",
        title: "Find & replace (Ctrl/⌘+F)",
        onClick: async () => {
          const { openFind } = await import("./find.js");
          openFind(entry);
        },
      }),
      iconBtn({
        className: "write-btn write-print-btn",
        icon: "px-printer",
        title: "Print (Ctrl/⌘+P)",
        onClick: () => printEntry(entry),
      }),
    ),
    h("div", {
      class: "write-editor",
      id: "write-editor",
      contenteditable: "true",
      spellcheck: "false",
      ref: (el) => {
        entry.editor = el;
      },
    }),
    Statusbar(
      { className: "write-status" },
      h(
        "span",
        { class: "write-count" },
        h("span", { class: "write-words", text: () => state.wordsText }),
        h("span", { class: "write-chars", text: () => state.charsText }),
        h("span", { class: "write-readtime", text: () => state.readTimeText }),
      ),
      h("span", { class: "write-path", text: () => state.pathText }),
      h("cb-share-status", {
        hidden: true,
        ref: (el) => {
          entry.shareStatusEl = el;
          el.addEventListener("click", () => entry.shareInfo?.toggle());
        },
      }),
    ),
  );
}

// Toolbar button bound to an execCommand. The is-active class follows
// state.activeCmds[cmd], refreshed on selectionchange + after each
// command.
function cmdBtn(entry, { cmd, icon, title }) {
  return iconBtn({
    className: () => "write-btn" + (entry.state.activeCmds[cmd] ? " is-active" : ""),
    "data-cmd": cmd,
    icon,
    title,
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
  const { className, icon, title, onClick, onMouseDown, disabled, ref, ...rest } = opts;
  return h(
    "button",
    {
      type: "button",
      class: className,
      onClick,
      onMouseDown,
      disabled,
      ref: (el) => {
        if (title) tooltip(el, title);
        if (typeof ref === "function") ref(el);
      },
      ...rest,
    },
    h("span", { class: "px-icon " + icon }),
  );
}

function blockStyleSelect(entry) {
  return h("cb-select", {
    class: "write-block-style",
    disabled: () => !entry.state.writable,
    ref: (el) => {
      tooltip(el, "Paragraph style");
      /** @type {any} */ (el).options = BLOCK_STYLES;
      /** @type {any} */ (el).value = entry.state.blockStyle;
      el.addEventListener("change", (e) => {
        const value = /** @type {any} */ (e).detail.value;
        entry.editor?.focus();
        // formatBlock takes either '<H1>' or 'H1' depending on the browser —
        // angle-bracketed form works in every engine we care about.
        document.execCommand("formatBlock", false, "<" + value + ">");
      });
      createEffect(() => {
        if (/** @type {any} */ (el).value !== entry.state.blockStyle) {
          /** @type {any} */ (el).value = entry.state.blockStyle;
        }
      });
    },
  });
}

function fontFamilySelect(entry) {
  return h("cb-select", {
    class: "write-font-family",
    disabled: () => !entry.state.writable,
    ref: (el) => {
      tooltip(el, "Font");
      /** @type {any} */ (el).options = FONT_FAMILIES;
      /** @type {any} */ (el).value = entry.state.fontFamily;
      el.addEventListener("change", (e) => {
        const value = /** @type {any} */ (e).detail.value;
        entry.editor?.focus();
        document.execCommand("fontName", false, value);
      });
    },
  });
}

function fontSizeSelect(entry) {
  return h("cb-select", {
    class: "write-font-size",
    disabled: () => !entry.state.writable,
    ref: (el) => {
      tooltip(el, "Size");
      /** @type {any} */ (el).options = FONT_SIZES;
      /** @type {any} */ (el).value = entry.state.fontSize;
      el.addEventListener("change", (e) => {
        const value = /** @type {any} */ (e).detail.value;
        entry.editor?.focus();
        document.execCommand("fontSize", false, value);
      });
    },
  });
}

function colorInput(entry) {
  return h("input", {
    class: "write-color",
    type: "color",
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
async function openLinkDialog(entry) {
  const editor = entry.editor;
  const savedRange = savedRangeWithin(entry.root, editor);

  const anchor = savedRange ? findAncestorAnchor(savedRange.startContainer, editor) : null;
  const selectionText = savedRange ? savedRange.toString() : "";

  const wrap = document.createElement("div");
  wrap.className = "write-link-dialog";

  const textLabel = document.createElement("label");
  textLabel.textContent = "Text";
  textLabel.className = "write-link-label";
  const textInput = document.createElement("input");
  textInput.type = "text";
  textInput.className = "write-link-input";
  textInput.value = anchor ? anchor.textContent : selectionText;
  textInput.placeholder = "Link text";

  const urlLabel = document.createElement("label");
  urlLabel.textContent = "URL";
  urlLabel.className = "write-link-label";
  const urlInput = document.createElement("input");
  urlInput.type = "url";
  urlInput.className = "write-link-input";
  urlInput.value = anchor?.getAttribute("href") || "";
  urlInput.placeholder = "https://…";

  wrap.append(textLabel, textInput, urlLabel, urlInput);

  // Remove-link affordance only makes sense when editing an existing link.
  let removeRequested = false;
  if (anchor) {
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "write-link-remove";
    remove.textContent = "Remove link";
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
