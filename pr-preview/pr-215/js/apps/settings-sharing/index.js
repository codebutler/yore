// Sharing settings. Master enable/disable, computer name (visible to
// peers under /Network), and the list of folders peers can browse +
// drop files into. Writes through js/net-fs/identity.js and triggers a
// hello re-broadcast on hostname save so connected peers pick up the new
// name immediately.

import { importCss } from "../../css-import.js";
// Adopted into the window's shadow root by mountWindow (via the manifest's
// `styles`), not the global document — the window is isolated.
const styleSheet = importCss(import.meta.url, "./style.css");

import { mountWindow } from "../../app-mount.js";
import { tooltip } from "../../tooltip.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import {
  getIdentity,
  setHostname,
  getSharedPaths,
  setSharedPaths,
  getSharingEnabled,
  setSharingEnabled,
} from "../../net-fs/identity.js";
import { randomHostname } from "../../net-fs/hostnames.js";
import { broadcastHello, isStarted } from "../../net-fs/lobby.js";
import { invalidate as vfsInvalidate } from "../../vfs/index.js";
import { pickPath } from "../../file-picker.js";
import { getServingEnabledSync, setServingEnabled } from "../../net-web/config.js";
import { loadOrCreate, setPref } from "../../identity.js";
import { PERMISSIONS_PREF_KEY } from "../../scripting/permissions.js";
import { APPS } from "../../app-registry.js";

// Post-pick guard: the picker shows everything, so we refuse these
// system / owner-private slots after the user picks. Keep paths
// fully qualified so a deep-nested look-alike (e.g. /Work/Desktop)
// wouldn't accidentally match.
const RESERVED = new Set(["/Home/Trash", "/Home/Desktop"]);
// Prefix-blocked subtrees: any path inside these can't be shared
// either. /Home/Library holds Mail/Calendar/Cards data + the
// taskbar's Launcher pins — sharing those leaks private state and
// (for Launcher) confuses what "shared" even means.
const RESERVED_PREFIXES = ["/Home/Library"];

function isReserved(path) {
  if (RESERVED.has(path)) return true;
  return RESERVED_PREFIXES.some((p) => path === p || path.startsWith(p + "/"));
}

