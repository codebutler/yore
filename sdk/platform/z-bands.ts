// The desktop's stacking order — the ONE table of z-index bands.
//
// Everything that paints above something else takes its number from here:
// the window manager's per-window counters, the window-frame renderer's
// initial band, the toolkit's floating layers (menus, popovers, listboxes),
// the renderer's popover portal, and vendor popup hosts. The generated
// early theme script writes the boot curtain's band before TypeScript loads.
// mirrors it as `--z-*` custom properties; `z-bands.test.ts` fails when the
// two drift.
//
// Bands, bottom to top:
//   background < desktop < sticky < windowBase < alwaysOnTop < dockGuide
//   < modal < notification < taskbar < vignette < presentation < curtain < question
//   < dialog < inSight < tooltip < menu < asked < saver < crash < lock
//
// Ordinary windows count up from `windowBase` and wrap before `alwaysOnTop`;
// always-on-top windows count up from `alwaysOnTop` and wrap before
// `dockGuide`, so the dock guide compass paints over every window — a
// floating tool window included — while a drag is in progress, and still
// under modals, the taskbar, dialogs, and menus.
//
// Pure data: no DOM, safe under `bun test`, importable from every layer.

export const Z_LAYERS = Object.freeze({
  background: 0,
  desktop: 10,
  sticky: 50,
  windowBase: 100,
  alwaysOnTop: 700,
  /** DockLayout's drag guides (compass, drop tint, ghost). */
  dockGuide: 790,
  modal: 800,
  /** Notifications: over every window, and under what the taskbar opens (the
   *  Start menu, the volume), which the user has just asked for. */
  notification: 950,
  taskbar: 1000,
  vignette: 1800,
  /** A full-screen presentation (Slide's Present): over the windows, the
   *  taskbar and the vignette, under the boot curtain and dialogs. */
  presentation: 10000,
  /** The boot curtain (dom/boot-progress.js before any module, then
   *  shell/boot-curtain.ts). */
  curtain: 100000,
  /** A question about permission that waits for its turn, a window's sheet or
   *  one that floats: over every window. */
  question: 100400,
  // Above the boot curtain; below menus opened from a modal dialog.
  dialog: 100500,
  /** What says that somebody sees or uses this desktop, while something is over
   *  the taskbar: above all of that, under its own hint and menu. */
  inSight: 100700,
  /** Passive hover hints above ordinary UI, below open menus. */
  tooltip: 109900,
  // Above every dialog host and tooltip; shared by menus, standalone listboxes,
  // and the retained popover portal.
  menu: 110000,
  /** The one question about permission that can be answered now: over all that
   *  a program can show, popovers and menus included, so that nothing covers
   *  what it says (`PROGRAM_Z_MAX`). What it opened itself lies just over it,
   *  under the screensaver (sdk/gui/internal/opened-by.ts). */
  asked: 112000,
  // The screensaver paints above whatever is open: a full-screen takeover
  // always wins.
  saver: 118000,
  /** The crash screen (shell/bsod.ts): over everything, menus included. */
  crash: 120000,
  /** The lock screen: over all of it, a guest program's own menus and the
   *  crash screen included. Nothing shows until it is unlocked. */
  lock: 130000,
});

export type ZLayer = keyof typeof Z_LAYERS;

/** The highest a widget or a window may say it lies (`Widget.z`,
 *  `Window.setGeometry`). What the system itself puts higher says so with
 *  `systemLayer` (sdk/gui/internal/system-layer.ts). */
export const PROGRAM_Z_MAX: number = Z_LAYERS.asked - 1;
