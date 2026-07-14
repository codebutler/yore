// Global window-level keyboard shortcuts. Owns Cmd/Ctrl-modifier combos
// that should work regardless of which app is focused — close, minimize,
// cycle windows. Also home of the `?` cheat-sheet overlay, but the `?` KEY
// belongs to the DESKTOP's key handler (js/desktop/index.js imports
// toggleHelp) — a keystroke inside a window/dialog/terminal is that
// surface's to consume, so the overlay only opens from the bare desktop.
//
// Registered at app boot near the bottom of the broker stack: games and
// menus push above this, so they only see the keys we don't claim.

import { pushHandler, isTextInput } from "./keyboard.js";
import { activateWindow } from "./window-manager/index.js";
import { minimizeWindow } from "./window-actions.js";
import { WINDOW_SEL } from "./window-manager/window-el.js";

function activeWindow() {
  return document.querySelector(`${WINDOW_SEL}.active`);
}

function visibleWindows() {
  return [...document.querySelectorAll(WINDOW_SEL)].filter(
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

    if (!mod) return false;

    // The letter shortcuts below collide with readline/editor control chars
    // when Ctrl is the modifier (Ctrl+H = backspace, Ctrl+M = Return). On
    // Linux/Win, yield to a focused text surface (terminal, editor, input)
    // so those keys reach the app. Cmd (mac) never produces a control char,
    // so Cmd+H / Cmd+M still minimize while typing — matching macOS.
    const ctrlInText = e.ctrlKey && isTextInput(e);

    // Cmd+H / Ctrl+H → minimize active window. Mirrors macOS "Hide"
    // (Cmd+H), and unlike Cmd+W it doesn't fight the browser's native
    // close-tab shortcut. The app has no "destroy" concept for windows,
    // so "hide" maps to minimize.
    if (!ctrlInText && (e.key === "h" || e.key === "H")) {
      const a = activeWindow();
      if (a) minimizeWindow(a);
      return true;
    }
    // Cmd+M / Ctrl+M → also minimize, matching standard macOS behaviour.
    if (!ctrlInText && (e.key === "m" || e.key === "M")) {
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
// Triggered by `?` from the bare desktop (the desktop's key handler calls
// toggleHelp). Lists the global shortcuts; clicking anywhere or pressing
// Escape dismisses it.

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
      ["⌘ H", "Minimize active window"],
      ["⌘ M", "Minimize active window"],
      ["⌘ `", "Cycle visible windows"],
      ["?", "Toggle this help (from the desktop)"],
    ],
  ],
];

export function toggleHelp() {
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