export function create() {
  let win = null;
  let els = null;

  function isVisible() {
    return !!(win && win.isConnected && !win.classList.contains("minimized"));
  }

  async function show() {
    await mountWindow({
      app: "settings-sharing",
      title: "Sharing",
      singleton: true,
      minimized: true,
      utility: true,
      noMinimize: true,
      noMaximize: true,
      noResize: true,
      isolated: true,
      styles: [styleSheet],
      body: buildBody,
      setup: wireUp,
    });
    await refresh();
    showWindowGroup(win);
    els.hostnameInput.focus();
    els.hostnameInput.select();
  }

  function hide() {
    if (win) hideWindowGroup(win);
  }

  function onQuit() {
    win = null;
    els = null;
  }

  function wireUp(mountedWin) {
    win = mountedWin;
    els.enabledToggle.addEventListener("change", onToggleEnabled);
    els.saveHostBtn.addEventListener("click", saveHostname);
    els.shuffleHostBtn.addEventListener("click", shuffleHostname);
    els.hostnameInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        saveHostname();
      } else if (e.key === "Escape") {
        e.preventDefault();
        hide();
      }
    });
    els.addBtn.addEventListener("click", onAddFolder);
    els.webToggle.addEventListener("change", () => {
      setServingEnabled(els.webToggle.checked);
      setStatus(els.webToggle.checked ? "Web site on." : "Web site off.");
    });
  }

  function buildBody() {
    const root = document.createElement("div");
    root.className = "settings-sharing-body";

    // ── Master switch ──────────────────────────────────────────────────
    const enabledRow = document.createElement("label");
    enabledRow.className = "cb-sharing-enabled-row";
    const enabledToggle = document.createElement("input");
    enabledToggle.type = "checkbox";
    enabledToggle.className = "cb-sharing-enabled";
    const enabledLabel = document.createElement("span");
    enabledLabel.textContent = "Enable file sharing";
    enabledRow.append(enabledToggle, enabledLabel);
    root.appendChild(enabledRow);

    const blurb = document.createElement("div");
    blurb.className = "cb-sharing-blurb";
    blurb.append(
      "When on, peers see your computer in their ",
      Object.assign(document.createElement("b"), { textContent: "/Network" }),
      " folder and can browse / drop into the folders below.",
    );
    root.appendChild(blurb);

    // Wraps everything that depends on the master switch — dimmed via CSS
    // when disabled so the relationship reads at a glance.
    const gated = document.createElement("div");
    gated.className = "cb-sharing-gated";

    // ── Computer name ──────────────────────────────────────────────────
    const hostRow = document.createElement("label");
    hostRow.className = "cb-sharing-row";
    const hostLabel = document.createElement("span");
    hostLabel.className = "cb-sharing-label";
    hostLabel.textContent = "Computer Name";
    const hostnameInput = document.createElement("input");
    hostnameInput.className = "cb-sharing-hostname";
    hostnameInput.type = "text";
    hostnameInput.maxLength = 64;
    hostnameInput.spellcheck = false;
    hostnameInput.autocomplete = "off";
    const shuffleHostBtn = document.createElement("button");
    shuffleHostBtn.type = "button";
    shuffleHostBtn.className = "cb-sharing-shuffle";
    tooltip(shuffleHostBtn, "Generate a new name");
    const shuffleIcon = document.createElement("span");
    shuffleIcon.className = "px-icon px-reload";
    shuffleHostBtn.appendChild(shuffleIcon);
    const saveHostBtn = document.createElement("button");
    saveHostBtn.className = "cb-sharing-save";
    saveHostBtn.textContent = "Save";
    const hostInputRow = document.createElement("div");
    hostInputRow.className = "cb-sharing-host-input-row";
    hostInputRow.append(hostnameInput, shuffleHostBtn, saveHostBtn);
    hostRow.append(hostLabel, hostInputRow);
    gated.appendChild(hostRow);

    // ── Shared folders list ────────────────────────────────────────────
    const sharedSection = document.createElement("div");
    sharedSection.className = "cb-sharing-row";
    const sharedLabel = document.createElement("span");
    sharedLabel.className = "cb-sharing-label";
    sharedLabel.textContent = "Shared Folders";
    const sharedList = document.createElement("ul");
    sharedList.className = "cb-sharing-folders";
    const addRow = document.createElement("div");
    addRow.className = "cb-sharing-add-row";
    const addBtn = document.createElement("button");
    addBtn.className = "cb-sharing-add-btn";
    addBtn.textContent = "Add Folder…";
    addRow.append(addBtn);
    sharedSection.append(sharedLabel, sharedList, addRow);
    gated.appendChild(sharedSection);

    const status = document.createElement("div");
    status.className = "cb-sharing-status";
    status.hidden = true;
    gated.appendChild(status);

    root.appendChild(gated);

    // ── Web site (net-web) ─────────────────────────────────────────────
    const webDivider = document.createElement("div");
    webDivider.className = "cb-sharing-divider";
    root.appendChild(webDivider);

    const webRow = document.createElement("label");
    webRow.className = "cb-sharing-enabled-row";
    const webToggle = document.createElement("input");
    webToggle.type = "checkbox";
    webToggle.className = "cb-sharing-enabled";
    const webLabel = document.createElement("span");
    webLabel.textContent = "Serve my web site";
    webRow.append(webToggle, webLabel);
    root.appendChild(webRow);

    const webBlurb = document.createElement("div");
    webBlurb.className = "cb-sharing-blurb";
    webBlurb.append(
      "When on, peers can browse your site in ",
      Object.assign(document.createElement("b"), { textContent: "Surf" }),
      ". Edit its pages in Weave.",
    );
    root.appendChild(webBlurb);

    // ── Script permissions (issue #66) ─────────────────────────────────
    const permsDivider = document.createElement("div");
    permsDivider.className = "cb-sharing-divider";
    root.appendChild(permsDivider);

    const permsSection = document.createElement("div");
    permsSection.className = "cb-sharing-row";
    const permsLabel = document.createElement("span");
    permsLabel.className = "cb-sharing-label";
    permsLabel.textContent = "Script Permissions";
    const permsBlurb = document.createElement("div");
    permsBlurb.className = "cb-sharing-blurb";
    permsBlurb.textContent =
      "Apps that scripts have asked to control. “Ask” forgets the saved choice.";
    const permsList = document.createElement("ul");
    permsList.className = "cb-sharing-folders cb-sharing-perms";
    permsSection.append(permsLabel, permsBlurb, permsList);
    root.appendChild(permsSection);

    els = {
      enabledToggle,
      gated,
      hostnameInput,
      shuffleHostBtn,
      saveHostBtn,
      sharedList,
      addBtn,
      status,
      webToggle,
      permsList,
    };
    return root;
  }

  async function renderPermissions() {
    const prefs = (await loadOrCreate()).prefs;
    const perms = prefs[PERMISSIONS_PREF_KEY] || {};
    clearChildren(els.permsList);
    const ids = Object.keys(perms).sort();
    if (ids.length === 0) {
      const empty = document.createElement("li");
      empty.className = "empty-state cb-sharing-folder-empty";
      empty.textContent = "No scripts have asked for permission.";
      els.permsList.appendChild(empty);
      return;
    }
    for (const appId of ids) {
      const li = document.createElement("li");
      li.className = "cb-sharing-folder-row cb-sharing-perm-row";
      const name = document.createElement("span");
      name.className = "cb-sharing-folder-name";
      name.textContent = APPS[appId]?.label || appId;
      const sel = /** @type {any} */ (document.createElement("cb-select"));
      sel.options = [
        { value: "always", label: "Always" },
        { value: "never", label: "Never" },
        { value: "ask", label: "Ask" },
      ];
      sel.value = perms[appId];
      sel.addEventListener("change", async () => {
        const cur = { ...(await loadOrCreate()).prefs[PERMISSIONS_PREF_KEY] };
        if (sel.value === "ask") delete cur[appId];
        else cur[appId] = sel.value;
        await setPref(PERMISSIONS_PREF_KEY, cur);
        await renderPermissions();
      });
      li.append(name, sel);
      els.permsList.appendChild(li);
    }
  }

  async function refresh() {
    const id = await getIdentity();
    const enabled = await getSharingEnabled();
    els.enabledToggle.checked = enabled;
    applyEnabledState(enabled);
    els.hostnameInput.value = id.hostname;
    els.webToggle.checked = getServingEnabledSync();
    await renderFolders();
    await renderPermissions();
    setStatus("");
  }

  function clearChildren(el) {
    while (el.firstChild) el.removeChild(el.firstChild);
  }

  async function renderFolders() {
    const paths = await getSharedPaths();
    clearChildren(els.sharedList);
    if (paths.length === 0) {
      const empty = document.createElement("li");
      empty.className = "empty-state cb-sharing-folder-empty";
      empty.textContent = "No folders shared.";
      els.sharedList.appendChild(empty);
    } else {
      for (const p of paths) {
        const li = document.createElement("li");
        li.className = "cb-sharing-folder-row";
        const name = document.createElement("span");
        name.className = "cb-sharing-folder-name";
        name.textContent = p;
        const rm = document.createElement("button");
        rm.className = "cb-sharing-folder-rm";
        rm.type = "button";
        const rmIcon = document.createElement("span");
        rmIcon.className = "px-icon px-cancel";
        rm.appendChild(rmIcon);
        rm.title = "Stop sharing";
        rm.addEventListener("click", () => removeFolder(p));
        li.append(name, rm);
        els.sharedList.appendChild(li);
      }
    }
  }

  function applyEnabledState(enabled) {
    els.gated.classList.toggle("is-disabled", !enabled);
  }

  async function onToggleEnabled() {
    const next = els.enabledToggle.checked;
    await setSharingEnabled(next);
    applyEnabledState(next);
    setStatus(next ? "Sharing on." : "Sharing off.");
  }

  function shuffleHostname() {
    els.hostnameInput.value = randomHostname();
    els.hostnameInput.focus();
    els.hostnameInput.select();
    setStatus("");
  }

  async function saveHostname() {
    const next = els.hostnameInput.value.trim();
    if (!next) {
      setStatus("Name cannot be empty.");
      els.hostnameInput.focus();
      return;
    }
    const id = await getIdentity();
    if (next !== id.hostname) {
      await setHostname(next);
      // Tell peers right away if the lobby is up; otherwise the new name
      // goes out on the next hello when net-fs comes online.
      if (isStarted()) broadcastHello();
      vfsInvalidate("/Network");
    }
    setStatus("Saved.");
  }

  async function onAddFolder() {
    const picked = await pickPath({
      title: "Add Shared Folder",
      mode: "directory",
      startPath: "/Home",
      okLabel: "Share",
    });
    if (!picked) return;
    if (isReserved(picked)) {
      setStatus("Can't share " + picked + ".");
      return;
    }
    const current = await getSharedPaths();
    if (current.includes(picked)) {
      setStatus("Already shared.");
      return;
    }
    await setSharedPaths([...current, picked]);
    if (isStarted()) broadcastHello();
    // Desktop subscribers listen on /Home/Desktop; bump both so the
    // shared-folder overlay glyph re-renders alongside Filer.
    vfsInvalidate("/Home");
    vfsInvalidate("/Home/Desktop");
    vfsInvalidate("/Network");
    await renderFolders();
    setStatus("Added " + picked + ".");
  }

  async function removeFolder(path) {
    const current = await getSharedPaths();
    await setSharedPaths(current.filter((p) => p !== path));
    if (isStarted()) broadcastHello();
    // Desktop subscribers listen on /Home/Desktop; bump both so the
    // shared-folder overlay glyph re-renders alongside Filer.
    vfsInvalidate("/Home");
    vfsInvalidate("/Home/Desktop");
    vfsInvalidate("/Network");
    await renderFolders();
    setStatus("Removed " + path + ".");
  }

  function setStatus(text) {
    els.status.textContent = text || "";
    els.status.hidden = !text;
  }

  return { show, hide, isVisible, onQuit };
}
