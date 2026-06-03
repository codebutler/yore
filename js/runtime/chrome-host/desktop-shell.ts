// The v2 desktop shell — Start menu launcher and category/flyout machinery.
//
// Host-realm (js/system/**, the DOM-allowed realm): the shell is NOT an app.
// The taskbar bar is loaded as a privileged chrome compartment by boot.ts —
// this module owns only the Start menu (openStartMenu). The Start menu is
// tightly coupled to the category/flyout/keyboard-nav machinery so it lives
// here for now; the bar no longer does.
//
// START MENU mirrors v1 js/taskbar/start-menu.js + css/cb-start-menu.css:
//   Win2k-style vertical host-name sidebar, category folder rows (Desk /
//   Games / Internet / Media / Studio / Tools — driven off the registry's
//   `category` field, never a hard-coded app list), a "PC" entry, and a
//   system-action block (Settings, Run…, Lock, Log Off…). Floats via
//   mountInBody + popup-registry (Esc / click-outside dismiss).
//
// Run… / Lock / Log Off… have no v2 host implementation yet — rows are
// present for parity but inert (v1 behavior arrives when the host facades
// for settings/run/lock/session exist).
import { Box, Text } from "/js/ui/primitives.ts";
import { Icon } from "/js/ui/widgets/icon.tsx";
import type { BoxController, ElementSpec, StyleObject } from "/js/ui/types.ts";
import { mountInBody } from "/js/runtime/renderer/renderer.ts";
import { registerPopup, closePopup } from "/js/runtime/boot/popup-registry.ts";
import { APPS, type AppEntry } from "/js/runtime/boot/app-registry.ts";
import { wireMenuKeyboardNav, snapshotNavStates, type NavItem } from "/js/runtime/renderer/menu-keyboard-nav.ts";
// SCANLINE and TASKBAR_H were in the deleted host-realm taskbar files.
// Define them inline here (the start menu still uses SCANLINE).
/** Repeating 2px scanline gradient. Alpha is the gradient opacity (0–1). */
function SCANLINE(alpha: number): string {
  return `repeating-linear-gradient(0deg, transparent 0px, transparent 1px, rgb(var(--c-accent) / ${alpha}) 1px, rgb(var(--c-accent) / ${alpha}) 2px)`;
}
export const TASKBAR_H = 28;

// ── Start menu categories ─────────────────────────────────────────────────────

// v1's /Apps category folders, in listing order. Driven off the registry's
// `category` field — never a hard-coded per-app list.
const CATEGORIES: { id: string; label: string; icon: string }[] = [
  { id: "desk", label: "Desk", icon: "px-file-text" },
  { id: "game", label: "Games", icon: "px-gamepad" },
  { id: "internet", label: "Internet", icon: "px-cloud" },
  { id: "media", label: "Media", icon: "px-media" },
  { id: "studio", label: "Studio", icon: "px-image" },
  { id: "tool", label: "Tools", icon: "px-toolcase" },
];

// ── Start menu styles (v1 css/cb-start-menu.css port) ────────────────────────

const STARTMENU_STYLE: StyleObject = {
  display: "flex",
  flexDirection: "row",
  minWidth: "224px",
  maxWidth: "304px",
  maxHeight: "70vh",
  background: "var(--bg-window)",
  border: "1px solid rgb(var(--c-accent) / 0.6)",
  boxShadow: "2px 2px 0 rgb(var(--c-accent) / 0.2)",
  fontFamily: '"VT323", monospace',
  fontSize: "15px",
  letterSpacing: "0.03em",
  color: "rgb(var(--c-fg) / 0.9)",
  transform: "translateY(100%)",
  transition: "transform 180ms ease-out",
  '&[data-state="open"]': { transform: "translateY(0)" },
  '&[data-state="closing"]': { transform: "translateY(100%)" },
};

const SIDEBAR_STYLE: StyleObject = {
  flex: "0 0 24px",
  alignSelf: "stretch",
  background: "var(--bg-window)",
  borderRight: "1px solid rgb(var(--c-accent) / 0.35)",
  position: "relative",
  overflow: "hidden",
};

