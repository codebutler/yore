// Page — rich-text word processor. One window per open file path,
// keyed by VFS inode id (survives renames via followById). Saves are
// debounced like Notes; HTML body is stored verbatim in the VFS entry.
// (Internal CSS / DOM uses `write-*` class names — historical, predates
// the app's rename from Write → Doc → Page; kept to avoid a sprawling
// stylesheet churn.)

import { importCss } from "../../css-import.js";
// Adopted into this window's shadow root by mountWindow (via the manifest's
// `styles`), not the global document — the window is isolated, so the page's
// CSS can't leak in and ours can't leak out. Tokens/cursor vars still inherit
// through the boundary; the shared base + glyphs come from js/app-styles.js.
// Kept as a promise; resolveAppSheets awaits it.
const styleSheet = importCss(import.meta.url, "./style.css");

import { showWindowGroup, hideWindowGroup, TOPIC_BEFORE_CLOSE } from "../../window-actions.js";
import { on as busOn } from "../../bus.js";
import { mountWindow, getAllInstanceWindows } from "../../app-mount.js";
import { loadTemplate } from "../../template-loader.js";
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
    entry.shareStatus?.set({ role, state, memberCount, hostName });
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
    entry.shareStatus?.clear();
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
      styles: [styleSheet],
      body: () => loadTemplate("js/apps/page/template.html", "tpl-page"),
      setup: (mountedWin, root) => {
        const entry = {
          win: mountedWin,
          root,
          editor: null,
          status: null,
          banner: null,
          saveTimer: null,
          id: null,
          path: null,
          isPeer: true,
        };
        mountedWin._instance = entry;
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
      styles: [styleSheet],
      body: () => loadTemplate("js/apps/page/template.html", "tpl-page"),
      setup: (mountedWin, root) => {
        const entry = {
          win: mountedWin,
          root,
          editor: null,
          status: null,
          banner: null,
          saveTimer: null,
          id,
          path: entryStat.path,
        };
        mountedWin._instance = entry;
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

function wirePageWindow(entry, opts = {}) {
  entry.editor = entry.root.querySelector("#write-editor");
  entry.banner = entry.root.querySelector(".write-banner");
  entry.status = entry.root.querySelector(".write-status");
  // The toolbar split into two cb-toolbars (text format + paragraph/doc),
  // so scope toolbar queries to the wrapping .write-body. All toolbar
  // classes are unique within the body so the single-element querySelector
  // calls still resolve correctly.
  entry.toolbar = entry.root.querySelector(".write-body");
  // Collab status chip — hidden until a session starts; click toggles the
  // collab-info dialog. collabRead/collabWrite let the binding read/apply
  // the editor body through the app's own sanitizer.
  entry.shareStatus = entry.root.querySelector("cb-share-status");
  entry.shareStatus?.addEventListener("click", () => entry.shareInfo?.toggle());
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
  // Document menu's "Revert to ▸" (VFS version history). Disabled during
  // collab — a whole-doc restore would clobber peers. apply() reloads the
  // restored record through the same sanitize path as a normal open, then
  // re-baselines undo history on it.
  entry.win._revert = {
    enabled: () => !entry.shareMod?.isSharing(entry) && entry.writable !== false,
    flush: () => flushSave(entry),
    apply: async () => {
      await loadInto(entry);
      updateStatus(entry);
      entry.history.sync();
    },
  };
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
  wireToolbar(entry);
  entry.editor.addEventListener("input", () => {
    markDocumentEdited(entry.win);
    scheduleSave(entry);
    updateStatus(entry);
  });
  entry.editor.addEventListener("blur", () => flushSave(entry));
  if (opts.peer) return;
  entry.unfollow = followById(
    entry.id,
    /** @type {any} */ ({
      onPath: (newPath) => {
        entry.path = newPath;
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

// Toolbar tooltips. The window is isolated, so the global `data-tooltip`
// scraper (which delegates on the document) can't see elements inside the
// shadow root — wire each one directly via the per-element tooltip() API.
// Keyed by selector so the text lives here, not as `data-tooltip` attrs in
// the (shadow-sealed) template.
const TOOLBAR_TOOLTIPS = [
  [".write-block-style", "Paragraph style"],
  [".write-font-family", "Font"],
  [".write-font-size", "Size"],
  ['.write-btn[data-cmd="bold"]', "Bold"],
  ['.write-btn[data-cmd="italic"]', "Italic"],
  ['.write-btn[data-cmd="underline"]', "Underline"],
  ['.write-btn[data-cmd="strikeThrough"]', "Strikethrough"],
  ['.write-btn[data-cmd="subscript"]', "Subscript"],
  ['.write-btn[data-cmd="superscript"]', "Superscript"],
  [".write-color", "Color"],
  ['.write-btn[data-cmd="justifyLeft"]', "Align left"],
  ['.write-btn[data-cmd="justifyCenter"]', "Align center"],
  ['.write-btn[data-cmd="justifyRight"]', "Align right"],
  ['.write-btn[data-cmd="insertUnorderedList"]', "Bulleted list"],
  ['.write-btn[data-cmd="insertOrderedList"]', "Numbered list"],
  ['.write-btn[data-cmd="outdent"]', "Decrease indent"],
  ['.write-btn[data-cmd="indent"]', "Increase indent"],
  [".write-link-btn", "Insert / edit link"],
  [".write-fancytext-btn", "Insert FancyText"],
  [".write-clipart-btn", "Insert Clipart"],
  ['.write-btn[data-cmd="undo"]', "Undo"],
  ['.write-btn[data-cmd="redo"]', "Redo"],
  [".write-find-btn", "Find & replace (Ctrl/⌘+F)"],
  [".write-print-btn", "Print (Ctrl/⌘+P)"],
];

function wireToolbarTooltips(tb) {
  for (const [sel, text] of TOOLBAR_TOOLTIPS) {
    const el = tb.querySelector(sel);
    if (el) tooltip(el, text);
  }
}

// Toolbar uses document.execCommand — deprecated but still universally
// supported, and the only zero-build option for inline rich-text editing.
// Each button keeps focus on the editor so the command runs against the
// live selection (mousedown→preventDefault prevents the click from
// stealing focus, then the click handler runs the command).
function wireToolbar(entry) {
  const tb = entry.toolbar;
  if (!tb) return;
  const editor = entry.editor;

  wireToolbarTooltips(tb);

  for (const btn of tb.querySelectorAll(".write-btn[data-cmd]")) {
    const cmd = btn.dataset.cmd;
    btn.addEventListener("mousedown", (e) => e.preventDefault());
    btn.addEventListener("click", () => {
      editor.focus();
      document.execCommand(cmd, false, null);
      refreshActiveState(entry);
    });
  }

  const blockStyle = tb.querySelector(".write-block-style");
  blockStyle?.addEventListener("change", () => {
    editor.focus();
    // formatBlock takes either '<H1>' or 'H1' depending on the browser —
    // angle-bracketed form works in every engine we care about.
    document.execCommand("formatBlock", false, "<" + blockStyle.value + ">");
  });

  const fontFamily = tb.querySelector(".write-font-family");
  fontFamily?.addEventListener("change", () => {
    editor.focus();
    document.execCommand("fontName", false, fontFamily.value);
  });

  const fontSize = tb.querySelector(".write-font-size");
  fontSize?.addEventListener("change", () => {
    editor.focus();
    document.execCommand("fontSize", false, fontSize.value);
  });

  const color = tb.querySelector(".write-color");
  color?.addEventListener("input", () => {
    editor.focus();
    document.execCommand("foreColor", false, color.value);
  });

  const ftBtn = tb.querySelector(".write-fancytext-btn");
  ftBtn?.addEventListener("click", async () => {
    // Save the current Range before the dialog steals focus.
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
  });

  const linkBtn = tb.querySelector(".write-link-btn");
  linkBtn?.addEventListener("click", () => openLinkDialog(entry));

  const findBtn = tb.querySelector(".write-find-btn");
  findBtn?.addEventListener("click", async () => {
    const { openFind } = await import("./find.js");
    openFind(entry);
  });

  const printBtn = tb.querySelector(".write-print-btn");
  printBtn?.addEventListener("click", () => printEntry(entry));

  // Cmd/Ctrl+F (and Cmd/Ctrl+H for replace) toggles the find panel.
  // Listen on the editor + the panel area so the shortcut works
  // whether focus is in the editor body or the find inputs.
  entry.editor.addEventListener("keydown", async (e) => {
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

  const cpBtn = tb.querySelector(".write-clipart-btn");
  cpBtn?.addEventListener("click", async () => {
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
  });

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
    if (entry.writable === false) return;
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
    // `pager:xyz` natively, so route through the in-app dispatcher.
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

function refreshActiveState(entry) {
  const tb = entry.toolbar;
  if (!tb) return;
  for (const btn of tb.querySelectorAll(".write-btn[data-cmd]")) {
    const cmd = btn.dataset.cmd;
    try {
      btn.dataset.active = String(!!document.queryCommandState(cmd));
    } catch {
      /* unsupported command — leave alone */
    }
  }
  const blockStyle = tb.querySelector(".write-block-style");
  if (blockStyle) {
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
    const opt = blockStyle.querySelector(`option[value="${cur}"]`);
    if (opt) blockStyle.value = cur;
  }
}

function applyWritability(entry) {
  if (!entry.editor) return;
  const writable = isWritablePath(entry.path);
  entry.writable = writable;
  entry.editor.setAttribute("contenteditable", writable ? "true" : "false");
  if (entry.banner) entry.banner.hidden = writable;
  if (entry.toolbar) {
    for (const el of entry.toolbar.querySelectorAll("button, select, cb-select, input")) {
      el.disabled = !writable;
    }
  }
}

function updateTitle(entry) {
  if (!entry.win) return;
  entry.win.setTitle(pathLabel(entry.path));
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
  if (entry.writable === false) return;
  // editor.innerHTML reads, not assigns — safe. Find highlights are
  // presentation-only and stripped through a clone so the live panel
  // isn't disturbed mid-search.
  // Returned so the document menu's Revert flow can await the flush
  // before restoring a version (fire-and-forget callers ignore it).
  return writeById(entry.id, {
    type: "page",
    creator: "page",
    body: serializeBody(entry.editor),
  }).catch((err) => {
    console.error("[page] save failed:", err);
    showSaveErrorToast(entry, err);
  });
}

function showSaveErrorToast(entry, err) {
  const toast = document.createElement("div");
  toast.className = "cb-toast";
  const msg =
    err && err.code === "EROFS"
      ? `"${pathLabel(entry.path)}" is read-only — changes not saved.`
      : `Could not save "${pathLabel(entry.path)}".`;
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
  if (!entry.banner) return;
  if (text) {
    entry.banner.textContent = text;
    entry.banner.hidden = false;
  } else {
    entry.banner.hidden = true;
  }
}

function updateStatus(entry) {
  if (!entry.status) return;
  const wordsEl = entry.status.querySelector(".write-words");
  const charsEl = entry.status.querySelector(".write-chars");
  const readEl = entry.status.querySelector(".write-readtime");
  const pathEl = entry.status.querySelector(".write-path");
  const { words, chars } = countDoc(entry.editor);
  if (wordsEl) wordsEl.textContent = words + (words === 1 ? " word" : " words");
  if (charsEl) charsEl.textContent = chars + (chars === 1 ? " char" : " chars");
  // Reading time at ~225 wpm. Floor < 1 min reads as "<1 min" so a
  // sub-minute doc doesn't disappear into "0 min".
  if (readEl) {
    const mins = words / 225;
    readEl.textContent = mins < 1 ? "<1 min" : Math.round(mins) + " min";
  }
  if (pathEl) pathEl.textContent = entry.path || "";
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
