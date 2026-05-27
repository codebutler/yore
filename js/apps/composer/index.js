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
import { tooltip } from "../../tooltip.js";
import { wireSplitter } from "../../splitter.js";

const PREVIEW_DEBOUNCE_MS = 250;
// Editor/preview split as the editor's fraction of the row width, so it
// adapts to window resizes (mirrors the Text app).
const SPLIT_KEY = "cb.composer.previewSplit";
const SPLIT_MIN = 0.2;
const SPLIT_MAX = 0.8;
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
  let previewTimer = null;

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
    clearTimeout(previewTimer);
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
      edit: /** @type {HTMLElement} */ (root.querySelector(".composer-edit")),
      areaWrap: /** @type {HTMLElement} */ (root.querySelector(".composer-area-wrap")),
      splitter: /** @type {HTMLElement} */ (root.querySelector(".composer-splitter")),
      preview: /** @type {HTMLElement} */ (root.querySelector(".composer-preview")),
      previewFrame: /** @type {HTMLIFrameElement} */ (
        root.querySelector(".composer-preview-frame")
      ),
      statusText: root.querySelector(".composer-status-text"),
      previewToggle: /** @type {HTMLButtonElement} */ (
        root.querySelector(".composer-preview-toggle")
      ),
      toolbar: root.querySelector(".composer-toolbar"),
    };
    els.text.addEventListener("input", () => {
      scheduleSave();
      schedulePreview();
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
    els.toolbar.addEventListener("toolbar-action", (/** @type {CustomEvent} */ e) => {
      switch (e.detail.act) {
        case "new":
          newPage();
          break;
        case "view":
          viewInSurf();
          break;
      }
    });
    els.pages.addEventListener("sidebar-change", (/** @type {CustomEvent} */ e) => {
      selectPage(e.detail.value);
    });
    updateToggleButton();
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
    if (previewing) doPreview();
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

  function schedulePreview() {
    if (!previewing) return;
    clearTimeout(previewTimer);
    previewTimer = setTimeout(doPreview, PREVIEW_DEBOUNCE_MS);
  }

  // The preview runs the page through the SAME renderer the host uses, so
  // <?wren ?> scripts execute exactly as a visitor would see them.
  async function doPreview() {
    if (!previewing || !els.previewFrame) return;
    const rel = "/" + (currentPath ? currentPath.split("/").pop() : "");
    let out = els.text.value;
    try {
      out = await renderPage(els.text.value, { path: rel, query: {}, preview: true });
    } catch (e) {
      console.warn("[composer] preview render failed:", e);
    }
    els.previewFrame.srcdoc = wrapMarkdownHtml(mdToHtml(out));
  }

  // Open the current page in Surf at its real surf:// address, so it loads
  // through the loopback web server (scripts run) — not the raw file view.
  async function viewInSurf() {
    if (!currentPath) return;
    await doSave();
    let pubkey = null;
    try {
      pubkey = (await getIdentity()).pubkey;
    } catch {}
    if (!pubkey) return;
    const rel = currentPath.startsWith(SITE_ROOT)
      ? currentPath.slice(SITE_ROOT.length)
      : "/" + currentPath.split("/").pop();
    openApp("surf", { url: "surf://" + pubkey + rel });
  }

  function updateStatus() {
    const n = pages.length;
    els.statusText.textContent = `${SITE_ROOT} · ${n} page${n === 1 ? "" : "s"}`;
  }

  function markStatus(text) {
    els.statusText.textContent = text;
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
