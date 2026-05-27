// Composer — the authoring side of the in-world web. Edits the pages of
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
  appFolderIcon,
} from "../../vfs/index.js";
import { promptDialog } from "../../dialog.js";
import { openApp } from "../../app-registry.js";
import { getIdentity } from "../../net-fs/identity.js";
import { SITE_ROOT } from "../../net-web/config.js";
import { renderPage } from "../../net-web/render.js";
import { mdToHtml, wrapMarkdownHtml } from "../../markdown.js";

function starterIndex(hostname) {
  return `# Welcome to ${hostname}

This is the home page of my site. Edit it in Composer — it's plain Markdown.

**You are visitor number <?wren
  var n = (Store.get("hits") || 0) + 1
  Store.set("hits", n)
  System.write("%(n)")
?>.**

The counter above is a \`<?wren ?>\` script. It runs on this machine every
time the page is served, and keeps its tally in a sandboxed store.
`;
}

export function create() {
  let win = null;
  let els = null;
  let pages = [];
  let currentPath = null;
  let previewing = false;
  let saveTimer = null;
  let statusTimer = null;

  function isVisible() {
    return !!(win && win.isConnected && !win.classList.contains("minimized"));
  }

  async function show() {
    await mountWindow({
      app: "composer",
      title: "Composer",
      singleton: true,
      width: 720,
      height: 480,
      isolated: true,
      styles: [styleSheet],
      body: () => loadTemplate("js/apps/composer/template.html", "tpl-composer"),
      setup: wireUp,
    });
    await refresh();
    showWindowGroup(win);
  }

  function hide() {
    if (win) hideWindowGroup(win);
  }

  function onQuit() {
    clearTimeout(saveTimer);
    clearTimeout(statusTimer);
    win = null;
    els = null;
    pages = [];
    currentPath = null;
    previewing = false;
  }

  function wireUp(mountedWin, root) {
    win = mountedWin;
    els = {
      pages: root.querySelector(".composer-pages"),
      text: /** @type {HTMLTextAreaElement} */ (root.querySelector(".composer-text")),
      preview: /** @type {HTMLIFrameElement} */ (root.querySelector(".composer-preview")),
      status: root.querySelector(".composer-status"),
      previewBtn: root.querySelector('cb-tool-button[act="preview"]'),
      toolbar: root.querySelector(".composer-toolbar"),
    };
    els.text.addEventListener("input", scheduleSave);
    els.toolbar.addEventListener("toolbar-action", (/** @type {CustomEvent} */ e) => {
      switch (e.detail.act) {
        case "new":
          newPage();
          break;
        case "preview":
          togglePreview();
          break;
        case "view":
          viewInSurf();
          break;
      }
    });
    els.pages.addEventListener("sidebar-change", (/** @type {CustomEvent} */ e) => {
      if (previewing) setPreview(false);
      selectPage(e.detail.value);
    });
  }

  // The one site is auto-created if missing — no UI, no "create" step.
  async function ensureSite() {
    try {
      await mkdir(SITE_ROOT, { icon: appFolderIcon("px-globe") }).catch(() => {});
    } catch (e) {
      console.warn("[composer] site mkdir failed:", e);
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
        console.warn("[composer] index seed failed:", e);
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
        els.text.value = "";
        els.text.disabled = true;
      }
    }
    updateStatus();
  }

  async function renderPageList() {
    const sidebar = els.pages;
    while (sidebar.firstChild) sidebar.removeChild(sidebar.firstChild);
    const sec = document.createElement("cb-sidebar-section");
    sec.setAttribute("header", "Pages");
    let entries = [];
    try {
      entries = await vfsList(SITE_ROOT);
    } catch {}
    pages = entries
      .filter((e) => e.type === "webpage" || e.type === "note")
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const p of pages) {
      const it = document.createElement("cb-sidebar-item");
      it.setAttribute("value", p.path);
      const lbl = document.createElement("span");
      lbl.textContent = p.name;
      it.appendChild(lbl);
      sec.appendChild(it);
    }
    sidebar.appendChild(sec);
    if (currentPath) sidebar.value = currentPath;
  }

  async function selectPage(path) {
    currentPath = path;
    els.pages.value = path;
    let rec = null;
    try {
      rec = await vfsStat(path);
    } catch {}
    els.text.value = rec && typeof rec.body === "string" ? rec.body : "";
    els.text.disabled = false;
    setPreview(false);
    updateStatus();
  }

  function scheduleSave() {
    markStatus("Editing…");
    clearTimeout(saveTimer);
    saveTimer = setTimeout(doSave, 500);
  }

  async function doSave() {
    if (!currentPath) return;
    try {
      await vfsPatch(currentPath, { body: els.text.value });
      markStatus("Saved");
    } catch (e) {
      console.warn("[composer] save failed:", e);
      markStatus("Save failed");
    }
  }

  async function newPage() {
    const title = await promptDialog("Page title", {
      title: "New Page",
      okLabel: "Create",
      trim: true,
    });
    if (title == null) return;
    await doSave();
    const path = await uniquePagePath(SITE_ROOT, title);
    const name = path.split("/").pop().replace(/\.md$/, "");
    try {
      await vfsWrite(path, {
        type: "webpage",
        icon: "px-file-text",
        title: name,
        body: "# " + (name || "New Page") + "\n\n",
      });
    } catch (e) {
      console.warn("[composer] new page failed:", e);
      return;
    }
    await renderPageList();
    await selectPage(path);
    els.text.focus();
  }

  function togglePreview() {
    setPreview(!previewing);
  }

  function setPreview(on) {
    previewing = on;
    els.text.hidden = on;
    els.preview.hidden = !on;
    els.previewBtn?.toggleAttribute("data-active", on);
    els.previewBtn?.setAttribute("data-tooltip", on ? "Edit" : "Preview");
    if (on) doPreview();
  }

  async function doPreview() {
    const rel = "/" + (currentPath ? currentPath.split("/").pop() : "");
    let out = els.text.value;
    try {
      out = await renderPage(els.text.value, { path: rel, query: {} });
    } catch (e) {
      console.warn("[composer] preview render failed:", e);
    }
    els.preview.srcdoc = wrapMarkdownHtml(mdToHtml(out));
  }

  function viewInSurf() {
    if (currentPath) openApp("surf", { url: "file://" + currentPath });
  }

  function updateStatus() {
    const n = pages.length;
    els.status.textContent = `${SITE_ROOT} · ${n} page${n === 1 ? "" : "s"}`;
  }

  function markStatus(text) {
    els.status.textContent = text;
    clearTimeout(statusTimer);
    statusTimer = setTimeout(updateStatus, 1200);
  }

  async function uniquePagePath(root, title) {
    const cleaned =
      String(title || "")
        .replace(/[/\\]/g, "-")
        .trim() || "Untitled";
    const stem = cleaned.replace(/\.md$/i, "");
    let name = stem + ".md";
    let path = root + "/" + name;
    let n = 2;
    while (await vfsStat(path).catch(() => null)) {
      name = stem + " " + n + ".md";
      path = root + "/" + name;
      n++;
    }
    return path;
  }

  return { show, hide, isVisible, onQuit };
}
