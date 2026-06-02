// The v2 DESKTOP surface — host-realm system chrome that sits BEHIND windows and
// BELOW the taskbar. It is the cb-desktop equivalent: a blueprint grid wallpaper
// canvas, the top-right desktop-icon column, and the seeded "welcome to pc."
// sticky note. Mirrors v1 (js/desktop/index.js + js/canvas-grid.js +
// css/cb-desktop.css + css/cb-desktop-icon.css + js/desktop/section-layout.js).
//
// HOST REALM (js/system/**, DOM-allowed): the desktop is NOT a SES app — it has
// no compartment. It builds inert pc-ui specs and realizes them under the GLOBAL
// emotion instance (it lives in document.body, outside any per-app shadow), then
// appends two stacked layers to the body so windows (z >= windowBase) paint over
// them and the taskbar (z = taskbar) stays above:
//   (1) BACKGROUND grid canvas at Z.background (0) — a raw host <canvas> drawing
//       the theme-aware 10px blueprint grid (the v1 default wallpaper). It carries
//       pointer-events:none so clicks fall through to the icon layer / windows.
//   (2) DESKTOP ICON layer at Z.desktop (10) — lists /Home/Desktop via the host
//       VFS + three DOM-only built-ins (PC / Network / Trash), positioned via the
//       v1 section-layout geometry (top-right anchor, COL_W 96 / ROW_H 80, Trash
//       pinned to its own bottom band). Re-renders on vfs.subscribe('/Home/Desktop')
//       + ('/Home/Trash') + window resize.
// A third layer holds the welcome sticky at Z.sticky (50) — between icons and
// windows, matching v1's --z-sticky band.
//
// SEED: v2 vfs.init() only creates an empty /Home/Desktop, so this module ports
// v1 system-defaults.seedDesktop() (version-gated) to write the four default
// entries (Home / codebutler.com / GitHub — Amp/Buzz/Butler omitted until those
// apps are built and registered). PC / Network / Trash need no seed (DOM-only
// built-ins). See DESKTOP_ITEMS below to re-add the three app aliases.
//
// DOUBLE-CLICK semantics (faithful to v1 file-opener intent, within the v2
// documented surface):
//   - PC / Network / Home / Trash → launch the v2 Filer app. Filer's App() always
//     opens at "/", and there is NO host→app launch-intent channel in the
//     documented module-map surface (loadApp(id) returns only { App }, App() takes
//     no args) — so opening Filer at a SPECIFIC subpath (/Network, /Home,
//     /Home/Trash) is DEFERRED, noted, not faked. PC's "/" is exact parity today.
//   - codebutler.com / GitHub (VFS shortcuts) → window.open the URL in the real
//     browser. Fully functional now.
//   - Amp / Buzz / Butler: HIDDEN — not seeded on the desktop until those apps are
//     built and registered (see DESKTOP_ITEMS seed block to re-add them).
//   - Empty Trash → vfs.emptyTrash(). Functional now.
import { Box, Text } from "/js/lib/pc-ui/primitives.ts";
import { Icon } from "/js/lib/pc-ui/widgets/icon.tsx";
import type { StyleObject } from "/js/lib/pc-ui/types.ts";
import { realize } from "/js/lib/pc-ui-dom/renderer.ts";
import { withActiveCss } from "/js/lib/pc-ui-dom/active-emotion.ts";
import { globalCss } from "/js/lib/pc-ui-dom/global-emotion.ts";
import { openMenuAt } from "/js/lib/pc-ui-dom/menu-host.ts";
import { alertDialog } from "/js/lib/pc-os/dialog.ts";
import { Z } from "/js/system/window-manager/focus-stack.ts";
import { listWindows, minimizeWindow, restoreWindow } from "/js/system/window-manager/index.ts";
import * as vfs from "/js/vfs/index.js";

