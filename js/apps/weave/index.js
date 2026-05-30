// Weave — the authoring side of the in-world web. Edits the pages of
// your one site (/Home/Site, served by net-web) as Markdown, with `<?wren ?>`
// script blocks supported. Surf is the read side; this is the write side.
//
// One fixed site per machine, auto-created — no name, no docroot picker, no
// "create" step. Pages live directly in /Home/Site as `webpage` records.
// Edits auto-save. A live preview runs the page through the same renderer
// the host uses, so scripts (e.g. the hit counter) execute as a visitor sees.
//
// Built on pc-ui. The structural shell (toolbar, splitters, main row,
// statusbar) is declarative via h() / VStack / HStack; the four escape
// hatches that stay imperative are (1) the CodeMirror editor host, (2) the
// cb-tree, (3) the preview iframe, and (4) the Store inspector table —
// each driven by a ref + raw DOM because their existing API is imperative.

import { createMutable, createEffect, onCleanup } from "solid-js";
import { defineApp, importCss, h, VStack, HStack, TextField, TextArea } from "pc-ui";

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
  appFolderIcon,
} from "../../vfs/index.js";
import { alertDialog, promptDialog, confirmDialog, customDialog } from "../../dialog.js";
import { openMenu } from "../../menu.js";
import { openApp } from "../../app-registry.js";
import { getIdentity } from "../../net-fs/identity.js";
import { SITE_ROOT } from "../../net-web/config.js";
import { renderPage } from "../../net-web/render.js";
import { kvSnapshot, kvSet, kvDelete, kvClear } from "../../net-web/storage.js";
import { wrapPageDoc, isHtmlPath } from "../../markdown.js";
import { createCodeEditor } from "../../code-editor.js";
import { tooltip } from "../../tooltip.js";
import { wireSplitter } from "../../splitter.js";

