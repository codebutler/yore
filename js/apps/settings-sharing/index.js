// Sharing settings — Van/VanX rendering. Master enable/disable, computer
// name (visible to peers under /Network), and the list of folders peers
// can browse + drop files into. Writes through js/net-fs/identity.js and
// triggers a hello re-broadcast on hostname save so connected peers pick
// up the new name immediately.
//
// Reactive surface (small): the master-switch "is-disabled" overlay on
// the gated section, the shared-folder list, the live status line, and
// the web-serving toggle. The hostname input stays uncontrolled — its
// value is only read at save time and only written programmatically by
// the Shuffle button — so we keep a direct DOM ref instead of round-
// tripping every keystroke through state.

import { van, vanX } from "../../../vendor/van/van.mjs";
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

const { div, span, b, ul, li, label, input, button } = van.tags;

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
  let hostnameInput = /** @type {HTMLInputElement|null} */ (null);

  const state = vanX.reactive({
    enabled: false,
    folders: /** @type {string[]} */ ([]),
    status: "",
    webEnabled: false,
  });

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
      setup: (w) => {
        win = w;
      },
    });
    await refresh();
    showWindowGroup(win);
    if (hostnameInput) {
      hostnameInput.focus();
      hostnameInput.select();
    }
  }

  function hide() {
    if (win) hideWindowGroup(win);
  }

  function onQuit() {
    win = null;
    hostnameInput = null;
  }

  function buildBody() {
    hostnameInput = input({
      class: "cb-sharing-hostname",
      type: "text",
      maxLength: 64,
      spellcheck: false,
      autocomplete: "off",
      onkeydown: (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          saveHostname();
        } else if (e.key === "Escape") {
          e.preventDefault();
          hide();
        }
      },
    });

    const shuffleBtn = button(
      {
        type: "button",
        class: "cb-sharing-shuffle",
        onclick: shuffleHostname,
      },
      span({ class: "px-icon px-reload" }),
    );
    tooltip(shuffleBtn, "Generate a new name");

    return div(
      { class: "settings-sharing-body" },
      // ── Master switch ──────────────────────────────────────────────
      label(
        { class: "cb-sharing-enabled-row" },
        input({
          type: "checkbox",
          class: "cb-sharing-enabled",
          checked: () => (state.enabled ? "checked" : null),
          onchange: (e) => onToggleEnabled(e.target.checked),
        }),
        span("Enable file sharing"),
      ),
      div(
        { class: "cb-sharing-blurb" },
        "When on, peers see your computer in their ",
        b("/Network"),
        " folder and can browse / drop into the folders below.",
      ),
      // Everything that depends on the master switch — dimmed via the
      // is-disabled class so the relationship reads at a glance.
      div(
        { class: () => "cb-sharing-gated" + (state.enabled ? "" : " is-disabled") },
        // ── Computer name ────────────────────────────────────────────
        label(
          { class: "cb-sharing-row" },
          span({ class: "cb-sharing-label" }, "Computer Name"),
          div(
            { class: "cb-sharing-host-input-row" },
            hostnameInput,
            shuffleBtn,
            button({ class: "cb-sharing-save", onclick: saveHostname }, "Save"),
          ),
        ),
        // ── Shared folders list ──────────────────────────────────────
        div(
          { class: "cb-sharing-row" },
          span({ class: "cb-sharing-label" }, "Shared Folders"),
          // Bind the whole UL: a function-child must return a SINGLE Node
          // (Van wraps it in a binding and replaces the node on change).
          // Returning an array would be coerced to a Text node. The
          // alternative is vanX.list with in-place vanX.replace mutation —
          // surgical, but the list is small + changes are rare, so a
          // full rebuild reads clearer here.
          () => {
            const items =
              state.folders.length === 0
                ? [li({ class: "empty-state cb-sharing-folder-empty" }, "No folders shared.")]
                : state.folders.map((p) =>
                    li(
                      { class: "cb-sharing-folder-row" },
                      span({ class: "cb-sharing-folder-name" }, p),
                      button(
                        {
                          type: "button",
                          class: "cb-sharing-folder-rm",
                          title: "Stop sharing",
                          onclick: () => removeFolder(p),
                        },
                        span({ class: "px-icon px-cancel" }),
                      ),
                    ),
                  );
            return ul({ class: "cb-sharing-folders" }, items);
          },
          div(
            { class: "cb-sharing-add-row" },
            button({ class: "cb-sharing-add-btn", onclick: onAddFolder }, "Add Folder…"),
          ),
        ),
        div(
          {
            class: "cb-sharing-status",
            hidden: () => (state.status ? null : "hidden"),
          },
          () => state.status,
        ),
      ),
      // ── Web site (net-web) ───────────────────────────────────────────
      div({ class: "cb-sharing-divider" }),
      label(
        { class: "cb-sharing-enabled-row" },
        input({
          type: "checkbox",
          class: "cb-sharing-enabled",
          checked: () => (state.webEnabled ? "checked" : null),
          onchange: (e) => {
            state.webEnabled = e.target.checked;
            setServingEnabled(e.target.checked);
            state.status = e.target.checked ? "Web site on." : "Web site off.";
          },
        }),
        span("Serve my web site"),
      ),
      div(
        { class: "cb-sharing-blurb" },
        "When on, peers can browse your site in ",
        b("Surf"),
        ". Edit its pages in Weave.",
      ),
    );
  }

  async function refresh() {
    const id = await getIdentity();
    state.enabled = await getSharingEnabled();
    state.webEnabled = getServingEnabledSync();
    state.folders = await getSharedPaths();
    state.status = "";
    if (hostnameInput) hostnameInput.value = id.hostname;
  }

  async function onToggleEnabled(next) {
    state.enabled = next;
    await setSharingEnabled(next);
    state.status = next ? "Sharing on." : "Sharing off.";
  }

  function shuffleHostname() {
    if (!hostnameInput) return;
    hostnameInput.value = randomHostname();
    hostnameInput.focus();
    hostnameInput.select();
    state.status = "";
  }

  async function saveHostname() {
    if (!hostnameInput) return;
    const next = hostnameInput.value.trim();
    if (!next) {
      state.status = "Name cannot be empty.";
      hostnameInput.focus();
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
    state.status = "Saved.";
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
      state.status = "Can't share " + picked + ".";
      return;
    }
    if (state.folders.includes(picked)) {
      state.status = "Already shared.";
      return;
    }
    const next = [...state.folders, picked];
    await setSharedPaths(next);
    state.folders = next;
    if (isStarted()) broadcastHello();
    // Desktop subscribers listen on /Home/Desktop; bump both so the
    // shared-folder overlay glyph re-renders alongside Filer.
    vfsInvalidate("/Home");
    vfsInvalidate("/Home/Desktop");
    vfsInvalidate("/Network");
    state.status = "Added " + picked + ".";
  }

  async function removeFolder(path) {
    const next = state.folders.filter((p) => p !== path);
    await setSharedPaths(next);
    state.folders = next;
    if (isStarted()) broadcastHello();
    vfsInvalidate("/Home");
    vfsInvalidate("/Home/Desktop");
    vfsInvalidate("/Network");
    state.status = "Removed " + path + ".";
  }

  return { show, hide, isVisible, onQuit };
}