// ── Section-layout geometry (pure port of js/desktop/section-layout.js) ───────
// Coordinate model: { x, y } where x = offset from the working area's RIGHT edge
// (icons anchor top-right; larger x → further LEFT) and y = offset from its TOP
// edge (larger y → further DOWN). The desktop has two fixed sections: a `main`
// section (top-right, owns everything except the trash band) and a `trash` band
// (one cell tall along the bottom).
const MARGIN = 40; // gap from the working-area top/right edges
const COL_W = 96; // horizontal pitch between columns
const ROW_H = 80; // vertical pitch between icons in a column
const ICON_W = 88; // icon box width (matches cb-desktop-icon.css)

interface Area {
  width: number;
  height: number;
}
interface Pos {
  x: number;
  y: number;
}

// Top-offset where the trash band begins: one cell above the bottom edge, never
// above the top margin (degenerate tiny viewports).
function trashBandTop(area: Area): number {
  return Math.max(MARGIN, area.height - MARGIN - ROW_H);
}
function trashPosition(area: Area): Pos {
  return { x: MARGIN, y: trashBandTop(area) };
}
// Rows a single main-section column can hold before it must wrap.
function mainRows(area: Area): number {
  return Math.max(1, Math.floor((trashBandTop(area) - MARGIN) / ROW_H));
}
function cellPosition(col: number, row: number): Pos {
  return { x: MARGIN + col * COL_W, y: MARGIN + row * ROW_H };
}
// Auto-flow positions for an ordered list of main-section icons: column-major,
// wrapping into a new column when the column reaches the trash band. The v2 slice
// seeds only unplaced icons (no saved x/y), so this is the simple column flow —
// the full saved-position resolver (section-layout.resolvePositions) ports later
// alongside icon drag-to-reposition.
function autoFlow(count: number, area: Area): Pos[] {
  const rows = mainRows(area);
  const out: Pos[] = [];
  for (let i = 0; i < count; i++) {
    const col = Math.floor(i / rows);
    const row = i % rows;
    out.push(cellPosition(col, row));
  }
  return out;
}

// ── Built-in glyphs + targets ─────────────────────────────────────────────────
// PC / Network / Trash are DOM-only built-ins (never in the VFS). Home and the
// link shortcuts come from the seeded /Home/Desktop records (see SEED below).
const FILER_OPEN_NOTE =
  "opening Filer at a specific subpath needs a host→app launch-intent channel " +
  "(not in the documented module-map surface); Filer opens at / for now";

// ── Styles (faithful to css/cb-desktop.css + css/cb-desktop-icon.css) ─────────
// The background grid canvas — full viewport, behind everything, click-through.
const GRID_CANVAS_STYLE = (z: number): string =>
  `position:fixed;inset:0;width:100%;height:100%;z-index:${z};pointer-events:none;`;

// The desktop-icon layer (cb-desktop): fixed full-viewport, receives pointer
// events so empty-area clicks deselect. Windows / taskbar stack above via z-index.
const DESKTOP_LAYER_STYLE: StyleObject = {
  position: "fixed",
  inset: "0",
  zIndex: String(Z.desktop),
  pointerEvents: "auto",
};

// One desktop icon (cb-desktop-icon): an 88px column, glyph over a centered
// label, absolutely positioned by the section layout (right/top anchored).
const ICON_STYLE: StyleObject = {
  position: "absolute",
  width: `${ICON_W}px`,
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  gap: "2px",
  padding: "4px",
  pointerEvents: "auto",
  color: "rgb(var(--c-fg) / 0.85)",
  fontFamily: '"VT323", monospace',
  fontSize: "13px",
  letterSpacing: "0.03em",
  cursor: "var(--cursor-pointer)",
  userSelect: "none",
  // selection ring (.is-selected) — accent dashed outline + faint fill.
  "&[data-selected]": {
    background: "rgb(var(--c-accent) / 0.18)",
    outline: "1px dashed rgb(var(--c-accent) / 0.55)",
  },
};
// .cb-desktop-glyph — 32px box, 28px icon (set on the Icon size).
const GLYPH_WRAP_STYLE: StyleObject = {
  width: "32px",
  height: "32px",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
};
// .cb-desktop-name — centered, wraps, max 88px.
const NAME_STYLE: StyleObject = {
  maxWidth: `${ICON_W}px`,
  textAlign: "center",
  lineHeight: "1.1",
  wordBreak: "break-word",
};

