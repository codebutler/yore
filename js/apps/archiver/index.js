// Archiver — WinRAR-inspired archive opener. Browse archive contents as
// navigable folders and extract files into the VFS. The multi-format
// engine (zip/rar/7z/tar/gz/…) is the vendored libarchive.js WASM port,
// wrapped in engine.js; the pure tree-grouping lives in tree.js.
//
// Per-window state lives in the `st` object created inside setup() and
// captured by that window's handlers — nothing app-wide is mutable at
// module scope (the create() factory holds no state of its own).

import { mountWindow } from "../../app-mount.js";
import { showWindowGroup, hideWindowGroup, TOPIC_BEFORE_CLOSE } from "../../window-actions.js";
import { on } from "../../bus.js";
import { loadTemplate } from "../../template-loader.js";
import { importCss } from "../../css-import.js";
import {
  stat as vfsStat,
  readBlob,
  mkdir,
  write as vfsWrite,
  uniqueName,
} from "../../vfs/index.js";
import { pickPath } from "../../file-picker.js";
import { alertDialog, promptDialog } from "../../dialog.js";
import { recordForFile } from "../../external-drop.js";
import { openArchive } from "./engine.js";
import { childrenOf, segs, summarize, formatSize, typeLabel } from "./tree.js";

const styleSheet = importCss(import.meta.url, "./style.css");
const tableSheet = importCss(import.meta.url, "../../../css/cb-table.css");

const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "avif"]);
const AUDIO_EXTS = new Set(["mp3", "wav", "ogg", "oga", "flac", "m4a", "aac"]);
const VIDEO_EXTS = new Set(["mp4", "webm", "mov", "m4v", "ogv"]);
const TEXT_EXTS = new Set([
  "txt",
  "md",
  "markdown",
  "json",
  "js",
  "mjs",
  "ts",
  "css",
  "html",
  "htm",
  "xml",
  "csv",
  "tsv",
  "log",
  "ini",
  "cfg",
  "conf",
  "yml",
  "yaml",
  "sh",
  "py",
  "rb",
  "c",
  "h",
  "cpp",
  "java",
  "sql",
  "svg",
  "rs",
  "go",
  "toml",
]);

function extOf(name) {
  const m = /\.([^.]+)$/.exec(name || "");
  return m ? m[1].toLowerCase() : "";
}

function baseNameNoExt(name) {
  return String(name || "archive").replace(/\.[^.]+$/, "") || "archive";
}

