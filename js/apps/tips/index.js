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
  "Using Chrome? Turn on “HTML in canvas” in your browser flags to unlock richer, hardware-accelerated system animations.",
  "There's a real Linux kernel running inside this computer — open the Linux app and your whole filesystem is waiting at /mnt/pc, shared over 9P.",
  "The Terminal isn't a toy: it's a genuine shell running WebAssembly coreutils directly over your real files.",
  "Mail, Chirp, Wire and the messengers are pure peer-to-peer — messages and files hop straight between machines, with no server in the middle.",
  "Open a document in Text or Paint, share its link, and a friend can edit it live alongside you in real time.",
  "DOOM, ScummVM, DOSBox, TIC-80 and a rack of retro consoles all run natively here — drop in a ROM and play.",
  "The Machines app boots whole guest operating systems in a virtual x86 PC, right inside a window.",
  "Butler is an AI assistant that runs entirely on your own machine — ask it a question, or just tell it to open an app for you.",
  "Automate the whole system: write a Wren script in Scribe, or drop one into Library › Scripts to add your own commands.",
  "Every file keeps its own version history automatically — right-click any document to travel back to an earlier draft.",
  "Double-click an .iso to mount it like a real CD, then visit Add/Remove Programs to install extra software on demand.",
  "Omnia is an offline time capsule: the complete 1911 Encyclopædia Britannica and Webster's 1913 dictionary, no connection needed.",
  "Build a site in Weave and actually host it from this computer — the Server app even shows its live request log and storage.",
  "Drop an alias into Library › Startup and it opens automatically every time you log on — exactly how this very window greeted you.",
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