// ── Welcome sticky (a static host-realm representation of the seeded note) ─────
// The "welcome to pc." note is a Stickies WINDOW in v1 (z-sticky band, seeded at
// /Home/Library/Stickies/Welcome + launched via a Startup shortcut). Neither the
// Stickies app nor the boot-time startup runner exists in v2, so this draws a
// STATIC, non-editable sticky panel that matches the screenshot — reading the
// seeded note body from the VFS when present. It is NOT the full Stickies app;
// the editable window tracks with a future Stickies port (DEFERRED, noted).
const STICKY_PAPER = "#fff8c4"; // v1 stickies default --sticky-paper
const STICKY_INK = "#4a3b00"; // v1 stickies default --sticky-ink
const STICKY_LINE = "rgb(0 0 0 / 0.1)"; // v1 --sticky-line-color (light)
const STICKY_ACCENT = "rgb(200 168 0 / 0.5)"; // v1 stickies accent, titlebar strength
// Seeded geometry from system-defaults.seedStickies(): x:80, y:80, w:260, h:220.
const STICKY_X = 80;
const STICKY_Y = 80;
const STICKY_W = 260;
const STICKY_H = 220;
const WELCOME_BODY = `welcome to pc.

poke around. start menu's
down there ↓

vibe-coded with claude code
by @codebutler`;

// ── Grid canvas (port of js/canvas-grid.js blueprint draw, CELL = 10) ─────────
const CELL = 10;
const GRID_THEME = {
  light: { bg: "#e4ecf5", minor: [60, 110, 180], minorA: 0.12, major: [50, 95, 160], majorA: 0.18 },
  dark: { bg: "#070e1a", minor: [70, 145, 230], minorA: 0.09, major: [80, 160, 245], majorA: 0.14 },
};
function rgba(c: number[], a: number): string {
  return `rgba(${c[0]},${c[1]},${c[2]},${a})`;
}

function mountGridCanvas(): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.setAttribute("data-desktop-grid", "");
  canvas.style.cssText = GRID_CANVAS_STYLE(Z.background);
  document.body.appendChild(canvas);
  const ctx = canvas.getContext("2d");
  const mq = window.matchMedia("(prefers-color-scheme: dark)");

  const draw = (): void => {
    if (!ctx) return;
    const dpr = window.devicePixelRatio || 1;
    const W = window.innerWidth;
    const H = window.innerHeight;
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    canvas.style.width = W + "px";
    canvas.style.height = H + "px";
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const c = mq.matches ? GRID_THEME.dark : GRID_THEME.light;
    const cols = Math.ceil(W / CELL) + 1;
    const rows = Math.ceil(H / CELL) + 1;
    // Flat blueprint background.
    ctx.fillStyle = c.bg;
    ctx.fillRect(0, 0, W, H);
    // Minor grid lines (every cell).
    ctx.strokeStyle = rgba(c.minor, c.minorA);
    ctx.lineWidth = 0.5;
    ctx.beginPath();
    for (let x = 0; x <= cols; x++) {
      ctx.moveTo(x * CELL + 0.5, 0);
      ctx.lineTo(x * CELL + 0.5, H);
    }
    for (let y = 0; y <= rows; y++) {
      ctx.moveTo(0, y * CELL + 0.5);
      ctx.lineTo(W, y * CELL + 0.5);
    }
    ctx.stroke();
    // Major grid lines (every 10th cell) — the blueprint accent.
    ctx.strokeStyle = rgba(c.major, c.majorA);
    ctx.lineWidth = 0.5;
    ctx.beginPath();
    for (let x = 0; x <= cols; x += 10) {
      ctx.moveTo(x * CELL + 0.5, 0);
      ctx.lineTo(x * CELL + 0.5, H);
    }
    for (let y = 0; y <= rows; y += 10) {
      ctx.moveTo(0, y * CELL + 0.5);
      ctx.lineTo(W, y * CELL + 0.5);
    }
    ctx.stroke();
  };

  draw();
  window.addEventListener("resize", draw);
  mq.addEventListener("change", draw);
  return canvas;
}

