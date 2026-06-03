// Weave — the authoring side of the in-world web. Edits the pages of
// your one site (/Home/Site, served by net-web) as Markdown, with `<?wren ?>`
// script blocks supported. Surf is the read side; this is the write side.
//
// One fixed site per machine, auto-created — no name, no docroot picker, no
// "create" step. Pages live directly in /Home/Site as `webpage` records.
// Edits auto-save. A live preview runs the page through the same renderer
// the host uses, so scripts (e.g. the hit counter) execute as a visitor sees.

import { importCss } from "../../css-import.js";
// Adopted into the window's shadow root by mountWindow (via `styles`), not
// the global document — the window is isolated.
const styleSheet = importCss(import.meta.url, "./style.css");

import { mountWindow } from "../../app-mount.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { loadTemplate } from "../../template-loader.js";
import {
  list as vfsList,
  stat as vfsStat,
  write as vfsWrite,
  patch as vfsPatch,
  mkdir,
  rename as vfsRename,
  move as vfsMove,
  copy as vfsCopy,
  moveToTrash,
  remove as vfsRemove,
  appFolderIcon,
} from "../../vfs/index.js";
import { promptDialog, confirmDialog, customDialog } from "../../dialog.js";
import { openMenu } from "../../menu.js";
import { openApp } from "../../app-registry.js";
import { getIdentity } from "../../net-fs/identity.js";
import { SITE_ROOT, PUBLIC_ROOT } from "../../net-web/config.js";
import { renderPage } from "../../net-web/render.js";
import { kvSnapshot } from "../../net-web/storage.js";
import { wireIframeNav } from "../../net-web/iframe-nav.js";
import { wrapPageDoc, isHtmlPath } from "../../markdown.js";
import { createCodeEditor } from "../../code-editor.js";
import { tooltip } from "../../tooltip.js";
import { wireSplitter } from "../../splitter.js";

const PREVIEW_DEBOUNCE_MS = 250;
// Editor/preview split as the editor's fraction of the row width, so it
// adapts to window resizes (mirrors the Text app).
const SPLIT_KEY = "cb.weave.previewSplit";
const SPLIT_MIN = 0.2;
const SPLIT_MAX = 0.8;
const TREE_SHOWN_KEY = "cb.weave.treeShown";
function clampSplit(r) {
  return Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, r));
}
function storedSplit() {
  try {
    const r = parseFloat(localStorage.getItem(SPLIT_KEY) || "");
    return Number.isFinite(r) ? clampSplit(r) : 0.5;
  } catch {
    return 0.5;
  }
}
// Map that fires a "change" event after every set/delete/clear. Backs
// Weave's preview store so the Store tab + any future observer refresh
// without the writer (render.js's storeOverlay path, the Store tab's own
// handlers) having to know who's watching. Reads pass through unchanged.
class EventMap extends Map {
  constructor() {
    super();
    this._target = new EventTarget();
  }
  set(k, v) {
    super.set(k, v);
    this._target.dispatchEvent(new Event("change"));
    return this;
  }
  delete(k) {
    const r = super.delete(k);
    this._target.dispatchEvent(new Event("change"));
    return r;
  }
  clear() {
    super.clear();
    this._target.dispatchEvent(new Event("change"));
  }
  // Subscribe to "change" events. Returns an unsubscribe function. Fires
  // synchronously after each mutation; if a mutation burst could cause N
  // redundant renders, coalesce on the subscriber side (queueMicrotask).
  subscribe(fn) {
    const h = () => fn();
    this._target.addEventListener("change", h);
    return () => this._target.removeEventListener("change", h);
  }
}

function starterIndex(hostname) {
  return `# Welcome to ${hostname}

This is the home page of my site. Edit it in Weave — it's plain Markdown.

<?wren
var n = (Store.get("hits") || 0) + 1
Store.set("hits", n)
?>**You are visitor number <?= n ?>.**

The counter above is a \`<?wren ?>\` script. It runs on this machine every
time the page is served, and keeps its tally in a sandboxed store.
`;
}