const SIDEBAR_TEXT_STYLE: StyleObject = {
  position: "absolute",
  left: "50%",
  bottom: "12px",
  transformOrigin: "left bottom",
  transform: "translateX(0.6em) rotate(-90deg)",
  whiteSpace: "nowrap",
  fontFamily: '"VT323", monospace',
  fontSize: "18px",
  letterSpacing: "0.18em",
  color: "rgb(var(--c-accent) / 0.9)",
};

const LIST_STYLE: StyleObject = {
  flex: "1 1 auto",
  minWidth: "0",
  display: "flex",
  flexDirection: "column",
  overflowY: "auto",
  backgroundImage: SCANLINE(0.03),
};

const SUBMENU_STYLE: StyleObject = {
  display: "flex",
  flexDirection: "column",
  minWidth: "180px",
  maxWidth: "240px",
  maxHeight: "70vh",
  overflowY: "auto",
  background: "var(--bg-window)",
  border: "1px solid rgb(var(--c-accent) / 0.6)",
  boxShadow: "2px 2px 0 rgb(var(--c-accent) / 0.2)",
  fontFamily: '"VT323", monospace',
  fontSize: "15px",
  letterSpacing: "0.03em",
  color: "rgb(var(--c-fg) / 0.9)",
  backgroundImage: SCANLINE(0.03),
  transformOrigin: "left top",
  transform: "translateX(-8px)",
  opacity: 0,
  transition: "transform 120ms ease-out, opacity 120ms ease-out",
  '&[data-state="open"]': { transform: "translateX(0)", opacity: 1 },
  '&[data-state="closing"]': { transform: "translateX(-6px)", opacity: 0 },
};

const ITEM_STYLE: StyleObject = {
  display: "flex",
  alignItems: "center",
  gap: "10px",
  padding: "4px 12px",
  cursor: "var(--cursor-pointer)",
  lineHeight: "16px",
  color: "rgb(var(--c-fg) / 0.85)",
  "&:hover": { background: "rgb(var(--c-accent) / 0.1)" },
};

const ITEM_LABEL_STYLE: StyleObject = {
  flex: "1 1 auto",
  whiteSpace: "nowrap",
  overflow: "hidden",
  textOverflow: "ellipsis",
  color: "rgb(var(--c-fg) / 0.85)",
};

const ITEM_ARROW_STYLE: StyleObject = {
  flex: "0 0 auto",
  color: "rgb(var(--c-fg) / 0.55)",
  fontSize: "11px",
};

const SEPARATOR_STYLE: StyleObject = {
  height: "1px",
  background: "rgb(var(--c-accent) / 0.35)",
};

const EMPTY_STYLE: StyleObject = {
  ...ITEM_STYLE,
  cursor: "var(--cursor-default)",
  opacity: 0.5,
  fontStyle: "italic",
};

const DISABLED_FOLDER_STYLE: StyleObject = {
  ...ITEM_STYLE,
  cursor: "var(--cursor-default)",
  opacity: 0.4,
  "&:hover": {},
};

// ── Start menu helpers ────────────────────────────────────────────────────────

function appsInCategory(catId: string): AppEntry[] {
  return APPS.filter((a) => a.category === catId).sort((x, y) =>
    (x.label ?? x.title).localeCompare(y.label ?? y.title),
  );
}

function leafRow(icon: string | undefined, label: string, onClick: () => void): ElementSpec {
  const kids: ElementSpec[] = [];
  if (icon) kids.push(Icon({ name: icon, size: 16, style: { flex: "0 0 auto" } }));
  kids.push(Text({ style: ITEM_LABEL_STYLE, children: label }));
  return Box({ role: "menuitem", style: ITEM_STYLE, onClick, children: kids, "data-start-nav-item": label });
}

function disabledFolderRow(icon: string, label: string): ElementSpec {
  return Box({
    role: "menuitem",
    "aria-disabled": "true",
    style: DISABLED_FOLDER_STYLE,
    children: [
      Icon({ name: icon, size: 16, style: { flex: "0 0 auto" } }),
      Text({ style: { ...ITEM_LABEL_STYLE, flex: "1 1 auto" }, children: label }),
    ],
    "data-start-folder-disabled": label,
  });
}