// ── Icon specs ────────────────────────────────────────────────────────────────
// Normalized shape the renderer consumes — built-ins and VFS entries both map to
// it so display + behavior are identical regardless of source.
interface IconSpec {
  id: string; // stable selector value (path for VFS, 'pc'/'network'/'trash')
  name: string; // user-visible label
  glyph: string; // px-/alias glyph name (resolved by Icon)
  pos: Pos; // resolved render position (right/top anchored)
  open: () => void; // double-click action
  contextMenu: (x: number, y: number) => void; // right-click action
}

// Open the v2 Filer. NOTE: opens at "/" regardless of `intendedPath` — see
// FILER_OPEN_NOTE. `launch` is boot's launchApp.
function openFiler(launch: (id: string) => void, intendedPath: string): void {
  if (intendedPath !== "/") {
    console.info(`[desktop] open Filer at "${intendedPath}" → ${FILER_OPEN_NOTE}`);
  }
  launch("filer");
}

function pcSpec(launch: (id: string) => void): IconSpec {
  const open = (): void => openFiler(launch, "/");
  return {
    id: "pc",
    name: "PC",
    glyph: "px-computer",
    pos: { x: 0, y: 0 },
    open,
    contextMenu: (x, y) =>
      openMenuAt({
        x,
        y,
        items: [
          { label: "Open", icon: "px-computer", onSelect: open },
          { separator: true },
          { label: "About PC", onSelect: () => void alertDialog("PC\n\n© 2026 Eric Butler", { title: "About PC" }) },
        ],
      }),
  };
}

function networkSpec(launch: (id: string) => void): IconSpec {
  const open = (): void => openFiler(launch, "/Network");
  return {
    id: "network",
    name: "Network",
    glyph: "px-server",
    pos: { x: 0, y: 0 },
    open,
    contextMenu: (x, y) => openMenuAt({ x, y, items: [{ label: "Open", icon: "px-server", onSelect: open }] }),
  };
}

async function trashSpec(launch: (id: string) => void): Promise<IconSpec> {
  // Content-aware glyph: px-trash when empty, px-trash-filled when something's in.
  const items: unknown[] = await vfs.list("/Home/Trash").catch((err: unknown) => {
    // A real VFS failure must stay visible — otherwise a broken mount looks
    // like an empty Trash (and silently disables Empty Trash).
    console.error("[desktop] vfs.list failed for /Home/Trash:", err);
    return [];
  });
  const isEmpty = items.length === 0;
  const open = (): void => openFiler(launch, "/Home/Trash");
  return {
    id: "trash",
    name: "Trash",
    glyph: isEmpty ? "trash" : "trash-filled",
    pos: { x: 0, y: 0 },
    open,
    contextMenu: (x, y) =>
      openMenuAt({
        x,
        y,
        items: [
          { label: "Open", icon: "trash", onSelect: open },
          { separator: true },
          { label: "Empty Trash", icon: "trash-filled", disabled: isEmpty, onSelect: () => void vfs.emptyTrash() },
        ],
      }),
  };
}

