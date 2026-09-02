// Global window-level keyboard shortcuts. Owns Cmd/Ctrl-modifier combos
// that should work regardless of which app is focused — close, minimize,
// cycle windows. Also home of the `?` cheat-sheet overlay, but the `?` KEY
// belongs to the DESKTOP's key handler (js/desktop/index.js imports
// toggleHelp) — a keystroke inside a window/dialog/terminal is that
// surface's to consume, so the overlay only opens from the bare desktop.
//
// Registered at app boot near the bottom of the broker stack: games and
// menus push above this, so they only see the keys we don't claim.

import { pushHandler, isTextInput } from "./keyboard.ts";
import { activateWindow } from "./window-manager/index.ts";
import { minimizeWindow } from "./window-actions.ts";
import { WINDOW_SEL, type WindowEl } from "./window-manager/window-el.ts";

function activeWindow() {
  return document.querySelector<WindowEl>(`${WINDOW_SEL}.active`);
}

function visibleWindows() {
  return [...document.querySelectorAll<WindowEl>(WINDOW_SEL)].filter(
    (w) => !w.classList.contains("minimized"),
  );
}

function cycleWindow(direction: number) {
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
//
// ── Toolkit widgets via memoized dynamic import ──
// The Help overlay loads its toolkit, surface, and sheets on first use and
// caches them for subsequent opens.
//
// ── The help surface + shadow + layered-base cascade ──
// A body-mounted floater built from toolkit widgets loses the cascade
// unless its content lives in a shadow root with layeredBaseSheets()
// adopted — otherwise unlayered base.css beats the toolkit's @layer-wrapped
// widget state classes. This mirrors js/quick-look.js's buildShell(): a host stamped
// `yore-popup` (the hit-test contract — a click on the panel must not read as
// "clicked outside" and deactivate the window underneath), with its OWN
// shadow root adopting layeredBaseSheets(). The Surface doubles as the
// dimmed, full-viewport backdrop (flex-centering its shadow content) rather
// than a small anchored bubble.
//
// z-index: the classic overlay sat at z-index 11000 — ABOVE the taskbar
// (1000) so the dim covers it too. None of the shared named z-bands land
// there (taskbar=1000, modal=800, menu=110000), so the z is set explicitly
// to preserve that exact stacking rather than reaching for a named band
// that would either sit under the taskbar or (at `menu`) absurdly high.
const HELP_Z = 11000;

let shell: HelpShell | null = null; // { surface, panel }
let buildToken = 0;
let helpUnregister: (() => void) | null = null;

/** @type {Array<[string, Array<[string, string]>]>} */
const HELP_SECTIONS: Array<[string, Array<[string, string]>]> = [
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
  if (shell) {
    closeHelp();
    return;
  }
  openHelp();
}

function closeHelp() {
  // Bump the token even with no shell up yet — cancels an in-flight
  // openHelp() build so a rapid toggle-toggle can't land a stale open.
  buildToken++;
  if (helpUnregister) {
    helpUnregister();
    helpUnregister = null;
  }
  if (!shell) return;
  const s = shell;
  shell = null;
  // Fade the whole backdrop (panel + dim) out, then tear down — the classic
  // overlay removed itself instantly on click/Esc; this adds a brief exit
  // fade instead, matching quick-look's exit choreography.
  void s.surface.exit({ opacity: "0" }, 120).then(() => teardownShell(s));
}

function teardownShell(s: HelpShell) {
  // panel.dispose() rides surface.own()'s registered disposer (wired in
  // buildShell) — mirrors js/quick-look.js's teardownShell.
  s.surface.dispose();
}

async function openHelp() {
  const myToken = ++buildToken;
  const tk = await loadEngine();
  if (myToken !== buildToken) return; // closed (or re-toggled) before ready

  const s = await buildShell(tk);
  if (myToken !== buildToken) {
    // Closed while the shell was still being built — tear the orphan down
    // instead of leaving an unowned Surface attached to the page.
    teardownShell(s);
    return;
  }
  shell = s;

  // High-priority handler so Esc closes the overlay (and games don't also
  // see it). The underlying shortcut handler still owns `?` for re-toggle.
  helpUnregister = pushHandler("help-overlay", (e) => {
    if (e.key === "Escape") {
      closeHelp();
      return true;
    }
    return false;
  });

  // Open animation — the backdrop fades in, the panel pops in — matching
  // the classic instant-appear overlay with a bit more polish (same choice
  // quick-look made porting its own backdrop).
  s.surface.enter({ opacity: "0" }, 120);
  s.panel.enter({ opacity: "0", transform: "scale(0.96)" }, 140);
}

// ── Engine loading (memoized dynamic import) ────────────────────────────

let enginePromise: ReturnType<typeof buildEngine> | null = null;
function buildEngine() {
  return Promise.all([
    import("../sdk/gui/toolkit.ts"),
    import("../sdk/gui/internal/legacy/box.ts"),
    import("../sdk/gui/internal/legacy/widget.ts"),
    import("./app-styles.ts"),
  ]).then(([tk, { Box }, { Widget }, stylesMod]) => ({
    Box,
    accent: tk.accent,
    fg: tk.fg,
    bgWindow: tk.bgWindow,
    Widget,
    layeredBaseSheets: stylesMod.layeredBaseSheets,
  }));
}
function loadEngine() {
  return (enginePromise ??= buildEngine());
}
type Engine = Awaited<ReturnType<typeof buildEngine>>;
type HelpShell = Awaited<ReturnType<typeof buildShell>>;

// ── Shell (Surface + panel chrome) ──────────────────────────────────────

async function buildShell(tk: Engine) {
  const { Box, Widget, layeredBaseSheets, accent, fg, bgWindow } = tk;

  class HelpPanel extends Box {
    mountIn(root: ShadowRoot): void {
      root.appendChild(this.node);
    }
  }
  class HelpSurface extends Widget {
    readonly contentRoot: ShadowRoot;

    constructor() {
      super("yore-surface");
      this.fixed().z(HELP_Z);
      this.contentRoot = this.node.attachShadow({ mode: "open" });
      this.node.addEventListener("click", closeHelp);
      this.own(() => this.node.removeEventListener("click", closeHelp));
    }

    content(panel: HelpPanel): void {
      panel.mountIn(this.contentRoot);
      this.own(() => panel.dispose());
    }

    mount(): void {
      document.body.appendChild(this.node);
    }
  }

  const surface = new HelpSurface()
    .inset(0)
    .flexCol()
    .items("center")
    .justify("center")
    .bg("rgb(0 0 0 / 0.35)");
  surface.mount();
  // Click ANYWHERE dismisses — including the panel itself (parity with the
  // classic `root.addEventListener("click", closeHelp)`, where the panel
  // was a descendant of the full-viewport root so every click bubbled to
  // it). A `click` on the Surface host fires for shadow-content clicks too
  // (composed, bubbles across the shadow boundary), so one listener here
  // covers backdrop AND panel.
  surface.contentRoot.adoptedStyleSheets = await layeredBaseSheets();

  const panel = new HelpPanel()
    .flexCol()
    .minW(320)
    .maxW(480)
    .padT(18)
    .padX(22)
    .padB(14)
    .border(accent(0.55))
    .bg(bgWindow())
    .color(fg(0.85))
    .shadow(`4px 4px 0 ${accent(0.2)}`);

  // The classic sheet declared `.yore-kb-help-title { margin-bottom: 6px }`,
  // but the panel was a plain (non-flex) block container there, where
  // adjacent-sibling margins COLLAPSE — the title's 6px never painted; only
  // the first section header's own 10px margin-top did (max(6,10)=10). A
  // toolkit Box panel is flexCol() (display:flex), where flex-children
  // margins do NOT collapse, so keeping mB(6) here would paint a real
  // 16px gap instead of the classic's rendered 10px. Omit it — the first
  // section header's mT(10) below reproduces the painted spacing exactly
  // (gui-apps.md: "port what painted, not what the stylesheet declares").
  const title = new Box()
    .size(16)
    .letterSpacing(0.08)
    .padB(10)
    .borderBottom(accent(0.4))
    .color(accent(0.95))
    .text("KEYBOARD SHORTCUTS");
  panel.child(title);

  for (const [header, rows] of HELP_SECTIONS) {
    const sectionHeader = new Box()
      .mT(10)
      .mB(4)
      .size(11)
      .letterSpacing(0.08)
      .color(fg(0.55))
      .text(header);
    panel.child(sectionHeader);
    for (const [key, label] of rows) panel.child(buildRow(tk, key, label));
  }

  const foot = new Box()
    .mT(12)
    .padT(8)
    .borderTop(accent(0.25), "dashed")
    .size(12)
    .color(fg(0.45))
    .align("center")
    .text("click anywhere or press Esc to dismiss");
  panel.child(foot);

  surface.content(panel);

  return { surface, panel };
}

function buildRow(tk: Pick<Engine, "Box" | "accent" | "fg">, key: string, label: string) {
  const { Box, accent, fg } = tk;
  const row = new Box()
    .flexRow()
    .items("baseline") // flexRow() defaults align-items to center
    .gap(12)
    .padY(2)
    .size(15);

  const kbd = new Box()
    .flex("0 0 auto")
    .minW(86)
    .padY(1)
    .padX(6)
    .border(accent(0.5))
    .bg(accent(0.06))
    .size(14)
    .color(fg(0.95))
    .align("center")
    .text(key);

  const labelSpan = new Box().growAuto().color(fg(0.75)).text(label);

  row.children([kbd, labelSpan]);
  return row;
}