function folderRow(
  icon: string,
  label: string,
  openSub: (token: object, getRect: () => DOMRect) => void,
): ElementSpec {
  const rowToken = {};
  let ctrl: BoxController | null = null;
  const trigger = (): void => {
    if (ctrl) openSub(rowToken, () => ctrl?.getBoundingClientRect() ?? new DOMRect());
  };
  return Box({
    role: "menuitem",
    style: ITEM_STYLE,
    controllerRef: (c) => { ctrl = c; },
    onPointerEnter: trigger,
    onClick: trigger,
    children: [
      Icon({ name: icon, size: 16, style: { flex: "0 0 auto" } }),
      Text({ style: ITEM_LABEL_STYLE, children: label }),
      Text({ style: ITEM_ARROW_STYLE, children: "▸" }),
    ],
    "data-start-folder": label,
    "data-start-nav-item": label,
  });
}

const startMenuHighlight = (el: HTMLElement, highlighted: boolean): void => {
  if (highlighted) {
    el.style.background = "rgb(var(--c-accent) / 0.32)";
    el.style.outline = "1px solid rgb(var(--c-accent) / 0.7)";
    el.style.outlineOffset = "-1px";
  } else {
    el.style.background = "";
    el.style.outline = "";
    el.style.outlineOffset = "";
  }
};

let startSeq = 0;

interface StartNavDef {
  label: string;
  activate: () => void;
  expand?: () => void;
}

// ── openStartMenu ─────────────────────────────────────────────────────────────

/**
 * Open the structured Start launcher above the start button.
 * Reached through the pc-os/apps toggleStartMenu seam (the compartment Start
 * button + the Ctrl+Esc / Meta-tap shortcuts in boot.ts all route here); the
 * Start button is passed as `startButtonEl` for popup-registry containment so
 * clicking the button does not dismiss the open menu.
 */