// A seeded /Home/Desktop entry (alias or shortcut) → an IconSpec. Aliases launch
// their target (or window.open for link shortcuts); the gated-app aliases (Amp /
// Buzz / Butler) render their glyph but log a deferral on open.
function vfsEntrySpec(entry: VfsEntry, launch: (id: string) => void): IconSpec {
  const name = entry.label || entry.name || "";
  const glyph = entry.icon || "px-file";
  let open: () => void;
  if (entry.type === "shortcut" && typeof entry.target === "string" && /^https?:/.test(entry.target)) {
    // Link shortcut (codebutler.com / GitHub) → real browser.
    const url = entry.target;
    open = () => window.open(url, "_blank", "noopener");
  } else if (entry.type === "alias" && entry.target === "/Home") {
    // Home → Filer (at / for now, see FILER_OPEN_NOTE).
    open = () => openFiler(launch, "/Home");
  } else {
    // Unresolvable alias — the target app isn't registered in v2 yet. Log the
    // deferral on double-click rather than launching nothing silently. This branch
    // is the fallback for any future partially-built alias that ends up in the VFS.
    const target = entry.target ?? "(unknown)";
    open = () =>
      console.info(`[desktop] "${name}" → ${target} not launchable yet (app not built/registered)`);
  }
  return {
    id: entry.path,
    name,
    glyph,
    pos: { x: 0, y: 0 },
    open,
    contextMenu: (x, y) => openMenuAt({ x, y, items: [{ label: "Open", icon: glyph, onSelect: open }] }),
  };
}

interface VfsEntry {
  path: string;
  name?: string;
  label?: string;
  type?: string;
  target?: string;
  icon?: string;
  ordinal?: number;
}

// ── Renderer ──────────────────────────────────────────────────────────────────
function renderIcon(spec: IconSpec): HTMLElement {
  // Realize under the GLOBAL emotion scope (the desktop is body-level chrome,
  // outside any per-window shadow) so the icon's style:{} resolves — same seam
  // the desktop shell uses for its body-level chrome.
  // oxlint-disable-next-line typescript/consistent-type-assertions
  const el = withActiveCss(globalCss, () =>
    realize(
      Box({
      role: "button",
      tabIndex: 0,
      style: ICON_STYLE,
      onClick: (e) => {
        // Single-click selects (clears others); the layer's empty-area click
        // deselects. Double-click opens.
        e.stopPropagation();
        selectIcon(el);
      },
      onDoubleClick: (e) => {
        e.stopPropagation();
        spec.open();
      },
      onContextMenu: (e) => {
        e.preventDefault();
        e.stopPropagation();
        selectIcon(el);
        spec.contextMenu(e.clientX, e.clientY);
      },
      children: [
        Box({ style: GLYPH_WRAP_STYLE, children: [Icon({ name: spec.glyph, size: 28 })] }),
        Text({ style: NAME_STYLE, children: spec.name }),
      ],
      "data-desktop-icon": spec.id,
    }),
    ),
  // realize() returns Node; Box() always produces an HTMLElement at the host boundary.
  ) as HTMLElement;
  // Right/top anchored, per the section layout.
  el.style.right = `${spec.pos.x}px`;
  el.style.top = `${spec.pos.y}px`;
  el.style.left = "auto";
  return el;
}

let layerEl: HTMLElement | null = null;

function selectIcon(el: HTMLElement): void {
  if (!layerEl) return;
  for (const other of layerEl.querySelectorAll<HTMLElement>("[data-desktop-icon][data-selected]")) {
    if (other !== el) other.removeAttribute("data-selected");
  }
  el.setAttribute("data-selected", "");
}
function clearSelection(): void {
  if (!layerEl) return;
  for (const el of layerEl.querySelectorAll<HTMLElement>("[data-desktop-icon][data-selected]")) {
    el.removeAttribute("data-selected");
  }
}