function formatDate(ms) {
  if (!ms) return "";
  const d = new Date(ms);
  if (isNaN(d.getTime())) return "";
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function create() {
  // Open an archive in a window. `path` is a VFS path to an archive file;
  // omit it for a bare Start-menu launch (empty window with an Open button).
  async function show(path) {
    let entry = null;
    let instanceKey;
    if (path) {
      entry = await vfsStat(path).catch(() => null);
      // Key the window cache by inode so re-opening the same archive
      // reuses its window; bare launches get a fresh window each time.
      instanceKey = `arc:${entry ? entry.id : path}`;
    }
    const win = await mountWindow({
      app: "archiver",
      title: "Archiver",
      icon: "px-archive",
      width: 660,
      height: 480,
      minWidth: 380,
      minHeight: 240,
      instanceKey,
      styles: [styleSheet, tableSheet],
      body: () => loadTemplate("js/apps/archiver/template.html", "tpl-archiver"),
      setup: wireUp,
    });
    showWindowGroup(win);
    if (path && typeof win._arcLoad === "function") await win._arcLoad(path);
    return win;
  }

  function findWin() {
    return document.querySelector('cb-window[app="archiver"]:not(.minimized)');
  }
  function hide() {
    const w = findWin();
    if (w) hideWindowGroup(w);
  }
  function isVisible() {
    return !!findWin();
  }
  // File-handler entry point (manifest secondaryOpens + file-opener routing).
  function openFile(entry) {
    return show(entry?.path);
  }

  return { show, hide, isVisible, openFile };
}

function wireUp(win, root) {
  const $ = (sel) => root.querySelector(sel);
  const pathBar = $("#arc-path");
  const listHost = $("#arc-list");
  const statusBar = $("#arc-status");
  const toolbar = root.querySelector(".arc-toolbar");
  const preview = $("#arc-preview");
  const previewName = $("#arc-preview-name");
  const previewBody = $("#arc-preview-body");

  const st = {
    handle: null,
    entries: [],
    cwd: [],
    selected: null, // { kind:'folder'|'file', name, ... }
    archiveName: "",
    previewUrl: null,
  };

  // ── Table ────────────────────────────────────────────────────────
  const table = /** @type {any} */ (document.createElement("cb-table"));
  table.setAttribute("persist", "archiver.list");
  table.columns = [
    {
      id: "name",
      header: "Name",
      accessor: (r) => r.name,
      sortable: true,
      width: 300,
      cell: (r) => {
        const wrap = document.createElement("span");
        wrap.className = "arc-name";
        const glyph = document.createElement("span");
        glyph.className =
          "px-icon " +
          (r.kind === "up" ? "px-arrow-up" : r.kind === "folder" ? "px-folder" : "px-file");
        const label = document.createElement("span");
        label.textContent = r.name;
        wrap.append(glyph, label);
        return wrap;
      },
    },
    {
      id: "size",
      header: "Size",
      accessor: (r) => (r.kind === "up" ? -1 : r.size || 0),
      sortable: true,
      width: 90,
      align: "right",
      cell: (r) => (r.kind === "up" ? "" : formatSize(r.size || 0)),
    },
    {
      id: "type",
      header: "Type",
      accessor: (r) => (r.kind === "folder" ? "Folder" : r.kind === "up" ? "" : typeLabel(r.name)),
      sortable: true,
      width: 110,
    },
    {
      id: "modified",
      header: "Modified",
      accessor: (r) => (r.kind === "file" ? r.mtime || 0 : 0),
      sortable: true,
      width: 140,
      cell: (r) => (r.kind === "file" ? formatDate(r.mtime) : ""),
    },
  ];
  table.rowClass = (r) =>
    st.selected && r.kind === st.selected.kind && r.name === st.selected.name ? "is-selected" : "";
  table.addEventListener("row-click", (e) => {
    const r = /** @type {any} */ (e).detail.row;
    if (r.kind === "up") return;
    selectRow(r);
  });
  table.addEventListener("row-dblclick", (e) => {
    const r = /** @type {any} */ (e).detail.row;
    if (r.kind === "up") goUp();
    else if (r.kind === "folder") navigate([...st.cwd, r.name]);
    else openView(r.entry);
  });
  listHost.appendChild(table);

  // ── Empty state ──────────────────────────────────────────────────
  const empty = document.createElement("div");
  empty.className = "arc-empty";
  empty.innerHTML =
    '<span class="px-icon px-archive"></span><p>No archive open</p><p class="arc-empty-sub">Use <b>Open</b> to choose a .zip, .rar, .7z, .tar.gz…</p>';
  listHost.appendChild(empty);

  // ── Toolbar ──────────────────────────────────────────────────────
  toolbar.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-act]");
    if (!btn || btn.disabled) return;
    const act = btn.dataset.act;
    if (act === "open") openDialog();
    else if (act === "extract") doExtract();
    else if (act === "view") {
      if (st.selected?.entry) openView(st.selected.entry);
    } else if (act === "up") goUp();
  });
  $("#arc-preview-close").addEventListener("click", closePreview);

  pathBar.addEventListener("click", (e) => {
    const crumb = e.target.closest("[data-depth]");
    if (!crumb) return;
    navigate(st.cwd.slice(0, Number(crumb.dataset.depth)));
  });

  // ── Loading ──────────────────────────────────────────────────────
  async function loadArchive(path) {
    const entry = await vfsStat(path).catch(() => null);
    if (!entry) {
      await alertDialog(`Can’t find “${path}”.`, { title: "Archiver" });
      return;
    }
    st.archiveName = entry.name || "archive";
    win.setTitle?.(st.archiveName);
    setStatus("Opening…");
    let blob;
    try {
      blob = await readBlob(path);
    } catch (err) {
      await alertDialog(`Can’t read “${st.archiveName}” — ${err?.message || "read failed"}.`, {
        title: "Archiver",
      });
      setStatus("");
      return;
    }
    closePreview();
    if (st.handle) st.handle.close();
    st.handle = null;
    st.entries = [];
    st.cwd = [];
    st.selected = null;
    try {
      st.handle = await openArchive(blob);
      st.entries = await listWithPassword();
    } catch (err) {
      console.warn("[archiver] open failed", err);
      await alertDialog(
        `Can’t open “${st.archiveName}” — it may be corrupt or an unsupported format.`,
        { title: "Archiver" },
      );
      setStatus("");
      return;
    }
    navigate([]);
  }

  // List entries, prompting for a password if the archive's headers are
  // encrypted (so even the file list is locked).
  async function listWithPassword() {
    try {
      return await st.handle.list();
    } catch (err) {
      if (await st.handle.hasEncryptedData()) {
        if (await promptForPassword()) return st.handle.list();
      }
      throw err;
    }
  }

  async function promptForPassword() {
    for (;;) {
      const pw = await promptDialog("This archive is password-protected. Enter password:", {
        title: "Encrypted archive",
        okLabel: "Unlock",
      });
      if (pw == null) return false;
      try {
        await st.handle.usePassword(pw);
        await st.handle.list();
        return true;
      } catch {
        await alertDialog("Wrong password — try again.", { title: "Encrypted archive" });
      }
    }
  }

  // ── Navigation / render ──────────────────────────────────────────
  function navigate(cwd) {
    st.cwd = cwd;
    st.selected = null;
    render();
  }
  function goUp() {
    if (st.cwd.length) navigate(st.cwd.slice(0, -1));
  }
  function selectRow(r) {
    st.selected = r;
    table.refresh?.();
    updateToolbar();
    updateStatus();
  }

  function render() {
    const open = !!st.handle;
    empty.hidden = open;
    table.style.display = open ? "" : "none";
    renderPathBar();
    if (!open) {
      updateToolbar();
      setStatus("");
      return;
    }
    const { folders, files } = childrenOf(st.entries, st.cwd);
    const rows = [];
    if (st.cwd.length) rows.push({ kind: "up", name: ".." });
    for (const f of folders) rows.push({ kind: "folder", name: f.name, size: f.size });
    for (const e of files)
      rows.push({ kind: "file", name: e.name, size: e.size, mtime: e.mtime, entry: e });
    table.data = rows;
    updateToolbar();
    updateStatus();
  }

  function renderPathBar() {
    pathBar.replaceChildren();
    if (!st.handle) return;
    const root = document.createElement("button");
    root.className = "arc-crumb";
    root.dataset.depth = "0";
    root.innerHTML = `<span class="px-icon px-archive"></span><span>${st.archiveName}</span>`;
    pathBar.appendChild(root);
    st.cwd.forEach((seg, i) => {
      const sep = document.createElement("span");
      sep.className = "px-icon px-chevron-right arc-crumb-sep";
      pathBar.appendChild(sep);
      const c = document.createElement("button");
      c.className = "arc-crumb";
      c.dataset.depth = String(i + 1);
      c.textContent = seg;
      pathBar.appendChild(c);
    });
  }

  function updateToolbar() {
    const sel = st.selected;
    toolbar.querySelector('[data-act="extract"]').disabled = !st.handle;
    toolbar.querySelector('[data-act="view"]').disabled = !(sel && sel.kind === "file");
    toolbar.querySelector('[data-act="up"]').disabled = !st.cwd.length;
  }

  function updateStatus() {
    if (!st.handle) return setStatus("");
    const all = summarize(st.entries);
    const here = childrenOf(st.entries, st.cwd);
    let msg = `${all.count} file${all.count === 1 ? "" : "s"} · ${formatSize(all.size)} total`;
    msg += ` · ${here.folders.length} folder${here.folders.length === 1 ? "" : "s"}, ${here.files.length} file${here.files.length === 1 ? "" : "s"} here`;
    if (st.selected && st.selected.kind !== "up") {
      msg += `  —  selected: ${st.selected.name}`;
      if (st.selected.kind === "file") msg += ` (${formatSize(st.selected.size)})`;
    }
    setStatus(msg);
  }

  function setStatus(text) {
    statusBar.textContent = text;
  }

  // ── Open dialog ──────────────────────────────────────────────────
  async function openDialog() {
    const path = await pickPath({
      title: "Open Archive",
      mode: "file",
      startPath: "/Home",
      okLabel: "Open",
      parent: win,
    });
    if (path) await loadArchive(path);
  }

  // ── Extract ──────────────────────────────────────────────────────
  async function doExtract() {
    if (!st.handle) return;
    // What to extract: the selection's subtree, else the whole archive.
    let toExtract;
    if (st.selected && st.selected.kind === "folder") {
      const prefix = [...st.cwd, st.selected.name].join("/") + "/";
      toExtract = st.entries.filter((e) => e.path.startsWith(prefix));
    } else if (st.selected && st.selected.kind === "file") {
      toExtract = [st.selected.entry];
    } else {
      toExtract = st.entries;
    }
    if (!toExtract.length) return;

    const dest = await pickPath({
      title: "Extract to folder",
      mode: "directory",
      startPath: "/Home/Documents",
      okLabel: "Extract Here",
      parent: win,
    });
    if (!dest) return;

    // Extract into a fresh <archive-name>/ subfolder so we never clobber
    // existing files (WinRAR's "extract to <name>\" default).
    const folderName = await uniqueName(dest, baseNameNoExt(st.archiveName));
    const root = joinPath(dest, folderName);
    try {
      await mkdir(root);
    } catch (err) {
      await alertDialog(`Can’t create “${folderName}” — ${err?.message || "write failed"}.`, {
        title: "Archiver",
      });
      return;
    }

    let done = 0;
    let failed = 0;
    for (const e of toExtract) {
      try {
        const file = await unlockedExtract(e);
        const dirAbs = await ensureDirChain(root, segs(e.dir));
        const { record } = await recordForFile(file);
        await vfsWrite(joinPath(dirAbs, e.name), record);
        done += 1;
      } catch (err) {
        console.warn("[archiver] extract failed for", e.path, err);
        failed += 1;
      }
      setStatus(`Extracting… ${done + failed}/${toExtract.length}`);
    }
    setStatus(
      `Extracted ${done} file${done === 1 ? "" : "s"} to ${root}${failed ? ` (${failed} failed)` : ""}`,
    );
  }

  // Extract one entry, prompting for a password if the bytes are
  // encrypted and we haven't unlocked yet.
  async function unlockedExtract(entry) {
    try {
      return await st.handle.extractFile(entry);
    } catch (err) {
      if (await st.handle.hasEncryptedData()) {
        if (await promptForPassword()) return st.handle.extractFile(entry);
      }
      throw err;
    }
  }

  // ── Preview ──────────────────────────────────────────────────────
  async function openView(entry) {
    if (!entry) return;
    setStatus(`Reading ${entry.name}…`);
    let file;
    try {
      file = await unlockedExtract(entry);
    } catch (err) {
      await alertDialog(`Can’t read “${entry.name}” — ${err?.message || "extract failed"}.`, {
        title: "Archiver",
      });
      updateStatus();
      return;
    }
    closePreview();
    const ext = extOf(entry.name);
    previewName.textContent = entry.name;
    previewBody.replaceChildren();
    if (IMAGE_EXTS.has(ext)) {
      st.previewUrl = URL.createObjectURL(file);
      const img = document.createElement("img");
      img.className = "arc-preview-img";
      img.src = st.previewUrl;
      previewBody.appendChild(img);
    } else if (AUDIO_EXTS.has(ext)) {
      st.previewUrl = URL.createObjectURL(file);
      const a = document.createElement("audio");
      a.controls = true;
      a.src = st.previewUrl;
      previewBody.appendChild(a);
    } else if (VIDEO_EXTS.has(ext)) {
      st.previewUrl = URL.createObjectURL(file);
      const v = document.createElement("video");
      v.className = "arc-preview-vid";
      v.controls = true;
      v.src = st.previewUrl;
      previewBody.appendChild(v);
    } else if (ext === "pdf") {
      st.previewUrl = URL.createObjectURL(file);
      const f = document.createElement("iframe");
      f.className = "arc-preview-frame";
      f.src = st.previewUrl;
      previewBody.appendChild(f);
    } else if (TEXT_EXTS.has(ext) || file.size < 256 * 1024) {
      const text = await file.text();
      const pre = document.createElement("pre");
      pre.className = "arc-preview-text";
      pre.textContent = text;
      previewBody.appendChild(pre);
    } else {
      const msg = document.createElement("div");
      msg.className = "arc-preview-none";
      msg.innerHTML = `<p>No preview for this file type.</p><p class="arc-empty-sub">${formatSize(file.size)} — use <b>Extract</b> to save it.</p>`;
      previewBody.appendChild(msg);
    }
    preview.hidden = false;
    updateStatus();
  }

  function closePreview() {
    preview.hidden = true;
    previewBody.replaceChildren();
    if (st.previewUrl) {
      URL.revokeObjectURL(st.previewUrl);
      st.previewUrl = null;
    }
  }

  // ── Helpers ──────────────────────────────────────────────────────
  function joinPath(base, name) {
    return base === "/" ? "/" + name : base + "/" + name;
  }
  async function ensureDirChain(rootAbs, segments) {
    let cur = rootAbs;
    for (const seg of segments) {
      cur = joinPath(cur, seg);
      try {
        await mkdir(cur);
      } catch {
        /* already exists / race — mkdir is idempotent for folders */
      }
    }
    return cur;
  }

  // Lifecycle: the × destroys the window by default — free the worker +
  // any blob URL just before it goes. TOPIC_BEFORE_CLOSE only fires when
  // the close actually proceeds, so this won't run on a cancelled close.
  const offClose = on(TOPIC_BEFORE_CLOSE, (w) => {
    if (w !== win) return;
    cleanup();
    offClose();
  });
  function cleanup() {
    closePreview();
    if (st.handle) st.handle.close();
    st.handle = null;
  }

  win._arcLoad = loadArchive;
  render();
}
