// Retro — multi-system console emulator (NES / SNES / GB / GBA), one app
// for every system. The emulation engine is EmulatorJS (vendored under
// vendor/emulatorjs/ — wasm libretro cores + frontend), hosted in a
// same-origin iframe (player.html) because it assumes ownership of its
// document. This module owns the classic-emulator chrome — menubar
// (File / Emulation / Help), status bar — and drives the iframe over
// postMessage (protocol documented in player.js).
//
// EmulatorJS can't hot-swap games on a live instance, so every ROM load
// swaps in a fresh iframe. Saves/savestates persist in the emulator's own
// IndexedDB, keyed by game name.

import { importCss } from "../../css-import.js";
// Adopted into the window's shadow root by mountWindow (via the manifest's
// `styles`), not the global document — the window is isolated.
const styleSheet = importCss(import.meta.url, "./style.css");

import { mountWindow, getSingletonWindow } from "../../app-mount.js";
import { loadTemplate } from "../../template-loader.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { alertDialog } from "../../dialog.js";
import { pickPath } from "../../file-picker.js";
import { readBlob, stat } from "../../vfs/index.js";
import { entryFilename } from "../../file-handlers.js";
import { SYSTEMS, systemForFilename } from "./manifest.js";

const RECENT_KEY = "cb.retro.recent";
const MAX_RECENT = 8;

function loadRecents() {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) || "[]");
    return Array.isArray(v) ? v.filter((p) => typeof p === "string") : [];
  } catch {
    return [];
  }
}

function saveRecents(paths) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(paths.slice(0, MAX_RECENT)));
  } catch {
    // Quota / private mode — recents are a nicety, not state.
  }
}