// Re-derive the icon layer from the VFS + built-ins. Concurrency-guarded so two
// near-simultaneous subscriptions (Desktop + Trash during a trash move) don't
// race to touch the DOM.
let renderGen = 0;
async function rerenderIcons(launch: (id: string) => void): Promise<void> {
  if (!layerEl) return;
  const myGen = ++renderGen;
  // Preserve selection across a re-render (a trash/seed change shouldn't drop it).
  const selectedIds = new Set(
    [...layerEl.querySelectorAll<HTMLElement>("[data-desktop-icon][data-selected]")].map(
      (el) => el.dataset.desktopIcon,
    ),
  );

  // vfs.list() is an untyped .js export; VfsEntry is the narrowest correct shape
  // for the fields this module actually reads from each record.
  const entries: VfsEntry[] = await vfs.list("/Home/Desktop").catch((err: unknown) => {
    // A real VFS failure must stay visible — otherwise a broken mount renders
    // as a blank desktop instead of surfacing the error.
    console.error("[desktop] vfs.list failed for /Home/Desktop:", err);
    return [];
  });
  if (myGen !== renderGen) return;
  // v1 auto-flow order: PC, Network, then VFS entries by ordinal then name.
  entries.sort((a, b) => {
    const ao = a.ordinal ?? Infinity;
    const bo = b.ordinal ?? Infinity;
    if (ao !== bo) return ao - bo;
    return (a.label || a.name || "").localeCompare(b.label || b.name || "");
  });

  const trash = await trashSpec(launch);
  if (myGen !== renderGen) return;

  // Main section: PC, Network, then the VFS entries (Home / codebutler.com /
  // GitHub). Trash is pinned to its own bottom band.
  const mainSpecs: IconSpec[] = [pcSpec(launch), networkSpec(launch), ...entries.map((e) => vfsEntrySpec(e, launch))];
  const area: Area = { width: window.innerWidth || 1024, height: window.innerHeight || 768 };
  const flow = autoFlow(mainSpecs.length, area);
  mainSpecs.forEach((s, i) => (s.pos = flow[i]));
  trash.pos = trashPosition(area);

  const specs = [...mainSpecs, trash];
  const nodes = specs.map((s) => {
    const el = renderIcon(s);
    if (selectedIds.has(s.id)) el.setAttribute("data-selected", "");
    return el;
  });
  layerEl.replaceChildren(...nodes);
}

// ── Welcome sticky ──────────────────────────────────────────────────────────
async function mountWelcomeSticky(): Promise<void> {
  // Read the seeded note body if present; fall back to the canonical copy.
  let body = WELCOME_BODY;
  try {
    // vfs.stat() is an untyped .js export; narrowest shape for the field read here.
    const rec: { body?: string } | null = await vfs.stat("/Home/Library/Stickies/Welcome");
    if (rec && typeof rec.body === "string" && rec.body.trim()) body = rec.body;
  } catch {
    /* not seeded yet — use the canonical copy */
  }
  // Ruled-paper sticky: pale-yellow fill, accent header strip, faint rule lines
  // behind the text (matches the v1 stickies body look in the desktop.png).
  const sticky = Box({
    style: {
      position: "fixed",
      left: `${STICKY_X}px`,
      top: `${STICKY_Y}px`,
      width: `${STICKY_W}px`,
      height: `${STICKY_H}px`,
      zIndex: String(Z.sticky),
      background: STICKY_PAPER,
      color: STICKY_INK,
      boxShadow: "2px 2px 0 rgb(0 0 0 / 0.15)",
      display: "flex",
      flexDirection: "column",
      overflow: "hidden",
      pointerEvents: "auto",
    },
    children: [
      // Header strip (the sticky titlebar accent, sans chrome buttons).
      Box({
        style: {
          flex: "0 0 auto",
          height: "10px",
          background: `repeating-linear-gradient(0deg, transparent 0px, transparent 1px, ${STICKY_ACCENT} 1px, ${STICKY_ACCENT} 2px)`,
          borderBottom: `1px solid ${STICKY_ACCENT}`,
        },
      }),
      // Body — ruled lines via a repeating gradient; text on top.
      Box({
        style: {
          flex: "1 1 auto",
          padding: "4px 8px",
          fontFamily: '"VT323", monospace',
          fontSize: "16px",
          lineHeight: "24px",
          whiteSpace: "pre-wrap",
          backgroundImage: `repeating-linear-gradient(0deg, transparent 0px, transparent 23px, ${STICKY_LINE} 23px, ${STICKY_LINE} 24px)`,
        },
        children: [Text({ children: body })],
      }),
    ],
    "data-welcome-sticky": "",
  });
  // realize() returns Node; Box() always produces an HTMLElement at the host boundary.
  // oxlint-disable-next-line typescript/consistent-type-assertions
  const node = withActiveCss(globalCss, () => realize(sticky)) as HTMLElement;
  document.body.appendChild(node);
}

