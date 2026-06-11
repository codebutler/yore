// Global window-level keyboard shortcuts. Owns Cmd/Ctrl-modifier combos
// that should work regardless of which app is focused — close, minimize,
// cycle windows — plus the `?` cheat-sheet overlay.
//
// Registered at app boot near the bottom of the broker stack: games and
// menus push above this, so they only see the keys we don't claim.

import { pushHandler, isTextInput } from "./keyboard.js";
import { activateWindow } from "./components/cb-window.js";
import { minimizeWindow } from "./window-actions.js";

function activeWindow() {
  return document.querySelector("cb-window.active");
}

// True when a keydown originates from the bare desktop — not from inside a
// window, dialog, menu, or any other focusable surface that might want the
// key for itself.
function isDesktopKey(e) {
  const path = e.composedPath?.() ?? [e.target];
  return !path.some((el) => {
    const tag = el?.tagName;
    return tag === "CB-WINDOW" || tag === "DIALOG" || tag === "CB-START-MENU";
  });
}

function visibleWindows() {
  return [...document.querySelectorAll("cb-window")].filter(
    (w) => !w.classList.contains("minimized"),
  );
}

function cycleWindow(direction) {
  const list = visibleWindows();
  if (list.length < 2) return;
  const cur = activeWindow();
  const i = cur ? list.indexOf(cur) : -1;
  const next = list[(i + direction + list.length) % list.length];
  if (next) activateWindow(next);
}

export function initWindowShortcuts() {
  pushHandler("window-shortcuts", (e) => {
    // Cmd (mac) or Ctrl (linux/win) modifies the shortcut keys. We never
    // claim plain letters here — those should reach the active app.
    const mod = e.metaKey || e.ctrlKey;

    // ? (Shift+/) toggles the cheat-sheet — no modifier needed, but ONLY
    // from the desktop: a keystroke originating inside any window, dialog,
    // or other floater belongs to that surface (terminals, games, text
    // fields — anything may bind a literal "?"). Walk composedPath, not
    // e.target: shadow roots retarget to the host.
    if (e.key === "?" && !isTextInput(e) && isDesktopKey(e)) {
      toggleHelp();
      return true;
    }

    if (!mod) return false;

    // Cmd+W / Ctrl+W → minimize active window. We don't actually close
    // (the app doesn't have a "destroy" concept for windows), but minimize
    // matches the muscle-memory expectation of "get this out of my way".
    if (e.key === "w" || e.key === "W") {
      const a = activeWindow();
      if (a) minimizeWindow(a);
      return true;
    }
    // Cmd+M / Ctrl+M → also minimize, matching standard macOS behaviour.
    if (e.key === "m" || e.key === "M") {
      const a = activeWindow();
      if (a) minimizeWindow(a);
      return true;
    }
    // Cmd+` → cycle forward through visible windows; Cmd+~ (Shift+`) → back.
    if (e.key === "`") {
      cycleWindow(1);
      return true;
    }
    if (e.key === "~") {
      cycleWindow(-1);
      return true;
    }
    return false;
  });
}

// ── Help overlay ──────────────────────────────────────────────────────
// Triggered by `?`. Lists the global shortcuts; clicking anywhere or
// pressing Escape dismisses it.

const HELP_ID = "kb-help-overlay";
let helpUnregister = null;

/** @type {Array<[string, Array<[string, string]>]>} */
const HELP_SECTIONS = [
  [
    "PLAYER",
    [
      ["Space", "Play / Pause"],
      ["← / →", "Seek ±5s"],
      ["Shift ← / →", "Previous / Next track"],
      ["↑ / ↓", "Volume ±5%"],
      ["M", "Mute"],
    ],
  ],
  [
    "GAMES & WALLPAPERS",
    [
      ["Space", "Pause / Resume"],
      ["Esc", "Quit"],
      ["← ↑ → ↓", "Move (Snake / Chomp / Invaders)"],
    ],
  ],
  [
    "CONTEXT MENU",
    [
      ["↑ / ↓", "Highlight item"],
      ["Enter", "Activate"],
      ["A–Z", "Jump to item by letter"],
      ["Esc", "Close"],
    ],
  ],
  [
    "WINDOWS",
    [
      ["⌘ W", "Minimize active window"],
      ["⌘ M", "Minimize active window"],
      ["⌘ `", "Cycle visible windows"],
      ["?", "Toggle this help"],
    ],
  ],
];

function toggleHelp() {
  if (document.getElementById(HELP_ID)) {
    closeHelp();
    return;
  }
  openHelp();
}

function closeHelp() {
  if (helpUnregister) {
    helpUnregister();
    helpUnregister = null;
  }
  const el = document.getElementById(HELP_ID);
  if (el) el.remove();
}

function row(parent, key, label) {
  const r = document.createElement("div");
  r.className = "cb-kb-help-row";
  const k = document.createElement("kbd");
  k.textContent = key;
  const s = document.createElement("span");
  s.textContent = label;
  r.appendChild(k);
  r.appendChild(s);
  parent.appendChild(r);
}

function openHelp() {
  const root = document.createElement("div");
  root.id = HELP_ID;
  root.className = "cb-kb-help";
  const panel = document.createElement("div");
  panel.className = "cb-kb-help-panel";
  root.appendChild(panel);

  const title = document.createElement("div");
  title.className = "cb-kb-help-title";
  title.textContent = "KEYBOARD SHORTCUTS";
  panel.appendChild(title);

  for (const [header, rows] of HELP_SECTIONS) {
    const s = document.createElement("div");
    s.className = "cb-kb-help-section";
    s.textContent = header;
    panel.appendChild(s);
    for (const [key, label] of rows) row(panel, key, label);
  }

  const foot = document.createElement("div");
  foot.className = "cb-kb-help-foot";
  foot.textContent = "click anywhere or press Esc to dismiss";
  panel.appendChild(foot);

  document.body.appendChild(root);
  root.addEventListener("click", closeHelp);

  // High-priority handler so Esc closes the overlay (and games don't also
  // see it). The underlying shortcut handler still owns `?` for re-toggle.
  helpUnregister = pushHandler("help-overlay", (e) => {
    if (e.key === "Escape") {
      closeHelp();
      return true;
    }
    return false;
  });
}