export function create() {
  let bodyRoot = null;
  /** @type {HTMLIFrameElement | null} */
  let frame = null;
  // null = no game; otherwise { name, system, started, paused, muted }
  let game = null;
  let onMessage = null;

  function win() {
    return getSingletonWindow("retro");
  }

  function isVisible() {
    const w = win();
    return !!(w && !w.classList.contains("minimized"));
  }

  async function show() {
    const w = await mountWindow({
      app: "retro",
      title: "Retro",
      singleton: true,
      width: 660,
      height: 580,
      isolated: true,
      styles: [styleSheet],
      body: () => loadTemplate("js/apps/retro/template.html", "tpl-retro"),
      setup: wireUp,
    });
    showWindowGroup(w);
    return w;
  }

  function hide() {
    const w = win();
    if (w) hideWindowGroup(w);
  }

  function setStatus(text) {
    const el = bodyRoot?.querySelector(".retro-statusbar");
    if (el) el.textContent = text;
  }

  function refreshStatus() {
    if (!game) {
      setStatus("No game loaded");
    } else if (!game.started) {
      setStatus(`Loading ${game.name}…`);
    } else {
      const sys = SYSTEMS[game.system];
      const bits = [game.name, `${sys.label} (${sys.core})`];
      if (game.paused) bits.push("Paused");
      if (game.muted) bits.push("Muted");
      setStatus(bits.join(" — "));
    }
  }

  function post(msg, transfer) {
    frame?.contentWindow?.postMessage(msg, window.location.origin, transfer || []);
  }

  // ── ROM loading ──────────────────────────────────────────────────

  function rememberRecent(path) {
    const rest = loadRecents().filter((p) => p !== path);
    saveRecents([path, ...rest]);
  }

  async function loadRom(entry) {
    const name = entry.origName || entry.label || entry.name || "game";
    const system = systemForFilename(entryFilename(entry));
    if (!system) {
      alertDialog(
        `“${name}” isn’t a ROM Retro recognises. Supported: ` +
          Object.values(SYSTEMS)
            .map((s) => s.exts.map((e) => "." + e).join(" "))
            .join("  "),
        { title: "Unknown ROM type" },
      );
      return;
    }
    let buf;
    try {
      buf = await (await readBlob(entry.path)).arrayBuffer();
    } catch (e) {
      alertDialog(`Couldn’t read “${name}”: ${e?.message || e}`, { title: "Retro" });
      return;
    }

    // Fresh iframe per load — EmulatorJS can't reload a game in place.
    bodyRoot.querySelector(".retro-launch")?.setAttribute("hidden", "");
    frame?.remove();
    frame = document.createElement("iframe");
    frame.className = "retro-frame";
    frame.src = "js/apps/retro/player.html";
    const myFrame = frame;
    bodyRoot.querySelector(".retro-stage").append(frame);

    game = { name, system, started: false, paused: false, muted: false };
    refreshStatus();
    if (entry.path) rememberRecent(entry.path);

    // The handshake (player-ready → load → game-started) is per-iframe:
    // a fresh listener per load, the old one (bound to the replaced
    // frame's contentWindow) is dropped.
    if (onMessage) window.removeEventListener("message", onMessage);
    const thisGame = game;
    onMessage = (e) => {
      if (e.origin !== window.location.origin) return;
      if (e.source !== myFrame.contentWindow) return;
      if (e.data?.type === "player-ready") {
        myFrame.contentWindow.postMessage(
          { cmd: "load", core: thisGame.system, name: thisGame.name, rom: buf },
          window.location.origin,
          [buf],
        );
      } else if (e.data?.type === "game-started") {
        thisGame.started = true;
        refreshStatus();
      }
    };
    window.addEventListener("message", onMessage);
  }

  async function openRomPicker() {
    const path = await pickPath({
      title: "Open ROM",
      mode: "file",
      startPath: "/Home",
      okLabel: "Open",
      parent: win(),
    });
    if (!path) return;
    const entry = await stat(path);
    if (entry) await loadRom(entry);
  }

  async function openRecent(path) {
    let entry = null;
    try {
      entry = await stat(path);
    } catch {
      // fall through to the missing-file handling below
    }
    if (!entry) {
      saveRecents(loadRecents().filter((p) => p !== path));
      alertDialog(`“${path}” is gone — removed from Recent ROMs.`, { title: "Retro" });
      return;
    }
    await loadRom(entry);
  }

  // ── Menus ────────────────────────────────────────────────────────

  function fileMenuItems() {
    /** @type {Array<any>} */
    const items = [{ label: "Open ROM…", action: openRomPicker }];
    const recents = loadRecents();
    if (recents.length) {
      items.push({ separator: true });
      for (const p of recents) {
        items.push({ label: p.split("/").pop(), action: () => openRecent(p) });
      }
      items.push({ separator: true });
      items.push({ label: "Clear Recent ROMs", action: () => saveRecents([]) });
    }
    return items;
  }

  function emulationMenuItems() {
    const running = !!game?.started;
    return [
      {
        label: game?.paused ? "Resume" : "Pause",
        disabled: !running,
        action: () => {
          game.paused = !game.paused;
          post({ cmd: game.paused ? "pause" : "resume" });
          refreshStatus();
        },
      },
      {
        label: "Reset",
        disabled: !running,
        action: () => {
          game.paused = false;
          post({ cmd: "reset" });
          refreshStatus();
        },
      },
      { separator: true },
      {
        label: "Save State",
        disabled: !running,
        action: () => post({ cmd: "save-state", slot: 1 }),
      },
      {
        label: "Load State",
        disabled: !running,
        action: () => post({ cmd: "load-state", slot: 1 }),
      },
      { separator: true },
      {
        label: "Mute",
        indicator: "check",
        current: !!game?.muted,
        disabled: !running,
        action: () => {
          game.muted = !game.muted;
          post({ cmd: "set-muted", muted: game.muted });
          refreshStatus();
        },
      },
    ];
  }

  function helpMenuItems() {
    return [
      {
        label: "About Retro",
        action: () =>
          alertDialog(
            "Retro — multi-system console emulator.\n\n" +
              Object.values(SYSTEMS)
                .map((s) => `${s.label}: ${s.exts.map((e) => "." + e).join(" ")}`)
                .join("\n") +
              "\n\nPowered by EmulatorJS + libretro cores (vendored).",
            { title: "About Retro" },
          ),
      },
    ];
  }

  function wireUp(w, root) {
    bodyRoot = root;
    root.querySelector(".retro-menu-file").items = fileMenuItems;
    root.querySelector(".retro-menu-emulation").items = emulationMenuItems;
    root.querySelector(".retro-menu-help").items = helpMenuItems;

    const list = root.querySelector(".retro-launch-systems");
    for (const sys of Object.values(SYSTEMS)) {
      const li = document.createElement("li");
      li.append(`${sys.label} `);
      const exts = document.createElement("span");
      exts.className = "retro-sys-exts";
      exts.textContent = sys.exts.map((e) => "." + e).join(" ");
      li.append(exts);
      list.append(li);
    }
    refreshStatus();
  }

  // file-opener hook (Open With ▸ Retro on .nes/.sfc/.gb/.gba files,
  // and the default opener via file-opener's ROM ext routing).
  async function openFile(entry) {
    await show();
    await loadRom(entry);
  }

  function onQuit() {
    if (onMessage) window.removeEventListener("message", onMessage);
    onMessage = null;
    frame = null;
    game = null;
    bodyRoot = null;
  }

  return { show, hide, isVisible, openFile, onQuit };
}