// ── Show-desktop wiring ───────────────────────────────────────────────────────
// v1 cb-show-desktop toggles: first click minimizes every visible window;
// second click restores exactly those it minimized (so windows the user
// minimized independently aren't disturbed). Wired here onto the taskbar button
// the shell already renders ([data-show-desktop]).
let showDesktopMinimized: string[] | null = null;
function toggleShowDesktop(): void {
  if (showDesktopMinimized && showDesktopMinimized.length) {
    // Restore the set we minimized.
    for (const key of showDesktopMinimized) restoreWindow(key);
    showDesktopMinimized = null;
    return;
  }
  // Minimize every currently-visible (non-minimized) window; remember them.
  const visible = listWindows().filter((w) => !w.minimized && w.el.isConnected);
  showDesktopMinimized = visible.map((w) => w.instanceKey);
  for (const key of showDesktopMinimized) minimizeWindow(key);
}

function wireShowDesktop(): void {
  const btn = document.querySelector<HTMLElement>("[data-show-desktop]");
  if (!btn) {
    console.warn("[desktop] show-desktop button not found (taskbar not mounted yet?)");
    return;
  }
  btn.addEventListener("click", toggleShowDesktop);
  // Any independent window activation invalidates the "restore set" — once the
  // user touches a window, a second show-desktop click should re-minimize-all
  // rather than restore a stale set.
  document.addEventListener(
    "pointerdown",
    (e) => {
      if (e.target instanceof Element && e.target.closest("[data-show-desktop]")) return;
      // A click anywhere that isn't the show-desktop button clears the captured
      // restore set, so the toggle re-arms to "minimize all".
      if (showDesktopMinimized) showDesktopMinimized = null;
    },
    true,
  );
}

// ── Seed /Home/Desktop (port of system-defaults.seedDesktop, version-gated) ────
// Bump DESKTOP_SEED_VERSION whenever the canonical set changes so existing
// profiles get the revised desktop on next load.
const DESKTOP_SEED_VERSION = 24; // bumped: removed Amp/Buzz/Butler (unbuilt apps)
const DESKTOP_SEED_VERSION_KEY = "cb.desktop-seed-version";
// Home as an alias; codebutler.com / GitHub as link shortcuts.
//
// RE-ADD SEAM: when Amp, Buzz, or Butler land in the app registry, restore their
// entries here (ordinals 2–4) and bump DESKTOP_SEED_VERSION again:
//   { kind: "alias", name: "Amp",    target: "/Apps/Media/Amp.app",     icon: "px-audio-waveform", ordinal: 2 },
//   { kind: "alias", name: "Buzz",   target: "/Apps/Internet/Buzz.app",  icon: "px-pager",          ordinal: 3 },
//   { kind: "alias", name: "Butler", target: "/Apps/Tools/Butler.app",   icon: "px-robot",          ordinal: 4 },
const DESKTOP_ITEMS: { kind: "alias" | "shortcut"; name: string; target: string; icon: string; ordinal: number }[] = [
  { kind: "alias",    name: "Home",          target: "/Home",                          icon: "px-home",   ordinal: 1 },
  { kind: "shortcut", name: "codebutler.com", target: "https://codebutler.com",        icon: "px-globe",  ordinal: 5 },
  { kind: "shortcut", name: "GitHub",         target: "https://github.com/codebutler/pc", icon: "px-github", ordinal: 6 },
];

