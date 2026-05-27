// Composer — the authoring side of the in-world web. Edits the pages of
// your site (the folder net-web serves) as Markdown, with `<?wren ?>`
// script blocks supported. Surf is the read side; this is the write side.
//
// Pages live directly in the configured site root (a flat site in v1) as
// `webpage` records. Edits auto-save. A live preview runs the page through
// the same renderer the host uses, so you see your scripts (e.g. the hit
// counter) execute exactly as a visitor would.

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
import {
  getSiteRoot,
  setSiteRoot,
  getSiteName,
  setSiteName,
  getServingEnabled,
  setServingEnabled,
} from "../../net-web/config.js";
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
  let siteRoot = null;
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
    siteRoot = null;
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
      edit: root.querySelector(".composer-edit"),
      empty: root.querySelector(".composer-empty"),
      createBtn: root.querySelector(".composer-create-btn"),
      status: root.querySelector(".composer-status"),
      main: root.querySelector(".composer-main"),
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
    els.createBtn.addEventListener("click", createSite);
    els.pages.addEventListener("sidebar-change", (/** @type {CustomEvent} */ e) => {
      if (previewing) setPreview(false);
      selectPage(e.detail.value);
    });
  }

  async function refresh() {
    siteRoot = await getSiteRoot().catch(() => null);
    if (!siteRoot) {
      showEmpty(true);
      updateStatus();
      return;
    }
    showEmpty(false);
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

  function showEmpty(on) {
    els.main.classList.toggle("is-empty", on);
    els.empty.hidden = !on;
  }

  async function renderPageList() {
    const sidebar = els.pages;
    while (sidebar.firstChild) sidebar.removeChild(sidebar.firstChild);
    const sec = document.createElement("cb-sidebar-section");
    sec.setAttribute("header", "Pages");
    let entries = [];
    try {
      entries = await vfsList(siteRoot);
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
    if (!siteRoot) return;
    const title = await promptDialog("Page title", {
      title: "New Page",
      okLabel: "Create",
      trim: true,
    });
    if (title == null) return;
    await doSave();
    const path = await uniquePagePath(siteRoot, title);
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

  async function createSite() {
    let hostname = "MY-COMPUTER";
    try {
      hostname = (await getIdentity()).hostname || hostname;
    } catch {}
    const dir = "/Home/Sites/" + hostname;
    try {
      await mkdir("/Home/Sites", { icon: appFolderIcon("px-globe") }).catch(() => {});
      await mkdir(dir, { icon: appFolderIcon("px-globe") }).catch(() => {});
    } catch (e) {
      console.warn("[composer] create site mkdir failed:", e);
    }
    const indexPath = dir + "/index.md";
    try {
      if (!(await vfsStat(indexPath).catch(() => null))) {
        await vfsWrite(indexPath, {
          type: "webpage",
          icon: "px-file-text",
          title: "Home",
          body: starterIndex(hostname),
        });
      }
    } catch (e) {
      console.warn("[composer] create site index failed:", e);
      return;
    }
    try {
      await setSiteRoot(dir);
      await setSiteName(hostname);
      await setServingEnabled(true);
    } catch (e) {
      console.warn("[composer] create site config failed:", e);
    }
    currentPath = null;
    await refresh();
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

  async function updateStatus() {
    if (!siteRoot) {
      els.status.textContent = "No site yet — create one to start publishing.";
      return;
    }
    const enabled = await getServingEnabled().catch(() => false);
    const name = (await getSiteName().catch(() => "")) || siteRoot.split("/").pop();
    const n = pages.length;
    els.status.textContent = `${name} · ${enabled ? "serving on" : "serving off"} · ${n} page${n === 1 ? "" : "s"}`;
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
