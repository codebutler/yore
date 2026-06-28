// Tips — the classic "Tip of the Day" welcome dialog. Shows a rotating
// hint and a "Show Tips on StartUp" checkbox. The checkbox is backed by
// the filesystem, not a pref: it's ticked iff an alias to this app lives
// in /Home/Library/Startup (the folder startup.js opens at boot). Ticking
// it writes that alias; unticking removes it. So the box always reflects
// reality — delete the alias in Filer and the box unticks, drop one in and
// it ticks.
//
// The alias targets `tips:startup` (the app's own URL scheme, see
// js/url-schemes.js) so a boot-time launch lands in openUrl() — same as
// Stickies. system-defaults.js seeds the alias on first run.

import { importCss } from "../../css-import.js";
// Adopted into the window's shadow root by mountWindow (manifest `styles`),
// not the global document — the window is isolated.
const styleSheet = importCss(import.meta.url, "./style.css");

import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { mountWindow } from "../../app-mount.js";
import { quitApp } from "../../app-registry.js";
import { loadTemplate } from "../../template-loader.js";
import { list, write, remove } from "../../vfs/index.js";

const STARTUP_DIR = "/Home/Library/Startup";
const STARTUP_NAME = "Tips";
const STARTUP_PATH = STARTUP_DIR + "/" + STARTUP_NAME;
const STARTUP_TARGET = "tips:startup";

const TIPS = [
  "Drag a window by its title bar to move it. Double-click the title bar to roll it up.",
  "Right-click the desktop or any icon to open a context menu of things you can do.",
  "Open the Start menu to launch any app — or press the Run command to type one by name.",
  "Drop an alias into Library › Startup and it opens automatically every time you log on.",
  "Stickies keeps little notes pinned to your desktop. Try jotting down a reminder.",
  "Filer can show file Properties, Version History, and a Quick Look preview from its menus.",
  "Most document apps autosave drafts, so you can close a window without losing your work.",
  "Surf the web, send Mail, and chat with Buddies — all without leaving the desktop.",
  "You can change the wallpaper and screensaver in the Settings control panels.",
  "Uncheck “Show Tips on StartUp” below when you feel comfortable with the program.",
];

// ── Startup-folder backing for the checkbox ─────────────────────────────

// True when the Startup alias exists. We list the parent rather than stat
// the path: the boot orchestrator (js/startup.js) decides what auto-launches
// by listing this folder, so listing is the authoritative "will Tips open at
// startup" check — it mirrors boot behavior exactly.
async function isStartupEnabled() {
  try {
    const items = await list(STARTUP_DIR);
    return items.some((it) => it.name === STARTUP_NAME);
  } catch {
    return false;
  }
}

async function setStartupEnabled(on) {
  if (on) {
    await write(STARTUP_PATH, { type: "shortcut", target: STARTUP_TARGET, icon: "px-lightbulb" });
  } else {
    try {
      await remove(STARTUP_PATH);
    } catch (err) {
      if (err?.code !== "ENOENT") throw err;
    }
  }
}

// Factory: registry calls this on first launch and holds the returned
// instance until the window closes. Closure-local state is released for GC
// at that point — next launch builds a fresh instance.
export function create() {
  let win = null;
  let textEl = null;
  let checkEl = null;
  let tipIndex = 0;

  function isVisible() {
    return !!(
      win &&
      win.isConnected &&
      !win.classList.contains("minimized") &&
      !win.dataset.closed
    );
  }

  function onQuit() {
    win = textEl = checkEl = null;
  }

  function renderTip() {
    if (textEl) textEl.textContent = TIPS[tipIndex % TIPS.length];
  }

  function nextTip() {
    tipIndex = (tipIndex + 1) % TIPS.length;
    renderTip();
  }

  async function refreshCheckbox() {
    if (checkEl) checkEl.checked = await isStartupEnabled();
  }

  async function show() {
    await mountWindow({
      app: "tips",
      title: "Tip of the Day",
      singleton: true,
      minimized: true,
      noMaximize: true,
      noResize: true,
      utility: true,
      width: 460,
      height: 250,
      isolated: true,
      styles: [styleSheet],
      body: () => loadTemplate("js/apps/tips/template.html", "tpl-tips"),
      setup: wireUp,
    });
    showWindowGroup(win);
    renderTip();
    await refreshCheckbox();
  }

  function hide() {
    if (win) hideWindowGroup(win);
  }

  // Boot-time entry. The Startup alias targets `tips:startup`, so a login
  // launch lands here (rest === "startup"); a normal Start-menu launch goes
  // through show(). Both just open the tip window — same as Stickies.
  async function openUrl(_url, _parsed) {
    await show();
  }

  function wireUp(mountedWin, root) {
    win = mountedWin;
    textEl = root.querySelector("#tips-text");
    checkEl = /** @type {HTMLInputElement} */ (root.querySelector("#tips-startup-check"));

    renderTip();

    root.querySelector("#tips-next").addEventListener("click", nextTip);
    root.querySelector("#tips-close").addEventListener("click", () => quitApp("tips"));

    checkEl.addEventListener("change", async () => {
      try {
        await setStartupEnabled(checkEl.checked);
      } catch (e) {
        console.error("[tips] failed to update startup item", e);
        // Re-sync the box to the real filesystem state on failure.
        await refreshCheckbox();
      }
    });

    // Reflect filesystem reality whenever the window comes back into view —
    // the user may have deleted the alias in Filer in the meantime.
    const obs = new MutationObserver(() => {
      if (isVisible()) refreshCheckbox();
    });
    obs.observe(win, { attributes: true, attributeFilter: ["class"] });
  }

  return { show, hide, isVisible, openUrl, onQuit };
}