async function seedDesktop(): Promise<void> {
  let stored = 0;
  try {
    stored = parseInt(localStorage.getItem(DESKTOP_SEED_VERSION_KEY) || "0", 10);
  } catch {
    /* private mode — re-seed harmlessly each load */
  }
  // Version match → the user owns the desktop, even if they've emptied it.
  if (stored === DESKTOP_SEED_VERSION) return;
  // Wipe any prior-version seed, then write the current set.
  try {
    // vfs.list() is an untyped .js export; VfsEntry is the narrowest shape for fields read here.
    const existing: VfsEntry[] = await vfs.list("/Home/Desktop").catch((err: unknown) => {
      // A real VFS failure must stay visible — otherwise seeding silently
      // skips wiping prior-version icons (treats the dir as already empty).
      console.error("[desktop] vfs.list failed for /Home/Desktop (seed):", err);
      return [];
    });
    for (const e of existing) await vfs.remove(e.path).catch(() => {});
    for (const item of DESKTOP_ITEMS) {
      const path = "/Home/Desktop/" + item.name;
      const meta = { ordinal: item.ordinal, icon: item.icon };
      if (item.kind === "shortcut") {
        await vfs.write(path, { type: "shortcut", target: item.target, ...meta });
      } else {
        await vfs.mkAlias(path, item.target, meta);
      }
    }
  } catch (err) {
    console.warn("[desktop] seed failed:", err);
    return;
  }
  try {
    localStorage.setItem(DESKTOP_SEED_VERSION_KEY, String(DESKTOP_SEED_VERSION));
  } catch {
    /* private mode */
  }
}

// ── Mount ───────────────────────────────────────────────────────────────────
// Build the desktop surface: seed /Home/Desktop, draw the grid wallpaper, mount
// the icon layer + welcome sticky, and wire the taskbar's show-desktop button.
// `launch` is boot's launchApp. Call AFTER initVFS() and AROUND mountDesktopShell
// (the show-desktop wiring needs the taskbar button to exist).
export async function mountDesktop(launch: (id: string) => void): Promise<void> {
  // 1. Seed the default /Home/Desktop entries (no-op after first boot).
  await seedDesktop();

  // 2. Background blueprint grid wallpaper (z = 0, click-through).
  mountGridCanvas();

  // 3. Desktop-icon layer (z = 10). Empty-area click deselects.
  // realize() returns Node; Box() always produces an HTMLElement at the host boundary.
  // oxlint-disable-next-line typescript/consistent-type-assertions
  const layer = withActiveCss(globalCss, () =>
    realize(Box({ style: DESKTOP_LAYER_STYLE, "data-desktop": "" })),
  ) as HTMLElement;
  layer.addEventListener("pointerdown", (e) => {
    if (e.target instanceof Element && e.target.closest("[data-desktop-icon]")) return;
    clearSelection();
  });
  document.body.appendChild(layer);
  layerEl = layer;

  await rerenderIcons(launch);

  // Re-render on VFS changes under /Home/Desktop (seed, drag-in) + /Home/Trash
  // (the trash glyph + Empty-Trash enabled-state flip), and on viewport resize.
  vfs.subscribe("/Home/Desktop", () => void rerenderIcons(launch));
  vfs.subscribe("/Home/Trash", () => void rerenderIcons(launch));
  let resizeTimer: ReturnType<typeof setTimeout> | null = null;
  window.addEventListener("resize", () => {
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      resizeTimer = null;
      void rerenderIcons(launch);
    }, 100);
  });

  // 4. Welcome sticky (z = 50, between icons and windows).
  await mountWelcomeSticky();

  // 5. Wire the taskbar's show-desktop button (minimize-all / restore toggle).
  wireShowDesktop();
}