export function create() {
  let win = null;
  let els = null;
  let editor = null; // CodeMirror instance (createCodeEditor return)
  let pages = [];
  let currentPath = null;
  let previewing = false;
  let saveTimer = null;
  let statusTimer = null;
  let previewTimer = null;
  // The "preview store" — an in-memory shadow of the real IDB that backs
  // every preview render. Lazily seeded from kvSnapshot on first use; renders
  // + Store-tab edits/deletes/clears all operate against it, never the real
  // DB. The author tests against this sandbox; the live KV is inspected from
  // the separate Server app.
  //
  // An EventMap so every mutation (render.js's overlay writes, the Store
  // tab's edit/delete/clear/reseed) fires a "change" event the Store view
  // subscribes to — no polling, no chasing each mutation site with a
  // manual renderStore() call.
  const previewStore = new EventMap();
  let previewStoreSeeded = false;
  let storeRefreshScheduled = false;
  // Tree state: which folders are open, and the folder new items land in
  // (a selected folder, else the open page's folder, else the site root).
  const expanded = new Set();
  let selectedFolder = null;
  let treeVisible = (() => {
    try {
      return localStorage.getItem(TREE_SHOWN_KEY) !== "0";
    } catch {
      return true;
    }
  })();

  function isVisible() {
    return !!(win && win.isConnected && !win.classList.contains("minimized"));
  }

  async function show() {
    await mountWindow({
      app: "weave",
      title: "Weave",
      singleton: true,
      width: 720,
      height: 480,
      isolated: true,
      styles: [styleSheet],
      body: () => loadTemplate("legacy/apps/weave/template.html", "tpl-weave"),
      setup: wireUp,
    });
    await refresh();
    showWindowGroup(win);
  }

  function hide() {
    if (win) hideWindowGroup(win);
  }

  let unsubPreviewStore = null;

  function onQuit() {
    clearTimeout(saveTimer);
    clearTimeout(statusTimer);
    clearTimeout(previewTimer);
    if (editor) editor.destroy();
    editor = null;
    if (unsubPreviewStore) unsubPreviewStore();
    unsubPreviewStore = null;
    win = null;
    els = null;
    pages = [];
    currentPath = null;
    previewing = false;
    selectedFolder = null;
    expanded.clear();
    previewStore.clear();
    previewStoreSeeded = false;
  }

  // Seed the preview store from the real IDB the first time it's read.
  // Idempotent — subsequent renders read + write the accumulated overlay
  // (re-seeding would clobber the user's in-flight test).
  async function ensurePreviewStore() {
    if (previewStoreSeeded) return;
    previewStoreSeeded = true;
    try {
      const real = await kvSnapshot();
      for (const [k, v] of Object.entries(real)) previewStore.set(k, v);
    } catch (e) {
      console.warn("[weave] preview store seed failed:", e);
    }
  }

  function wireUp(mountedWin, root) {
    win = mountedWin;
    els = {
      pages: root.querySelector(".weave-pages"),
      pagesSplitter: /** @type {HTMLElement} */ (root.querySelector(".weave-pages-splitter")),
      treeToggle: /** @type {HTMLButtonElement} */ (root.querySelector(".weave-tree-toggle")),
      text: /** @type {HTMLTextAreaElement} */ (root.querySelector(".weave-text")),
      edit: /** @type {HTMLElement} */ (root.querySelector(".weave-edit")),
      areaWrap: /** @type {HTMLElement} */ (root.querySelector(".weave-area-wrap")),
      splitter: /** @type {HTMLElement} */ (root.querySelector(".weave-splitter")),
      preview: /** @type {HTMLElement} */ (root.querySelector(".weave-preview")),
      previewFrame: /** @type {HTMLIFrameElement} */ (root.querySelector(".weave-preview-frame")),
      statusText: root.querySelector(".weave-status-text"),
      previewToggle: /** @type {HTMLButtonElement} */ (root.querySelector(".weave-preview-toggle")),
      toolbar: root.querySelector(".weave-toolbar"),
      publishBtn: /** @type {HTMLButtonElement} */ (root.querySelector(".weave-publish")),
      devtabs: root.querySelector(".weave-devtabs"),
      store: /** @type {HTMLElement} */ (root.querySelector(".weave-store")),
      request: /** @type {HTMLElement} */ (root.querySelector(".weave-request")),
      console: /** @type {HTMLElement} */ (root.querySelector(".weave-console")),
      consoleBadge: /** @type {HTMLElement} */ (root.querySelector(".console-badge")),
      reqMethod: /** @type {any} */ (root.querySelector(".req-method")),
      reqPath: /** @type {HTMLInputElement} */ (root.querySelector(".req-path")),
      reqQuery: /** @type {HTMLInputElement} */ (root.querySelector(".req-query")),
      reqPost: /** @type {HTMLTextAreaElement} */ (root.querySelector(".req-post")),
    };
    editor = createCodeEditor({
      parent: els.text,
      language: "markdown",
      onChange: () => {
        scheduleSave();
        schedulePreview();
      },
    });
    els.previewToggle.addEventListener("click", () => {
      previewing = !previewing;
      syncPreview();
    });
    wireSplitter(els.splitter, {
      axis: "x",
      getSize: () => els.areaWrap.getBoundingClientRect().width,
      setSize: (px) => {
        const total = els.edit.getBoundingClientRect().width;
        if (total <= 0) return;
        const ratio = clampSplit(px / total);
        applySplit(ratio);
        try {
          localStorage.setItem(SPLIT_KEY, ratio.toFixed(4));
        } catch {}
      },
    });
    // Resizable pages tree (persisted px width) + statusbar toggle.
    wireSplitter(els.pagesSplitter, {
      axis: "x",
      getSize: () => els.pages.getBoundingClientRect().width,
      setSize: (px) => {
        els.pages.style.flex = `0 0 ${px}px`;
        els.pages.style.width = px + "px";
      },
      min: 120,
      max: 360,
      persistKey: "weave.tree.w",
    });
    els.treeToggle.addEventListener("click", () => {
      treeVisible = !treeVisible;
      try {
        localStorage.setItem(TREE_SHOWN_KEY, treeVisible ? "1" : "0");
      } catch {}
      syncTree();
    });
    syncTree();
    els.toolbar.addEventListener("toolbar-action", (/** @type {CustomEvent} */ e) => {
      switch (e.detail.act) {
        case "new":
          newPage(targetDir());
          break;
        case "new-folder":
          newFolder(targetDir());
          break;
        case "view":
          viewInSurf();
          break;
      }
    });
    // Publish is a plain <button> (label + icon + dirty badge), so the
    // cb-toolbar delegate doesn't catch it — wire directly.
    els.publishBtn.addEventListener("click", publishSite);
    // Pages tree: select to open (leaf) or target (branch); right-click for the
    // context menu; drag a page/folder onto a folder (or empty space) to move.
    els.pages.dnd = true;
    els.pages.addEventListener("tree-select", (/** @type {CustomEvent} */ e) => {
      if (e.detail.kind === "leaf") {
        selectedFolder = null;
        selectPage(e.detail.id);
      } else {
        selectedFolder = e.detail.id;
      }
    });
    els.pages.addEventListener("tree-toggle", (/** @type {CustomEvent} */ e) => {
      if (e.detail.expanded) expanded.add(e.detail.id);
      else expanded.delete(e.detail.id);
    });
    els.pages.addEventListener("tree-context", (/** @type {CustomEvent} */ e) =>
      openTreeMenu(e.detail),
    );
    els.pages.addEventListener("tree-move", (/** @type {CustomEvent} */ e) =>
      moveItem(e.detail.sourceId, e.detail.targetId),
    );
    els.pages.addEventListener("keydown", onTreeKeydown);
    // Dev-pane tabs: Preview (iframe) / Store / Request / Console.
    els.devtabs.addEventListener("tab-change", (/** @type {CustomEvent} */ e) => {
      showDevView(e.detail.value);
    });
    // previewStore mutations (render.js's overlay writes during a render,
    // the Store tab's edit/delete/clear/reseed) fire here. Coalesce into one
    // refresh per microtask so a render that writes N keys causes one re-
    // render, not N. Only re-renders if the Store tab is the current view.
    unsubPreviewStore = previewStore.subscribe(() => {
      if (storeRefreshScheduled) return;
      storeRefreshScheduled = true;
      queueMicrotask(() => {
        storeRefreshScheduled = false;
        if (els && els.store && !els.store.hidden) renderStore();
      });
    });
    // Changing any request-simulator field re-renders the preview with the
    // simulated request context.
    for (const el of [els.reqPath, els.reqQuery, els.reqPost]) {
      el.addEventListener("input", schedulePreview);
    }
    els.reqMethod.addEventListener("change", schedulePreview);
    // Forms inside the preview iframe go nowhere on their own (the srcdoc
    // doc has no real URL). The shared iframe-nav helper intercepts the
    // submit, builds the fields, and hands them off here — we translate them
    // into the request simulator and re-render so the user sees the page
    // respond exactly as a visitor would. Whether the Store.set writes
    // persist is determined by the Persistence toggle (Sandboxed / Live).
    wireIframeNav(els.previewFrame, {
      onPost: (fields, action) => routeFormToSimulator("POST", fields, action),
      onGet: (fields, action) => routeFormToSimulator("GET", fields, action),
    });
    updateToggleButton();
  }

  function routeFormToSimulator(method, fields, action) {
    const pairs = Object.entries(fields).map(([k, v]) => `${k}=${v}`);
    els.reqMethod.value = method;
    if (method === "POST") {
      els.reqPost.value = pairs.join("\n");
      els.reqQuery.value = "";
    } else {
      els.reqQuery.value = pairs.join("&");
      els.reqPost.value = "";
    }
    // Empty action means "submit to the current document URL" — for the
    // preview that's the page being rendered. Clear reqPath so the renderer
    // falls back to the current page's rel; without this a stale path from
    // a prior submit (or from a different page) would route the POST to the
    // wrong page.
    els.reqPath.value = action || "";
    doPreview();
  }

  // Show one dev view, hide the rest. The iframe ("preview") keeps its content
  // across switches; the Store view is rebuilt each time it's shown.
  function showDevView(value) {
    const views = {
      preview: els.previewFrame,
      store: els.store,
      request: els.request,
      console: els.console,
    };
    for (const [name, el] of Object.entries(views)) el.hidden = name !== value;
    if (value === "store") renderStore();
  }

  // mkdir each segment of a deep path so the leaf exists. VFS mkdir is
  // single-level; PUBLIC_ROOT (/Home/Library/Web/Public) needs Library and
  // Web stamped first or the write throws ENOENT on the parent.
  async function mkdirp(path, leafIcon) {
    const parts = path.split("/").filter(Boolean);
    let acc = "";
    for (let i = 0; i < parts.length; i++) {
      acc += "/" + parts[i];
      const icon = i === parts.length - 1 ? leafIcon : "px-folder";
      try {
        await mkdir(acc, { icon: appFolderIcon(icon) });
      } catch (e) {
        // EEXIST is fine — anything else is real.
        if (!String(e?.message || "").includes("EEXIST")) {
          console.warn("[weave] mkdirp failed at", acc, e);
        }
      }
    }
  }

  // The one site is auto-created if missing — no UI, no "create" step.
  // Seeds BOTH the authoring tree (SITE_ROOT) and the deployed tree
  // (PUBLIC_ROOT) with the same starter index.md so the site is reachable
  // out of the gate. The first explicit Publish has effectively already
  // happened — net-web serves PUBLIC_ROOT and finds the seed there.
  async function ensureSite() {
    await mkdirp(SITE_ROOT, "px-globe");
    await mkdirp(PUBLIC_ROOT, "px-globe");
    const indexPath = SITE_ROOT + "/index.md";
    const publicIndexPath = PUBLIC_ROOT + "/index.md";
    if (!(await vfsStat(indexPath).catch(() => null))) {
      let hostname = "MY-COMPUTER";
      try {
        hostname = (await getIdentity()).hostname || hostname;
      } catch {}
      const body = starterIndex(hostname);
      const rec = { type: "webpage", icon: "px-file-text", title: "Home", body };
      try {
        await vfsWrite(indexPath, rec);
      } catch (e) {
        console.warn("[weave] index seed failed:", e);
      }
    }
    // Seed the deployed copy if it's missing — even if the SITE_ROOT index
    // already exists (e.g. older site predating the Public split). One-off
    // bootstrap so peers see the starter without a manual Publish.
    if (!(await vfsStat(publicIndexPath).catch(() => null))) {
      const src = await vfsStat(indexPath).catch(() => null);
      if (src) {
        const payload = { ...src };
        for (const k of ["id", "path", "parent", "parentId", "writable", "modifiedAt", "name"]) {
          delete payload[k];
        }
        try {
          await vfsWrite(publicIndexPath, payload);
        } catch (e) {
          console.warn("[weave] public seed failed:", e);
        }
      }
    }
  }

  async function refresh() {
    await ensureSite();
    await renderPageList();
    if (!currentPath || !pages.some((p) => p.path === currentPath)) {
      const idx = pages.find((p) => /^index(\.\w+)?$/i.test(p.name)) || pages[0];
      if (idx) await selectPage(idx.path);
      else {
        currentPath = null;
        editor.setValue("");
        editor.setReadOnly(true);
      }
    }
    updateStatus();
  }

  // Build the cb-tree from the site's folder structure: folders are branches
  // (recursing), pages are leaves. `pages` is rebuilt as a flat list of every
  // page leaf (used for the count + cold-start selection).
  async function buildNodes(dir) {
    let entries = [];
    try {
      entries = await vfsList(dir);
    } catch {}
    const folders = entries
      .filter((e) => e.type === "folder")
      .sort((a, b) => a.name.localeCompare(b.name));
    const files = entries
      .filter((e) => e.type === "webpage" || e.type === "note")
      .sort((a, b) => a.name.localeCompare(b.name));
    const nodes = [];
    for (const f of folders) {
      nodes.push({
        id: f.path,
        label: f.name,
        icon: "px-folder",
        children: await buildNodes(f.path),
      });
    }
    for (const p of files) {
      nodes.push({ id: p.path, label: p.name, icon: "px-file-text" });
      pages.push({ path: p.path, name: p.name });
    }
    return nodes;
  }

  async function renderPageList() {
    pages = [];
    const nodes = await buildNodes(SITE_ROOT);
    els.pages.nodes = nodes;
    els.pages.expanded = expanded;
    if (currentPath) els.pages.value = currentPath;
  }

  async function selectPage(path) {
    currentPath = path;
    els.pages.value = path;
    let rec = null;
    try {
      rec = await vfsStat(path);
    } catch {}
    editor.setValue(rec && typeof rec.body === "string" ? rec.body : "");
    editor.setLanguage(isHtmlPath(path) ? "html" : "markdown");
    editor.setReadOnly(false);
    // Page-specific simulator state (a stale POST body from a form submit on
    // the previous page, an explicit path/query override) doesn't apply to
    // the new page — reset so the preview starts as a plain GET of it.
    resetSimulator();
    if (previewing) doPreview();
    updateStatus();
  }

  // Reset the request simulator to a plain GET of the current page. Programmatic
  // value sets on cb-select / <input> / <textarea> don't fire change events, so
  // this is a silent setter — the caller decides whether to re-render.
  function resetSimulator() {
    if (!els) return;
    els.reqMethod.value = "GET";
    els.reqPath.value = "";
    els.reqQuery.value = "";
    els.reqPost.value = "";
  }

  function scheduleSave() {
    markStatus("Editing…");
    clearTimeout(saveTimer);
    saveTimer = setTimeout(doSave, 500);
  }

  async function doSave() {
    if (!currentPath) return;
    try {
      await vfsPatch(currentPath, { body: editor.getValue() });
      markStatus("Saved");
    } catch (e) {
      console.warn("[weave] save failed:", e);
      markStatus("Save failed");
    }
  }

  async function newPage(dir = SITE_ROOT) {
    // Title + format (Markdown or HTML). The format picks the file extension
    // and starter; HTML pages are authored + rendered as raw HTML (the chrome
    // wrapper still applies), Markdown pages go through the converter.
    const body = document.createElement("div");
    body.className = "cb-prompt-body";
    const label = document.createElement("div");
    label.className = "cb-prompt-label";
    label.textContent = "Page title";
    const input = document.createElement("input");
    input.type = "text";
    input.className = "cb-input-flat";
    input.style.width = "100%";
    input.style.boxSizing = "border-box";
    const fmtRow = document.createElement("label");
    fmtRow.style.cssText = "display:flex;align-items:center;gap:8px;margin-top:10px;";
    const fmtLabel = document.createElement("span");
    fmtLabel.textContent = "Format";
    const select = document.createElement("cb-select");
    for (const [value, text] of [
      ["md", "Markdown"],
      ["html", "HTML"],
    ]) {
      const opt = document.createElement("option");
      opt.value = value;
      opt.textContent = text;
      select.appendChild(opt);
    }
    fmtRow.append(fmtLabel, select);
    body.append(label, input, fmtRow);
    setTimeout(() => input.focus(), 0);

    const ok = await customDialog({ title: "New Page", body, okLabel: "Create" });
    if (!ok) return;
    const ext = /** @type {any} */ (select).value === "html" ? ".html" : ".md";
    await doSave();
    const path = await uniquePagePath(dir, input.value.trim(), ext);
    const name = path
      .split("/")
      .pop()
      .replace(/\.\w+$/, "");
    const starter =
      ext === ".html"
        ? "<h1>" + (name || "New Page") + "</h1>\n<p></p>\n"
        : "# " + (name || "New Page") + "\n\n";
    try {
      await vfsWrite(path, {
        type: "webpage",
        icon: "px-file-text",
        title: name,
        body: starter,
      });
    } catch (e) {
      console.warn("[weave] new page failed:", e);
      return;
    }
    if (dir !== SITE_ROOT) expanded.add(dir);
    await renderPageList();
    await selectPage(path);
    editor.focus();
  }

  // The folder new items land in: an explicitly selected folder, else the open
  // page's folder, else the site root.
  function targetDir() {
    if (selectedFolder) return selectedFolder;
    if (currentPath) {
      const slash = currentPath.lastIndexOf("/");
      return slash > 0 ? currentPath.slice(0, slash) : SITE_ROOT;
    }
    return SITE_ROOT;
  }

  async function newFolder(dir = SITE_ROOT) {
    const name = await promptDialog("Folder name", {
      title: "New Folder",
      okLabel: "Create",
      trim: true,
    });
    if (name == null) return;
    const clean = name.replace(/[/\\]/g, "-").trim() || "Folder";
    let path = dir + "/" + clean;
    let n = 2;
    while (await vfsStat(path).catch(() => null)) path = dir + "/" + clean + " " + n++;
    try {
      await mkdir(path, { icon: appFolderIcon("px-folder") });
    } catch (e) {
      console.warn("[weave] new folder failed:", e);
      return;
    }
    if (dir !== SITE_ROOT) expanded.add(dir);
    expanded.add(path);
    selectedFolder = path;
    await renderPageList();
    els.pages.value = path;
  }

  // Rename a page or folder in place (within its parent). For a page this also
  // changes its served URL; for a folder the children move with it.
  async function renameItem(path) {
    if (!path) return;
    const slash = path.lastIndexOf("/");
    const parent = path.slice(0, slash);
    const oldName = path.slice(slash + 1);
    const next = await promptDialog("New name", {
      title: "Rename",
      defaultValue: oldName,
      okLabel: "Rename",
      trim: true,
    });
    if (next == null) return;
    const clean = next.replace(/[/\\]/g, "-").trim();
    if (!clean || clean === oldName) return;
    const dst = parent + "/" + clean;
    if (await vfsStat(dst).catch(() => null)) {
      await alertOnce(`"${clean}" already exists here.`);
      return;
    }
    try {
      await doSave();
      await vfsRename(path, dst);
    } catch (e) {
      console.warn("[weave] rename failed:", e);
      return;
    }
    // Keep the open page / expansion pointed at the new path.
    if (currentPath === path) currentPath = dst;
    else if (currentPath && currentPath.startsWith(path + "/")) {
      currentPath = dst + currentPath.slice(path.length);
    }
    if (expanded.delete(path)) expanded.add(dst);
    await renderPageList();
    if (currentPath) els.pages.value = currentPath;
  }

  async function duplicatePage(path) {
    if (!path) return;
    const slash = path.lastIndexOf("/");
    const parent = path.slice(0, slash);
    const base = path.slice(slash + 1);
    const dot = base.lastIndexOf(".");
    const stem = dot > 0 ? base.slice(0, dot) : base;
    const ext = dot > 0 ? base.slice(dot) : "";
    let dst = parent + "/" + stem + " copy" + ext;
    let n = 2;
    while (await vfsStat(dst).catch(() => null)) dst = parent + "/" + stem + " copy " + n++ + ext;
    try {
      await doSave();
      await vfsCopy(path, dst);
    } catch (e) {
      console.warn("[weave] duplicate failed:", e);
      return;
    }
    await renderPageList();
    await selectPage(dst);
  }

  async function deleteItem(path, isFolder) {
    if (!path) return;
    const name = path.slice(path.lastIndexOf("/") + 1);
    const ok = await confirmDialog(
      isFolder
        ? `Move folder "${name}" and everything in it to the Trash?`
        : `Move "${name}" to the Trash?`,
    );
    if (!ok) return;
    try {
      await moveToTrash(path);
    } catch (e) {
      console.warn("[weave] delete failed:", e);
      return;
    }
    expanded.delete(path);
    if (currentPath === path || (currentPath && currentPath.startsWith(path + "/"))) {
      currentPath = null;
    }
    if (selectedFolder === path) selectedFolder = null;
    await renderPageList();
    if (!currentPath) {
      // Open whatever's left (prefer the root index), or clear the editor.
      const idx = pages.find((p) => /^index(\.\w+)?$/i.test(p.name)) || pages[0];
      if (idx) await selectPage(idx.path);
      else {
        editor.setValue("");
        editor.setReadOnly(true);
        els.pages.value = null;
      }
    }
    updateStatus();
  }

  // Drag-drop move: source page/folder → target folder (null = site root).
  async function moveItem(sourceId, targetId) {
    const destDir = targetId || SITE_ROOT;
    const base = sourceId.slice(sourceId.lastIndexOf("/") + 1);
    if (sourceId.slice(0, sourceId.lastIndexOf("/")) === destDir) return; // already here
    const dst = destDir + "/" + base;
    if (await vfsStat(dst).catch(() => null)) {
      await alertOnce(`"${base}" already exists there.`);
      return;
    }
    try {
      await doSave();
      await vfsMove(sourceId, dst);
    } catch (e) {
      console.warn("[weave] move failed:", e);
      return;
    }
    if (currentPath === sourceId) currentPath = dst;
    else if (currentPath && currentPath.startsWith(sourceId + "/")) {
      currentPath = dst + currentPath.slice(sourceId.length);
    }
    if (expanded.delete(sourceId)) expanded.add(dst);
    if (targetId) expanded.add(targetId);
    await renderPageList();
    if (currentPath) els.pages.value = currentPath;
  }

  // Right-click menu, tailored to what was clicked (page / folder / empty).
  function openTreeMenu({ kind, id, x, y }) {
    let items;
    if (kind === "leaf") {
      items = [
        { label: "Open in Surf", icon: "px-external-link", action: () => viewInSurf(id) },
        { label: "Rename", icon: "px-edit", action: () => renameItem(id) },
        { label: "Duplicate", icon: "px-copy", action: () => duplicatePage(id) },
        { separator: true },
        { label: "Delete", icon: "px-trash", action: () => deleteItem(id, false) },
      ];
    } else if (kind === "branch") {
      items = [
        { label: "New Page", icon: "px-plus", action: () => newPage(id) },
        { label: "New Folder", icon: "px-folder", action: () => newFolder(id) },
        { separator: true },
        { label: "Rename", icon: "px-edit", action: () => renameItem(id) },
        { label: "Delete", icon: "px-trash", action: () => deleteItem(id, true) },
      ];
    } else {
      items = [
        { label: "New Page", icon: "px-plus", action: () => newPage(SITE_ROOT) },
        { label: "New Folder", icon: "px-folder", action: () => newFolder(SITE_ROOT) },
      ];
    }
    openMenu({ x, y, items });
  }

  // Keyboard on the focused tree: Delete → Trash, F2 → rename, Enter → open.
  function onTreeKeydown(e) {
    const sel = els.pages.value;
    if (!sel) return;
    if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      vfsStat(sel)
        .then((rec) => deleteItem(sel, rec?.type === "folder"))
        .catch(() => {});
    } else if (e.key === "F2") {
      e.preventDefault();
      renameItem(sel);
    } else if (e.key === "Enter") {
      e.preventDefault();
      vfsStat(sel)
        .then((rec) => {
          if (rec && rec.type === "folder") {
            expanded.add(sel);
            renderPageList();
          } else selectPage(sel);
        })
        .catch(() => {});
    }
  }

  // One-at-a-time info alert (avoids stacking dialogs on rapid actions).
  async function alertOnce(msg) {
    const { alertDialog } = await import("../../dialog.js");
    await alertDialog(msg);
  }

  // Reconcile the preview chrome with the toggle state: show/hide the pane
  // and splitter side by side with the editor, and (re)render when on.
  function syncPreview() {
    const on = previewing;
    els.preview.hidden = !on;
    els.splitter.hidden = !on;
    updateToggleButton();
    if (on) {
      applySplit(storedSplit());
      doPreview();
    } else {
      els.areaWrap.style.flex = "";
    }
  }

  // Editor fraction of the row, applied as a percentage so it tracks window
  // resizes; the preview pane (flex: 1 1 0) takes the remainder.
  function applySplit(ratio) {
    els.areaWrap.style.flex = `0 0 ${(ratio * 100).toFixed(2)}%`;
  }

  function updateToggleButton() {
    const btn = els.previewToggle;
    if (!btn) return;
    btn.setAttribute("aria-pressed", previewing ? "true" : "false");
    btn.classList.toggle("is-active", previewing);
    tooltip(btn, previewing ? "Hide preview" : "Show preview");
    const icon = btn.querySelector(".px-icon");
    if (icon) icon.className = "px-icon " + (previewing ? "px-eye" : "px-eye-off");
  }

  // Show/hide the pages tree (+ its splitter) and reflect it on the toggle.
  function syncTree() {
    els.pages.hidden = !treeVisible;
    els.pagesSplitter.hidden = !treeVisible;
    els.treeToggle.classList.toggle("is-active", treeVisible);
    els.treeToggle.setAttribute("aria-pressed", treeVisible ? "true" : "false");
    tooltip(els.treeToggle, treeVisible ? "Hide pages" : "Show pages");
  }

  function schedulePreview() {
    if (!previewing) return;
    clearTimeout(previewTimer);
    previewTimer = setTimeout(doPreview, PREVIEW_DEBOUNCE_MS);
  }

  // The preview runs the page through the SAME renderer the host uses, so
  // <?wren ?> scripts execute exactly as a visitor would see them — but
  // ALWAYS against the sandbox: reads come from the preview store overlay
  // (seeded once from the real IDB), writes accumulate there too. The real
  // live store is inspected via the separate Server app, not from Weave.
  // Errors and Console.log calls are collected and shown in the Console tab.
  async function doPreview() {
    if (!previewing || !els.previewFrame) return;
    const rel = "/" + (currentPath ? currentPath.split("/").pop() : "");
    const sim = readSimulator(rel);
    await ensurePreviewStore();
    // Logs and errors collected in call order so the console reads chronologically.
    const entries = [];
    let out = editor.getValue();
    try {
      out = await renderPage(editor.getValue(), {
        path: sim.path,
        query: sim.query,
        method: sim.method,
        post: sim.post,
        preview: true,
        storeOverlay: previewStore,
        onError: (e) => entries.push({ kind: "error", ...e }),
        onLog: (msg) => entries.push({ kind: "log", message: msg }),
      });
    } catch (e) {
      console.warn("[weave] preview render failed:", e);
    }
    els.previewFrame.srcdoc = wrapPageDoc(out, { html: isHtmlPath(currentPath) });
    renderConsole(entries);
    // Writes land in previewStore via render.js's overlay path; the Store
    // tab gets refreshed by the EventMap subscription wired in wireUp.
  }

  // Build the request context from the Request-simulator fields, mirroring how
  // the host splits GET vs POST (a GET carries query + no body, a POST the
  // reverse). Empty fields → a plain GET of the current page.
  function readSimulator(rel) {
    const method = (els.reqMethod.value || "GET").toUpperCase();
    const path = els.reqPath.value.trim() || rel;
    return {
      method,
      path,
      query: method === "POST" ? {} : parsePairs(els.reqQuery.value),
      post: method === "POST" ? parsePairs(els.reqPost.value) : {},
    };
  }

  // Parse "key=value" pairs separated by newlines or "&" into an object.
  function parsePairs(str) {
    const out = {};
    for (const part of String(str || "").split(/[\n&]+/)) {
      const t = part.trim();
      if (!t) continue;
      const eq = t.indexOf("=");
      if (eq < 0) out[t] = "";
      else out[t.slice(0, eq).trim()] = t.slice(eq + 1);
    }
    return out;
  }

  // Console tab: Console.log(…) output and script errors from the last render,
  // in order. Error line numbers are page-relative. The badge counts errors
  // only (logs aren't problems), so issues are visible from another tab.
  function renderConsole(entries) {
    const errorCount = entries.filter((e) => e.kind === "error").length;
    if (els.consoleBadge) {
      els.consoleBadge.textContent = errorCount ? String(errorCount) : "";
      els.consoleBadge.hidden = errorCount === 0;
    }
    els.console.replaceChildren();
    if (entries.length === 0) {
      const ok = document.createElement("div");
      ok.className = "console-ok";
      ok.textContent = "No output yet — call Console.log(…) in a script to print here.";
      els.console.appendChild(ok);
      return;
    }
    for (const e of entries) {
      const row = document.createElement("div");
      if (e.kind === "log") {
        row.className = "console-log";
        row.textContent = e.message;
      } else {
        const kind = e.type === 0 ? "compile" : e.type === 1 ? "runtime" : "trace";
        row.className = "console-error";
        row.textContent = `${kind} error · line ${e.line}\n${e.message}`;
      }
      els.console.appendChild(row);
    }
  }

  // Store inspector: a live view of whichever KV is currently active — the
  // in-memory preview store when Sandboxed, the real IDB when Live. Values
  // are click-to-edit; rows delete; "Clear all" wipes the active store; in
  // Sandboxed there's also "Reseed from live" to re-snapshot the real DB.
  // Any mutation re-renders the preview so the counter/guestbook reflect it.
  async function renderStore() {
    els.store.replaceChildren();
    await ensurePreviewStore();
    const snap = Object.fromEntries(previewStore);

    const banner = document.createElement("div");
    banner.className = "store-banner";
    banner.textContent = "Preview store — edits stay sandboxed. Inspect the live store in Server.";
    els.store.appendChild(banner);

    const bar = document.createElement("div");
    bar.className = "store-bar";
    bar.appendChild(mkButton("Refresh", "px-reload", renderStore));
    bar.appendChild(
      mkButton("Clear all", "px-trash", async () => {
        if (await confirmDialog("Clear the preview store? (The live store is untouched.)")) {
          previewStore.clear();
          schedulePreview();
        }
      }),
    );
    bar.appendChild(
      mkButton("Reseed from live", "px-download", async () => {
        previewStore.clear();
        previewStoreSeeded = false;
        await ensurePreviewStore();
        schedulePreview();
      }),
    );
    els.store.appendChild(bar);

    const keys = Object.keys(snap).sort();
    if (keys.length === 0) {
      const empty = document.createElement("div");
      empty.className = "console-ok";
      empty.textContent = "Store is empty.";
      els.store.appendChild(empty);
      return;
    }

    const table = document.createElement("table");
    table.className = "store-table";
    for (const k of keys) {
      const tr = document.createElement("tr");
      const tdKey = document.createElement("td");
      tdKey.className = "store-key";
      tdKey.textContent = k;
      const tdVal = document.createElement("td");
      tdVal.className = "store-val";
      tdVal.textContent = String(snap[k]);
      tooltip(tdVal, "Click to edit");
      tdVal.addEventListener("click", async () => {
        const next = await promptDialog(`Value for "${k}"`, { defaultValue: String(snap[k]) });
        if (next == null) return;
        previewStore.set(k, coerceValue(next));
        schedulePreview();
      });
      const tdDel = document.createElement("td");
      tdDel.className = "store-del";
      tdDel.appendChild(
        mkButton("", "px-close", () => {
          previewStore.delete(k);
          schedulePreview();
        }),
      );
      tr.append(tdKey, tdVal, tdDel);
      table.appendChild(tr);
    }
    els.store.appendChild(table);
  }

  // Mirror render.js's read-back coercion: a clean integer string round-trips
  // as a number, everything else stays a string.
  function coerceValue(raw) {
    const n = Number(raw);
    return raw !== "" && !Number.isNaN(n) && String(n) === raw ? n : raw;
  }

  function mkButton(label, iconClass, onClick) {
    const btn = document.createElement("button");
    btn.type = "button";
    const icon = document.createElement("span");
    icon.className = "px-icon " + iconClass;
    btn.appendChild(icon);
    if (label) btn.appendChild(document.createTextNode(label));
    else tooltip(btn, "Delete");
    btn.addEventListener("click", onClick);
    return btn;
  }

  // Publish: mirror SITE_ROOT → PUBLIC_ROOT so net-web serves the latest
  // edits to peers. Always a full reset — any file in Public that isn't in
  // Site is removed. Saves the open page first so its in-memory edits land
  // on disk before the snapshot. The KV store (Store.set values) is
  // unaffected — that's runtime data, not authored content.
  let publishing = false;
  async function publishSite() {
    if (publishing) return;
    publishing = true;
    els.publishBtn.disabled = true;
    try {
      await doSave();
      try {
        await mkdir(PUBLIC_ROOT, { icon: appFolderIcon("px-globe") }).catch(() => {});
      } catch {}
      const r = await mirrorTree(SITE_ROOT, PUBLIC_ROOT);
      const parts = [];
      if (r.written) parts.push(`${r.written} page${r.written === 1 ? "" : "s"}`);
      if (r.removed) parts.push(`${r.removed} removed`);
      markStatus(parts.length ? `Published — ${parts.join(", ")}` : "Published");
    } catch (e) {
      console.warn("[weave] publish failed:", e);
      markStatus("Publish failed");
    } finally {
      publishing = false;
      els.publishBtn.disabled = false;
    }
  }

  // Full sync — copy every page from srcRoot to dstRoot (writes are
  // idempotent / overwriting), recurse into folders, and remove anything in
  // dstRoot that isn't in srcRoot. Folder mkdirs land before file writes;
  // removals run deepest-first so a folder is empty by the time we delete it.
  async function mirrorTree(srcRoot, dstRoot) {
    const srcMap = await collectTree(srcRoot);
    const dstMap = await collectTree(dstRoot);

    let written = 0;
    const srcEntries = Array.from(srcMap.entries()).sort(
      ([a], [b]) => a.split("/").length - b.split("/").length,
    );
    for (const [rel, entry] of srcEntries) {
      const dstPath = dstRoot + rel;
      if (entry.type === "folder") {
        if (!dstMap.has(rel)) {
          await mkdir(dstPath, { icon: entry.icon || "px-folder" }).catch(() => {});
        }
        continue;
      }
      const srcRec = await vfsStat(srcRoot + rel);
      if (!srcRec) continue;
      const payload = { ...srcRec };
      for (const k of ["id", "path", "parent", "parentId", "writable", "modifiedAt", "name"]) {
        delete payload[k];
      }
      await vfsWrite(dstPath, payload);
      written++;
    }

    let removed = 0;
    const stale = Array.from(dstMap.keys())
      .filter((rel) => !srcMap.has(rel))
      .sort((a, b) => b.length - a.length);
    for (const rel of stale) {
      try {
        await vfsRemove(dstRoot + rel);
        removed++;
      } catch (e) {
        console.warn("[weave] publish: remove failed", rel, e);
      }
    }
    return { written, removed };
  }

  // Walk a tree, returning Map<relPath, entry>. Relative paths start with "/".
  async function collectTree(rootDir) {
    const out = new Map();
    async function walk(dir) {
      let entries = [];
      try {
        entries = await vfsList(dir);
      } catch {
        return;
      }
      for (const e of entries) {
        const rel = e.path.slice(rootDir.length);
        out.set(rel, e);
        if (e.type === "folder") await walk(e.path);
      }
    }
    await walk(rootDir);
    return out;
  }

  // Open the current page in Surf at its real surf:// address, so it loads
  // through the loopback web server (scripts run) — not the raw file view.
  async function viewInSurf(path = currentPath) {
    if (!path) return;
    await doSave();
    let pubkey = null;
    try {
      pubkey = (await getIdentity()).pubkey;
    } catch {}
    if (!pubkey) return;
    const rel = path.startsWith(SITE_ROOT)
      ? path.slice(SITE_ROOT.length)
      : "/" + path.split("/").pop();
    openApp("surf", { url: "surf://" + pubkey + rel });
  }

  function updateStatus() {
    const n = pages.length;
    els.statusText.textContent = `${n} page${n === 1 ? "" : "s"}`;
  }

  function markStatus(text) {
    els.statusText.textContent = text;
    clearTimeout(statusTimer);
    statusTimer = setTimeout(updateStatus, 1200);
  }

  async function uniquePagePath(root, title, ext = ".md") {
    const cleaned =
      String(title || "")
        .replace(/[/\\]/g, "-")
        .trim() || "Untitled";
    // Strip a known page extension the user may have typed; the format
    // dropdown owns the real extension. (Leaves names like "v1.2" intact.)
    const stem = cleaned.replace(/\.(md|html?|markdown)$/i, "");
    let name = stem + ext;
    let path = root + "/" + name;
    let n = 2;
    while (await vfsStat(path).catch(() => null)) {
      name = stem + " " + n + ext;
      path = root + "/" + name;
      n++;
    }
    return path;
  }

  return { show, hide, isVisible, onQuit };
}