export function openStartMenu(
  launch: (id: string) => void,
  hostName: string,
  startButtonEl: HTMLElement | null,
): { close: () => void } {
  const id = `startmenu-${++startSeq}`;
  let openSubHandle: { el: HTMLElement; contentEl: HTMLElement; dispose: () => void } | null = null;
  let openSubFor: object | null = null;
  let unregisterSubKb: (() => void) | null = null;
  let unregisterSubPopup: (() => void) | null = null;
  const subId = `${id}-sub`;

  const close = (): void => closePopup(id);
  const launchAndClose = (appId: string): void => {
    close();
    launch(appId);
  };

  const closeSub = (): void => {
    if (unregisterSubKb) { unregisterSubKb(); unregisterSubKb = null; }
    if (unregisterSubPopup) { unregisterSubPopup(); unregisterSubPopup = null; }
    if (openSubHandle) {
      const handle = openSubHandle;
      openSubHandle = null;
      openSubFor = null;
      handle.contentEl.setAttribute("data-state", "closing");
      setTimeout(() => { handle.dispose(); }, 130);
    }
  };

  const openSub = (catId: string, token: object, getRect: () => DOMRect): void => {
    if (openSubFor === token) return;
    closeSub();
    openSubFor = token;
    const apps = appsInCategory(catId);
    const subNavDefs: StartNavDef[] = [];
    const rows: ElementSpec[] =
      apps.length === 0
        ? [Box({ style: EMPTY_STYLE, children: [Text({ children: "(empty)" })] })]
        : apps.map((a) => {
            const appLabel = a.label ?? a.title;
            subNavDefs.push({ label: appLabel, activate: () => launchAndClose(a.id) });
            return leafRow(a.icon, appLabel, () => launchAndClose(a.id));
          });
    const sub = Box({ role: "menu", style: SUBMENU_STYLE, children: rows, "data-start-submenu": catId });
    openSubHandle = mountInBody(sub);
    // Start submenus are part of the Start-menu surface — keep them below the bar.
    openSubHandle.el.style.zIndex = "var(--z-modal)";
    const rRect = getRect();
    const sRect = openSubHandle.el.getBoundingClientRect();
    const vw = window.innerWidth || 1024;
    const vh = window.innerHeight || 768;
    let left = rRect.right;
    if (left + sRect.width > vw - 8) left = Math.max(8, rRect.left - sRect.width);
    let top = rRect.top;
    if (top + sRect.height > vh - 8) top = Math.max(8, vh - 8 - sRect.height);
    openSubHandle.el.style.left = `${left}px`;
    openSubHandle.el.style.top = `${top}px`;
    const capturedSub = openSubHandle;
    requestAnimationFrame(() => { capturedSub.contentEl.setAttribute("data-state", "open"); });

    if (subNavDefs.length > 0 && openSubHandle) {
      const subEl = openSubHandle.el;
      const subNavEls = Array.from(subEl.querySelectorAll<HTMLElement>("[data-start-nav-item]"));
      const subNavItems: NavItem[] = subNavDefs.slice(0, subNavEls.length).map((def, i) => ({
        el: subNavEls[i],
        label: def.label,
        activate: () => { def.activate(); },
      }));
      snapshotNavStates(subNavItems);
      unregisterSubKb = wireMenuKeyboardNav(subNavItems, {
        onClose: closeSub,
        onLeft: closeSub,
        handlerName: `start-sub-kb:${id}`,
        onHighlightChange: startMenuHighlight,
      });
    }
    const capturedSubHandle = openSubHandle;
    unregisterSubPopup = registerPopup({
      id: subId,
      kind: "menu",
      ownerWindow: null,
      parent: id,
      closeOnFocusLoss: false,
      closeOnClickOutside: false,
      closeOnEsc: true,
      close: closeSub,
      el: () => capturedSubHandle?.el ?? null,
    });
  };

  // Build the menu spec.
  const sidebar = Box({
    style: SIDEBAR_STYLE,
    children: [Text({ style: SIDEBAR_TEXT_STYLE, children: hostName })],
  });

  const rows: ElementSpec[] = [];
  const navDefs: StartNavDef[] = [];

  for (const cat of CATEGORIES) {
    const hasApps = appsInCategory(cat.id).length > 0;
    if (hasApps) {
      rows.push(folderRow(cat.icon, cat.label, (token, getRect) => openSub(cat.id, token, getRect)));
      navDefs.push({ label: cat.label, activate: () => {} });
    } else {
      rows.push(disabledFolderRow(cat.icon, cat.label));
    }
  }

  const pc = APPS.find((a) => a.id === "filer");
  rows.push(Box({ style: SEPARATOR_STYLE }));
  navDefs.push({ label: pc?.label ?? "PC", activate: () => launchAndClose("filer") });
  rows.push(leafRow(pc?.icon ?? "px-computer", pc?.label ?? "PC", () => launchAndClose("filer")));
  rows.push(Box({ style: SEPARATOR_STYLE }));
  navDefs.push({ label: "Settings", activate: close });
  rows.push(leafRow("px-settings-cog", "Settings", close));
  navDefs.push({ label: "Run…", activate: close });
  rows.push(leafRow("px-terminal", "Run…", close));
  rows.push(Box({ style: SEPARATOR_STYLE }));
  navDefs.push({ label: "Lock", activate: close });
  rows.push(leafRow("px-lock", "Lock", close));
  navDefs.push({ label: "Log Off…", activate: close });
  rows.push(leafRow("px-logout", "Log Off…", close));

  const list = Box({ style: LIST_STYLE, children: rows, "data-start-list": "" });
  const menu = Box({ role: "menu", style: STARTMENU_STYLE, children: [sidebar, list], "data-start-menu": "" });

  const handle = mountInBody(menu);
  // The Start menu must emerge from BEHIND the taskbar (v1 cb-start-menu.css:
  // z-index:var(--z-modal)). Override the float layer z after mountInBody so
  // the bar occludes the in-flight slide animation.
  handle.el.style.zIndex = "var(--z-modal)";
  handle.el.addEventListener("pointerover", (e) => {
    if (e.target instanceof HTMLElement && !e.target.closest("[data-start-folder]")) closeSub();
  });

  const buildRootNav = (): NavItem[] => {
    const listEl = handle.el.querySelector("[data-start-list]");
    if (!listEl) return [];
    const navEls = Array.from(listEl.querySelectorAll<HTMLElement>(":scope > [data-start-nav-item]"));
    const navItems: NavItem[] = [];
    let defIdx = 0;
    for (const el of navEls) {
      const def = navDefs[defIdx++];
      if (!def) break;
      const isFolderEl = el.dataset["startFolder"] !== undefined;
      const catLabel = el.dataset["startFolder"];
      const catDef = isFolderEl ? CATEGORIES.find((c) => c.label === catLabel) : undefined;
      const item: NavItem = {
        el,
        label: def.label,
        activate: () => {
          if (isFolderEl && catDef) {
            openSub(catDef.id, {}, () => el.getBoundingClientRect());
            return false;
          }
          def.activate();
          return undefined;
        },
        expand: isFolderEl && catDef
          ? (): void => { openSub(catDef.id, {}, () => el.getBoundingClientRect()); }
          : undefined,
      };
      navItems.push(item);
    }
    return navItems;
  };

  const rootNavItems = buildRootNav();
  snapshotNavStates(rootNavItems);
  const unregisterRootKb = wireMenuKeyboardNav(rootNavItems, {
    onClose: close,
    onLeft: null,
    handlerName: `start-kb:${id}`,
    onHighlightChange: startMenuHighlight,
  });

  // Position the menu anchored above the taskbar. The float is position:fixed and
  // the emotion CSS class (maxHeight:70vh) is applied asynchronously — a
  // synchronous scrollHeight read returns the unconstrained height. Defer one
  // rAF so layout has settled, then measure + position + trigger the open
  // transition in the same frame so there is no flash at position (0,0).
  const vh = window.innerHeight || 768;
  handle.el.style.left = "0px";
  // Pre-position off-screen (below the bar) so the element is invisible until
  // we set the correct top on the next frame — avoids a one-frame flash at 0,0.
  handle.el.style.top = `${vh}px`;
  requestAnimationFrame(() => {
    // offsetHeight is the CSS-constrained rendered height (maxHeight: 70vh applied
    // by the emotion class); scrollHeight is the unclipped content which is larger.
    const menuH = handle.el.offsetHeight || 0;
    // Anchor the menu bottom to the start button's top edge (mirrors v1:
    // `menuEl.style.bottom = window.innerHeight - btnRect.top`). The taskbar
    // uses border-box sizing with a 1px border-top, so the button's rendered
    // top is 1px below the outer bar edge — using the element rect rather than
    // the constant eliminates that 1px offset.
    const barTop =
      startButtonEl != null
        ? startButtonEl.getBoundingClientRect().top
        : vh - TASKBAR_H;
    handle.el.style.top = `${Math.max(0, barTop - menuH)}px`;
    handle.contentEl.setAttribute("data-state", "open");
  });

  const CLOSE_MS = 190;
  const animatedStartClose = (): void => {
    handle.contentEl.setAttribute("data-state", "closing");
    setTimeout(() => {
      unregisterRootKb();
      closeSub();
      handle.dispose();
    }, CLOSE_MS);
  };

  registerPopup({
    id,
    kind: "menu",
    ownerWindow: null,
    parent: null,
    closeOnFocusLoss: true,
    closeOnClickOutside: true,
    closeOnEsc: true,
    close: () => { animatedStartClose(); },
    el: () => handle.el,
  });
  registerPopup({
    id: `${id}-btn`,
    kind: "menu",
    ownerWindow: null,
    parent: id,
    closeOnFocusLoss: false,
    closeOnClickOutside: false,
    closeOnEsc: false,
    close: () => {},
    el: () => startButtonEl,
  });

  return { close };
}

// ── Mount ─────────────────────────────────────────────────────────────────────

/**
 * Mount the desktop shell — Start menu toggle only.
 * The taskbar bar is now a privileged chrome compartment loaded by boot.ts.
 * This function retains the Start menu implementation and its launcher; it no
 * longer mounts the bar element (boot.ts does that via loadChrome).
 */
export function mountDesktopShell(_launch: (id: string) => void): void {
  // The bar is mounted by boot.ts via the chrome/taskbar compartment.
  // Start menu is opened on-demand via openStartMenu (called by boot's
  // toggleStartMenuImpl through the pc-os/apps.toggleStartMenu seam).
  // Nothing to do here — the shell is fully wired in boot.ts.
}