const styleSheet = importCss(import.meta.url, "./style.css");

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
function storedTreeVisible() {
  try {
    return localStorage.getItem(TREE_SHOWN_KEY) !== "0";
  } catch {
    return true;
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

function Weave() {
  // Reactive state — everything that drives reactive class/attr bindings.
  const state = createMutable({
    /** @type {Array<{path: string, name: string}>} */
    pages: [],
    /** @type {string|null} */
    currentPath: null,
    previewing: false,
    treeVisible: storedTreeVisible(),
    /** @type {string|null} */
    selectedFolder: null,
    devView: "preview",
    statusText: "",
    consoleErrorCount: 0,
  });
  // Plain (non-reactive) set: cb-tree expansion. The tree is rebuilt from
  // a ref-driven imperative path so this doesn't need to track signals.
  const expanded = new Set();

  // Imperative refs — for the escape-hatch widgets.
  /** @type {ReturnType<typeof createCodeEditor>|null} */
  let editor = null;
  /** @type {HTMLElement|null} */
  let editorHost = null;
  /** @type {any} */
  let treeEl = null;
  /** @type {HTMLIFrameElement|null} */
  let previewFrameEl = null;
  /** @type {HTMLElement|null} */
  let storeEl = null;
  /** @type {HTMLElement|null} */
  let consoleEl = null;
  /** @type {HTMLElement|null} */
  let areaWrapEl = null;
  /** @type {HTMLElement|null} */
  let editRowEl = null;

  // Request-simulator field state (read by renderer through closures, not
  // bound to the iframe). Tracked so input handlers can re-trigger preview.
  let reqMethod = "GET";
  let reqPath = "";
  let reqQuery = "";
  let reqPost = "";

  // Timers — kept in closure so onCleanup can drop them on quit.
  /** @type {ReturnType<typeof setTimeout>|null} */
  let saveTimer = null;
  /** @type {ReturnType<typeof setTimeout>|null} */
  let statusTimer = null;
  /** @type {ReturnType<typeof setTimeout>|null} */
  let previewTimer = null;

  // First load — only run once the editor + tree are mounted.
  let bootstrapped = false;
  async function maybeBootstrap() {
    if (bootstrapped || !editor || !treeEl) return;
    bootstrapped = true;
    await refresh();
  }

  // ── Editor + tree wiring ───────────────────────────────────────────

  function mountEditor() {
    if (!editorHost || editor) return;
    editor = createCodeEditor({
      parent: editorHost,
      language: "markdown",
      onChange: () => {
        scheduleSave();
        schedulePreview();
      },
    });
    maybeBootstrap();
  }

  function mountTree(el) {
    treeEl = el;
    treeEl.dnd = true;
    treeEl.addEventListener("tree-select", (e) => {
      if (e.detail.kind === "leaf") {
        state.selectedFolder = null;
        selectPage(e.detail.id);
      } else {
        state.selectedFolder = e.detail.id;
      }
    });
    treeEl.addEventListener("tree-toggle", (e) => {
      if (e.detail.expanded) expanded.add(e.detail.id);
      else expanded.delete(e.detail.id);
    });
    treeEl.addEventListener("tree-context", (e) => openTreeMenu(e.detail));
    treeEl.addEventListener("tree-move", (e) =>
      moveItem(e.detail.sourceId, e.detail.targetId),
    );
    treeEl.addEventListener("keydown", onTreeKeydown);
    maybeBootstrap();
  }

  // ── Lifecycle teardown ─────────────────────────────────────────────

  onCleanup(() => {
    if (saveTimer) clearTimeout(saveTimer);
    if (statusTimer) clearTimeout(statusTimer);
    if (previewTimer) clearTimeout(previewTimer);
    if (editor) editor.destroy();
    editor = null;
  });

  // ── Reactive bindings to imperative DOM ────────────────────────────

  // Tree visibility / preview pane / split width: track signals and
  // mirror them into the splitter helpers.
  createEffect(() => {
    if (!areaWrapEl) return;
    if (state.previewing) {
      applySplit(storedSplit());
      doPreview();
    } else {
      areaWrapEl.style.flex = "";
    }
  });

  // Show one dev view, hide the rest. The iframe ("preview") keeps its
  // content across switches; the Store view is rebuilt each time it's
  // shown.
  createEffect(() => {
    const v = state.devView;
    if (previewFrameEl) previewFrameEl.hidden = v !== "preview";
    if (storeEl) {
      storeEl.hidden = v !== "store";
      if (v === "store") renderStore();
    }
  });

  // ── Site bootstrap + page list ─────────────────────────────────────

  // The one site is auto-created if missing — no UI, no "create" step.
  async function ensureSite() {
    try {
      await mkdir(SITE_ROOT, { icon: appFolderIcon("px-globe") }).catch(() => {});
    } catch (e) {
      console.warn("[weave] site mkdir failed:", e);
    }
    const indexPath = SITE_ROOT + "/index.md";
    if (!(await vfsStat(indexPath).catch(() => null))) {
      let hostname = "MY-COMPUTER";
      try {
        hostname = (await getIdentity()).hostname || hostname;
      } catch {}
      try {
        await vfsWrite(indexPath, {
          type: "webpage",
          icon: "px-file-text",
          title: "Home",
          body: starterIndex(hostname),
        });
      } catch (e) {
        console.warn("[weave] index seed failed:", e);
      }
    }
  }

  async function refresh() {
    await ensureSite();
    await renderPageList();
    if (!state.currentPath || !state.pages.some((p) => p.path === state.currentPath)) {
      const idx =
        state.pages.find((p) => /^index(\.\w+)?$/i.test(p.name)) || state.pages[0];
      if (idx) await selectPage(idx.path);
      else {
        state.currentPath = null;
        editor?.setValue("");
        editor?.setReadOnly(true);
      }
    }
    updateStatus();
  }

  // Build the cb-tree from the site's folder structure: folders are
  // branches (recursing), pages are leaves. `state.pages` is rebuilt as a
  // flat list of every page leaf (used for the count + cold-start pick).
  async function buildNodes(dir, sink) {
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
        children: await buildNodes(f.path, sink),
      });
    }
    for (const p of files) {
      nodes.push({ id: p.path, label: p.name, icon: "px-file-text" });
      sink.push({ path: p.path, name: p.name });
    }
    return nodes;
  }

  async function renderPageList() {
    const sink = [];
    const nodes = await buildNodes(SITE_ROOT, sink);
    state.pages = sink;
    if (!treeEl) return;
    treeEl.nodes = nodes;
    treeEl.expanded = expanded;
    if (state.currentPath) treeEl.value = state.currentPath;
  }

  async function selectPage(path) {
    state.currentPath = path;
    if (treeEl) treeEl.value = path;
    let rec = null;
    try {
      rec = await vfsStat(path);
    } catch {}
    editor?.setValue(rec && typeof rec.body === "string" ? rec.body : "");
    editor?.setLanguage(isHtmlPath(path) ? "html" : "markdown");
    editor?.setReadOnly(false);
    if (state.previewing) doPreview();
    updateStatus();
  }

  function scheduleSave() {
    markStatus("Editing…");
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(doSave, 500);
  }

  async function doSave() {
    if (!state.currentPath || !editor) return;
    try {
      await vfsPatch(state.currentPath, { body: editor.getValue() });
      markStatus("Saved");
    } catch (e) {
      console.warn("[weave] save failed:", e);
      markStatus("Save failed");
    }
  }

  async function newPage(dir = SITE_ROOT) {
    // Title + format (Markdown or HTML). The format picks the file
    // extension and starter; HTML pages are authored + rendered as raw
    // HTML (the chrome wrapper still applies), Markdown pages go
    // through the converter.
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
    editor?.focus();
  }

  // The folder new items land in: an explicitly selected folder, else
  // the open page's folder, else the site root.
  function targetDir() {
    if (state.selectedFolder) return state.selectedFolder;
    if (state.currentPath) {
      const slash = state.currentPath.lastIndexOf("/");
      return slash > 0 ? state.currentPath.slice(0, slash) : SITE_ROOT;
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
    state.selectedFolder = path;
    await renderPageList();
    if (treeEl) treeEl.value = path;
  }

  // Rename a page or folder in place (within its parent). For a page
  // this also changes its served URL; for a folder the children move
  // with it.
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
      await alertDialog(`"${clean}" already exists here.`);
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
    if (state.currentPath === path) state.currentPath = dst;
    else if (state.currentPath && state.currentPath.startsWith(path + "/")) {
      state.currentPath = dst + state.currentPath.slice(path.length);
    }
    if (expanded.delete(path)) expanded.add(dst);
    await renderPageList();
    if (state.currentPath && treeEl) treeEl.value = state.currentPath;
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
    if (
      state.currentPath === path ||
      (state.currentPath && state.currentPath.startsWith(path + "/"))
    ) {
      state.currentPath = null;
    }
    if (state.selectedFolder === path) state.selectedFolder = null;
    await renderPageList();
    if (!state.currentPath) {
      // Open whatever's left (prefer the root index), or clear the
      // editor.
      const idx =
        state.pages.find((p) => /^index(\.\w+)?$/i.test(p.name)) || state.pages[0];
      if (idx) await selectPage(idx.path);
      else {
        editor?.setValue("");
        editor?.setReadOnly(true);
        if (treeEl) treeEl.value = null;
      }
    }
    updateStatus();
  }

  // Drag-drop move: source page/folder → target folder (null = root).
  async function moveItem(sourceId, targetId) {
    const destDir = targetId || SITE_ROOT;
    const base = sourceId.slice(sourceId.lastIndexOf("/") + 1);
    if (sourceId.slice(0, sourceId.lastIndexOf("/")) === destDir) return; // already here
    const dst = destDir + "/" + base;
    if (await vfsStat(dst).catch(() => null)) {
      await alertDialog(`"${base}" already exists there.`);
      return;
    }
    try {
      await doSave();
      await vfsMove(sourceId, dst);
    } catch (e) {
      console.warn("[weave] move failed:", e);
      return;
    }
    if (state.currentPath === sourceId) state.currentPath = dst;
    else if (state.currentPath && state.currentPath.startsWith(sourceId + "/")) {
      state.currentPath = dst + state.currentPath.slice(sourceId.length);
    }
    if (expanded.delete(sourceId)) expanded.add(dst);
    if (targetId) expanded.add(targetId);
    await renderPageList();
    if (state.currentPath && treeEl) treeEl.value = state.currentPath;
  }

  // Right-click menu, tailored to what was clicked (page / folder /
  // empty).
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

  // Keyboard on the focused tree: Delete → Trash, F2 → rename, Enter →
  // open.
  function onTreeKeydown(e) {
    const sel = treeEl?.value;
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

  // ── Preview pane ────────────────────────────────────────────────────

  // Editor fraction of the row, applied as a percentage so it tracks
  // window resizes; the preview pane (flex: 1 1 0) takes the remainder.
  function applySplit(ratio) {
    if (!areaWrapEl) return;
    areaWrapEl.style.flex = `0 0 ${(ratio * 100).toFixed(2)}%`;
  }

  function schedulePreview() {
    if (!state.previewing) return;
    if (previewTimer) clearTimeout(previewTimer);
    previewTimer = setTimeout(doPreview, PREVIEW_DEBOUNCE_MS);
  }

  // The preview runs the page through the SAME renderer the host uses,
  // so <?wren ?> scripts execute exactly as a visitor would see them —
  // but with the Request-simulator context, and never persisting
  // (preview: true). Any script errors are collected and shown in the
  // Console tab.
  async function doPreview() {
    if (!state.previewing || !previewFrameEl || !editor) return;
    const rel = "/" + (state.currentPath ? state.currentPath.split("/").pop() : "");
    const sim = readSimulator(rel);
    // Logs and errors collected in call order so the console reads
    // chronologically.
    const entries = [];
    let out = editor.getValue();
    try {
      out = await renderPage(editor.getValue(), {
        path: sim.path,
        query: sim.query,
        method: sim.method,
        post: sim.post,
        preview: true,
        onError: (e) => entries.push({ kind: "error", ...e }),
        onLog: (msg) => entries.push({ kind: "log", message: msg }),
      });
    } catch (e) {
      console.warn("[weave] preview render failed:", e);
    }
    previewFrameEl.srcdoc = wrapPageDoc(out, { html: isHtmlPath(state.currentPath) });
    renderConsole(entries);
  }

  // Build the request context from the Request-simulator fields,
  // mirroring how the host splits GET vs POST (a GET carries query +
  // no body, a POST the reverse). Empty fields → a plain GET of the
  // current page.
  function readSimulator(rel) {
    const method = (reqMethod || "GET").toUpperCase();
    const path = reqPath.trim() || rel;
    return {
      method,
      path,
      query: method === "POST" ? {} : parsePairs(reqQuery),
      post: method === "POST" ? parsePairs(reqPost) : {},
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

  // Console tab: Console.log(…) output and script errors from the last
  // render, in order. Error line numbers are page-relative. The badge
  // counts errors only (logs aren't problems), so issues are visible
  // from another tab.
  function renderConsole(entries) {
    const errorCount = entries.filter((e) => e.kind === "error").length;
    state.consoleErrorCount = errorCount;
    if (!consoleEl) return;
    consoleEl.replaceChildren();
    if (entries.length === 0) {
      const ok = document.createElement("div");
      ok.className = "console-ok";
      ok.textContent = "No output yet — call Console.log(…) in a script to print here.";
      consoleEl.appendChild(ok);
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
      consoleEl.appendChild(row);
    }
  }

  // Store inspector: a live view of the sandboxed KV the page scripts
  // read and write. Values are click-to-edit; rows delete; "Clear all"
  // wipes it. Any mutation re-renders the preview, since the counter /
  // guestbook depend on it.
  async function renderStore() {
    if (!storeEl) return;
    storeEl.replaceChildren();
    let snap = {};
    try {
      snap = await kvSnapshot();
    } catch {}

    const bar = document.createElement("div");
    bar.className = "store-bar";
    bar.appendChild(mkButton("Refresh", "px-reload", renderStore));
    bar.appendChild(
      mkButton("Clear all", "px-trash", async () => {
        if (await confirmDialog("Clear the entire script store for this machine?")) {
          await kvClear();
          await renderStore();
          schedulePreview();
        }
      }),
    );
    storeEl.appendChild(bar);

    const keys = Object.keys(snap).sort();
    if (keys.length === 0) {
      const empty = document.createElement("div");
      empty.className = "console-ok";
      empty.textContent = "Store is empty.";
      storeEl.appendChild(empty);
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
        await kvSet(k, coerceValue(next));
        await renderStore();
        schedulePreview();
      });
      const tdDel = document.createElement("td");
      tdDel.className = "store-del";
      tdDel.appendChild(
        mkButton("", "px-close", async () => {
          await kvDelete(k);
          await renderStore();
          schedulePreview();
        }),
      );
      tr.append(tdKey, tdVal, tdDel);
      table.appendChild(tr);
    }
    storeEl.appendChild(table);
  }

  // Mirror render.js's read-back coercion: a clean integer string
  // round-trips as a number, everything else stays a string.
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

  // Open the current page in Surf at its real surf:// address, so it
  // loads through the loopback web server (scripts run) — not the raw
  // file view.
  async function viewInSurf(path = state.currentPath) {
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
    const n = state.pages.length;
    state.statusText = `${n} page${n === 1 ? "" : "s"}`;
  }

  function markStatus(text) {
    state.statusText = text;
    if (statusTimer) clearTimeout(statusTimer);
    statusTimer = setTimeout(updateStatus, 1200);
  }

  async function uniquePagePath(root, title, ext = ".md") {
    const cleaned =
      String(title || "")
        .replace(/[/\\]/g, "-")
        .trim() || "Untitled";
    // Strip a known page extension the user may have typed; the format
    // dropdown owns the real extension. (Leaves names like "v1.2"
    // intact.)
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

  // ── Toolbar / statusbar actions ────────────────────────────────────

  function toggleTree() {
    state.treeVisible = !state.treeVisible;
    try {
      localStorage.setItem(TREE_SHOWN_KEY, state.treeVisible ? "1" : "0");
    } catch {}
  }

  function togglePreview() {
    state.previewing = !state.previewing;
  }

  // ── Tree ───────────────────────────────────────────────────────────

  return VStack(
    { className: "weave-body" },
    h(
      "cb-toolbar",
      {
        class: "weave-toolbar",
        ref: (el) => {
          el.addEventListener("toolbar-action", (e) => {
            const act = /** @type {any} */ (e).detail.act;
            if (act === "new") newPage(targetDir());
            else if (act === "new-folder") newFolder(targetDir());
            else if (act === "view") viewInSurf();
          });
        },
      },
      h(
        "cb-tool-button",
        { icon: true, act: "new", "data-tooltip": "New page" },
        h("span", { class: "px-icon px-plus" }),
      ),
      h(
        "cb-tool-button",
        { icon: true, act: "new-folder", "data-tooltip": "New folder" },
        h("span", { class: "px-icon px-folder" }),
      ),
      h("span", { class: "weave-spacer" }),
      h(
        "cb-tool-button",
        { icon: true, act: "view", "data-tooltip": "Open in Surf" },
        h("span", { class: "px-icon px-external-link" }),
      ),
    ),
    HStack(
      { className: "weave-main" },
      h("cb-tree", {
        class: "weave-pages",
        hidden: () => !state.treeVisible,
        ref: (el) => mountTree(el),
      }),
      h("div", {
        class: "weave-pages-splitter",
        hidden: () => !state.treeVisible,
        ref: (el) => {
          // Resizable pages tree (persisted px width).
          wireSplitter(el, {
            axis: "x",
            getSize: () => (treeEl ? treeEl.getBoundingClientRect().width : 0),
            setSize: (px) => {
              if (!treeEl) return;
              treeEl.style.flex = `0 0 ${px}px`;
              treeEl.style.width = px + "px";
            },
            min: 120,
            max: 360,
            persistKey: "weave.tree.w",
          });
        },
      }),
      h(
        "div",
        {
          class: "weave-edit",
          ref: (el) => {
            editRowEl = el;
          },
        },
        h(
          "div",
          {
            class: "weave-area-wrap",
            ref: (el) => {
              areaWrapEl = el;
            },
          },
          h("div", {
            class: "weave-text",
            ref: (el) => {
              editorHost = el;
              mountEditor();
            },
          }),
        ),
        h("div", {
          class: "weave-splitter",
          hidden: () => !state.previewing,
          ref: (el) => {
            wireSplitter(el, {
              axis: "x",
              getSize: () => (areaWrapEl ? areaWrapEl.getBoundingClientRect().width : 0),
              setSize: (px) => {
                const total = editRowEl?.getBoundingClientRect().width || 0;
                if (total <= 0) return;
                const ratio = clampSplit(px / total);
                applySplit(ratio);
                try {
                  localStorage.setItem(SPLIT_KEY, ratio.toFixed(4));
                } catch {}
              },
            });
          },
        }),
        h(
          "div",
          {
            class: "weave-preview",
            hidden: () => !state.previewing,
          },
          h(
            "cb-tabs",
            {
              class: "weave-devtabs",
              variant: "subtle",
              ref: (el) => {
                el.addEventListener("tab-change", (e) => {
                  state.devView = /** @type {any} */ (e).detail.value;
                });
              },
            },
            h("cb-tab", { value: "preview", active: true }, "Preview"),
            h("cb-tab", { value: "store" }, "Store"),
            h("cb-tab", { value: "request" }, "Request"),
            h(
              "cb-tab",
              { value: "console" },
              "Console",
              h("span", {
                class: "console-badge",
                hidden: () => state.consoleErrorCount === 0,
                text: () => (state.consoleErrorCount ? String(state.consoleErrorCount) : ""),
              }),
            ),
          ),
          h(
            "div",
            { class: "weave-dev-views" },
            // Preview iframe — created imperatively so we can set
            // sandbox + srcdoc directly (h() routes "iframe" to <div>).
            h("div", {
              class: "weave-preview-frame-wrap",
              style: { display: "contents" },
              ref: (el) => {
                const f = document.createElement("iframe");
                f.className = "weave-preview-frame";
                f.setAttribute("sandbox", "allow-same-origin");
                f.setAttribute("aria-label", "Preview");
                el.appendChild(f);
                previewFrameEl = f;
              },
            }),
            h("div", {
              class: "weave-store dev-view",
              hidden: () => state.devView !== "store",
              ref: (el) => {
                storeEl = el;
              },
            }),
            h(
              "div",
              {
                class: "weave-request dev-view",
                hidden: () => state.devView !== "request",
              },
              h(
                "label",
                { class: "req-row" },
                h("span", {}, "Method"),
                h(
                  "cb-select",
                  {
                    class: "req-method",
                    ref: (el) => {
                      el.addEventListener("change", (e) => {
                        reqMethod = /** @type {any} */ (e).detail
                          ? /** @type {any} */ (e).detail.value
                          : /** @type {any} */ (e).target.value;
                        schedulePreview();
                      });
                    },
                  },
                  h("option", { value: "GET" }, "GET"),
                  h("option", { value: "POST" }, "POST"),
                ),
              ),
              h(
                "label",
                { class: "req-row" },
                h("span", {}, "Path"),
                TextField({
                  className: "req-path",
                  spellcheck: false,
                  placeholder: "/index.md",
                  onInput: (v) => {
                    reqPath = v;
                    schedulePreview();
                  },
                }),
              ),
              h(
                "label",
                { class: "req-row" },
                h("span", {}, "Query"),
                TextField({
                  className: "req-query",
                  spellcheck: false,
                  placeholder: "name=World&sort=asc",
                  onInput: (v) => {
                    reqQuery = v;
                    schedulePreview();
                  },
                }),
              ),
              h(
                "label",
                { class: "req-row req-row-area" },
                h("span", {}, "POST body"),
                TextArea({
                  className: "req-post",
                  spellcheck: false,
                  placeholder: "entry=Hello",
                  onInput: (v) => {
                    reqPost = v;
                    schedulePreview();
                  },
                }),
              ),
              h(
                "p",
                { class: "req-hint" },
                "Read by ",
                h("code", {}, "Req.method"),
                " / ",
                h("code", {}, "Req.path"),
                " / ",
                h("code", {}, 'Req.query("…")'),
                " / ",
                h("code", {}, 'Req.post("…")'),
                ". Previews never persist, so POST handlers are safe to test here.",
              ),
            ),
            h("div", {
              class: "weave-console dev-view",
              hidden: () => state.devView !== "console",
              ref: (el) => {
                consoleEl = el;
              },
            }),
          ),
        ),
      ),
    ),
    h(
      "cb-statusbar",
      { class: "weave-status cb-selectable" },
      h(
        "button",
        {
          type: "button",
          class: () => "weave-tree-toggle" + (state.treeVisible ? " is-active" : ""),
          "aria-pressed": () => (state.treeVisible ? "true" : "false"),
          "data-tooltip": () => (state.treeVisible ? "Hide pages" : "Show pages"),
          onClick: toggleTree,
        },
        h("span", { class: "px-icon px-sidebar", "aria-hidden": "true" }),
      ),
      h("span", {
        class: "weave-status-text",
        text: () => state.statusText,
      }),
      h(
        "button",
        {
          type: "button",
          class: () => "weave-preview-toggle" + (state.previewing ? " is-active" : ""),
          "aria-pressed": () => (state.previewing ? "true" : "false"),
          "data-tooltip": () => (state.previewing ? "Hide preview" : "Show preview"),
          onClick: togglePreview,
        },
        h("span", {
          class: () => "px-icon " + (state.previewing ? "px-eye" : "px-eye-off"),
          "aria-hidden": "true",
        }),
      ),
    ),
  );
}

export const { create } = defineApp({
  id: "weave",
  title: "Weave",
  size: [720, 480],
  noResize: false,
  noMaximize: false,
  styles: [styleSheet],
  component: Weave,
});
