// Start menu — reads /Apps from the VFS and renders an anchored
// modal above the start button. Folders (e.g. /Apps/Games) become
// nested submenus.
//
// Keyboard nav uses sdk/gui/menu.ts's wireMenuKeyboard (the same helper the
// desktop/app context menus use), giving us arrows / Enter / Esc /
// type-to-jump for free.

import { list as vfsList, stat as vfsStat, isSharedPath } from "../vfs/index.ts";
import { APPS } from "../app-registry.ts";
import { createGlyph, glyphForEntry } from "../icon-glyph.ts";
import type { GlyphSpec } from "../icon-glyph.ts";
import { openEntry, type OpenableEntry } from "../file-opener.ts";
import { workingArea } from "../window-manager/index.ts";
import { lockScreen } from "../screensaver-orchestrator.ts";
import { showLogOffDialog } from "../boot-session.ts";
import { TOPIC_META_TAP } from "../meta-tracker.ts";
import { isInputCaptured } from "../input-capture.ts";
import { on as busOn } from "../bus.ts";
import { isMobile } from "../mobile.ts";
import { getEdge } from "./edge.ts";
import { getIdentity } from "../net-fs/identity.ts";
import {
  isPinned as isQlPinned,
  pinToQuickLaunch,
  unpinFromQuickLaunch,
  findPinByTarget,
} from "./quick-launch.ts";
import { openRunDialog } from "../run-dialog.ts";
import { DROPLETS_DIR } from "../scripting/droplet-manifest.ts";
import type { SafeZone, KbRow } from "../../sdk/gui/menu.ts";
import { wrapEl } from "../../sdk/platform/dom.ts";

// The slice of a VFS entry the start menu reads (vfs list/stat return
// loosely-typed records — this is the structural shape we rely on).
interface VfsEntry {
  type?: string;
  name?: string;
  label?: string;
  path?: string;
  icon?: string;
  target?: string;
  appId?: string;
}

// One row of the menu (or of a submenu flyout).
interface StartMenuItem {
  separator?: boolean;
  label?: string;
  icon?: GlyphSpec | null;
  submenuPath?: string;
  submenuItems?: () => StartMenuItem[] | Promise<StartMenuItem[]>;
  openOnClick?: boolean;
  activate?: () => void;
  vfsEntry?: VfsEntry;
}

// The slice of an app-registry entry this module reads. APPS is a huge
// literal union — index it through this structural view instead.
interface AppInfo {
  label?: string;
  icon?: string;
  category?: string;
  kind?: string;
  subItems?: () => Promise<Array<{ label?: string; icon?: string; onClick?: () => void }>>;
}
const appsById = APPS as Record<string, AppInfo | undefined>;

// The start menu root element, carrying the borrowed-Quick-Launch stash
// expandos used on mobile (see openMenu/closeMenu).
type StartMenuEl = HTMLElement & {
  _qlOriginalParent?: Node | null;
  _qlOriginalNext?: Node | null;
  _qlEl?: Element;
};

// Dynamic import: this module is statically imported by main.js (via
// js/taskbar/index.js — part of the pre-swControlled boot graph), so a
// static import of the .ts engine would break the first uncontrolled page
// load — see main.js's `swControlled` comment. Loaded once and cached; the
// engine's `wireMenuKeyboard`/`openContextMenu` exports and its `SafeZone`
// class replace context-menu-keyboard.js + menu-triangle.js (kept as a
// SEPARATE instance from the engine's own module-scoped one — the start
// menu manages its own independent submenu stack, mirroring the old
// module-scoped menu-triangle.js singleton this file used exclusively).
type MenuModule = typeof import("../../sdk/gui/menu.ts");
let menuMod: MenuModule | null = null;
let safeZone: SafeZone | null = null;
let menuModPromise: Promise<MenuModule> | null = null;
function loadMenuMod() {
  return (menuModPromise ??= import("../../sdk/gui/menu.ts").then((m) => {
    menuMod = m;
    safeZone = new m.SafeZone();
    return m;
  }));
}

let menuEl: StartMenuEl | null = null;
let activeUnregister: (() => void) | null = null;
let _activeOnClose = null;

function closeMenu() {
  if (activeUnregister) {
    activeUnregister();
    activeUnregister = null;
  }
  if (menuEl) {
    const el = menuEl;
    // Restore the borrowed Quick Launch strip to the taskbar before the
    // menu DOM is removed (or all the pin icons would vanish along with
    // it). Same parent + same slot it came from.
    if (el._qlEl && el._qlOriginalParent) {
      el._qlEl.classList.remove("in-start-menu");
      el._qlOriginalParent.insertBefore(el._qlEl, el._qlOriginalNext ?? null);
    }
    menuEl = null;
    el.classList.remove("open");
    el.classList.add("closing");
    // Wait for the CSS close transition to finish, then yank the DOM.
    setTimeout(() => el.remove(), 200);
  }
  removeAllSubmenus();
  document.querySelector("yore-start-button")?.classList.remove("open");
  document.removeEventListener("pointerdown", onOutsidePointer, true);
  _activeOnClose = null;
}

function onOutsidePointer(e: PointerEvent) {
  if (!menuEl) return;
  if (!(e.target instanceof Element)) return;
  const target = e.target;
  if (menuEl.contains(target)) return;
  // wrapEl(...).contains — the platform `El` hit-test, not the raw DOM
  // `Element.contains` — since submenu stack entries are plain `{ el }`
  // records, not toolkit Widgets, in this pre-toolkit taskbar module.
  if (submenuStack.some((s) => wrapEl(s.el).contains(target))) return;
  // Click on the start button itself: let its own click handler toggle.
  if (target.closest("yore-start-button")) return;
  // The Pin/Unpin context menu overlays the start menu — clicking on
  // it should dismiss only the context menu (its own handler), not the
  // parent start menu underneath.
  if (target.closest(".yore-context-menu")) return;
  closeMenu();
}

async function openMenu() {
  if (menuEl) {
    closeMenu();
    return;
  }

  const m = await loadMenuMod();

  const startBtn = document.querySelector("yore-start-button");
  if (!startBtn) return;

  menuEl = document.createElement("yore-start-menu");
  menuEl.className = "yore-start-menu";

  // Win2k-style vertical sidebar on the left — the machine's net-fs
  // hostname reads bottom-to-top, like the OS-version watermark on a
  // Win2k Start menu.
  const sidebar = document.createElement("div");
  sidebar.className = "yore-start-sidebar";
  const sidebarText = document.createElement("span");
  sidebarText.className = "yore-start-sidebar-text";
  const id = (await getIdentity()) as { hostname?: string };
  sidebarText.textContent = id.hostname ?? "";
  sidebar.appendChild(sidebarText);
  menuEl.appendChild(sidebar);

  // Items go in their own column so the sidebar stays a fixed strip.
  const list = document.createElement("div");
  list.className = "yore-start-list";
  menuEl.appendChild(list);

  // Mobile: surface the Quick Launch strip at the top of the menu — the
  // taskbar's inline strip is hidden on phones to save horizontal space.
  // We host the existing .yore-quick-launch element (rather than cloning)
  // so its rebuilder, drag-reorder, and tooltips continue to operate on
  // the same DOM. closeMenu restores it to the taskbar.
  if (isMobile()) {
    const ql = document.querySelector("yore-taskbar .yore-quick-launch");
    if (ql && ql.children.length) {
      // Stash the original parent + next sibling so we can restore order
      // on close. yore-taskbar appends in a known order; we slot it back at
      // the same spot when the menu dismisses.
      const stash = menuEl;
      stash._qlOriginalParent = ql.parentNode;
      stash._qlOriginalNext = ql.nextSibling;
      stash._qlEl = ql;
      ql.classList.add("in-start-menu");
      list.appendChild(ql);
    }
  }

  const items = await buildItems("/Apps", { openOnClick: true });
  // Append static "shell" items at the bottom of the menu — folder
  // shortcuts (Yore Computer = /, Settings = /System/Settings) that walk the tree
  // and open each level in Filer on click, plus Run and Lock. The
  // shortcuts pull their icon from the folder's own VFS metadata so
  // they pick up whatever the folder is associated with.
  items.push({ separator: true });
  if (hasStartMenuDroplets()) {
    items.push(await folderShortcut(DROPLETS_DIR, "Droplets"));
  }
  items.push(await folderShortcut("/", "Yore Computer"));
  items.push(await folderShortcut("/System/Settings", "Settings"));
  items.push({
    label: "Run…",
    icon: "px-terminal",
    activate: () => openRunDialog(),
  });
  items.push({ separator: true });
  items.push({
    label: "Lock",
    icon: "px-lock",
    activate: () => lockScreen(),
  });
  items.push({
    label: "Log Off…",
    icon: "px-logout",
    activate: () => showLogOffDialog(),
  });

  const kbItems: KbRow[] = [];
  for (const it of items) {
    const { el, kb } = buildRow(it);
    list.appendChild(el);
    if (kb) kbItems.push(kb);
  }

  document.body.appendChild(menuEl);

  // Anchor relative to the taskbar's docked edge: bottom edge opens
  // upward, top edge drops down, vertical edges pop out beside the bar
  // aligned with its top. Mobile always drops down from under the bar.
  const btnRect = startBtn.getBoundingClientRect();
  const barRect = (document.querySelector("yore-taskbar") || startBtn).getBoundingClientRect();
  const edge = getEdge();
  menuEl.style.left = menuEl.style.right = menuEl.style.top = menuEl.style.bottom = "auto";
  if (isMobile() || edge === "top") {
    menuEl.style.left = btnRect.left + "px";
    menuEl.style.top = btnRect.bottom + "px";
  } else if (edge === "left") {
    menuEl.style.left = barRect.right + "px";
    menuEl.style.top = barRect.top + "px";
  } else if (edge === "right") {
    menuEl.style.right = window.innerWidth - barRect.left + "px";
    menuEl.style.top = barRect.top + "px";
  } else {
    menuEl.style.left = btnRect.left + "px";
    menuEl.style.bottom = window.innerHeight - btnRect.top + "px";
  }

  startBtn.classList.add("open");
  // Trigger the open animation by adding the class after mount so the
  // transition starts from the pre-state.
  requestAnimationFrame(() => menuEl?.classList.add("open"));
  activeUnregister = m.wireMenuKeyboard(menuEl, kbItems, closeMenu);
  _activeOnClose = closeMenu;

  // Defer the outside-click listener so the same pointerdown that
  // opened the menu doesn't immediately close it.
  setTimeout(() => {
    document.addEventListener("pointerdown", onOutsidePointer, true);
  }, 0);
}

// "Show this folder" shell-menu item — used for Yore Computer (/) and Settings
// (/System/Settings). Clicking the row opens the folder in Filer;
// hovering expands a submenu of its contents (every level open-on-click).
// Icon comes from the folder's own VFS stat so both items share their
// look with how the folder appears elsewhere (Filer, desktop).
async function folderShortcut(path: string, label: string): Promise<StartMenuItem> {
  const entry = (await vfsStat(path).catch(() => null)) as VfsEntry | null;
  return {
    label,
    icon: entry?.icon || "px-folder",
    submenuPath: path,
    openOnClick: true,
    activate: () => openEntry({ type: "folder", path }),
  };
}

function hasStartMenuDroplets() {
  for (const app of Object.values(appsById)) {
    const cat = app?.category || app?.kind;
    if (cat === "droplet") return true;
  }
  return false;
}

// `opts.openOnClick` — when true (Yore Computer subtree), folder items also carry
// an `activate` that opens them in Filer, and file entries dispatch
// through the file-opener instead of being inert.
async function buildItems(
  path: string,
  opts: { openOnClick?: boolean } = {},
): Promise<StartMenuItem[]> {
  const entries = (await vfsList(path)) as VfsEntry[];
  // Sort: folders first, then files; alphabetical within each group.
  // An app entry with `subItems()` defined behaves as a folder too.
  entries.sort((a, b) => {
    const af = a.type === "folder" || hasSubItems(a);
    const bf = b.type === "folder" || hasSubItems(b);
    if (af !== bf) return af ? -1 : 1;
    return (a.label || a.name || "").localeCompare(b.label || b.name || "");
  });
  const out: StartMenuItem[] = [];
  for (const e of entries) {
    if (e.type === "folder") {
      const item: StartMenuItem = {
        label: e.label || e.name,
        icon: e.icon || "px-folder",
        submenuPath: e.path,
        vfsEntry: e,
      };
      if (opts.openOnClick) {
        item.openOnClick = true;
        item.activate = () => openEntry({ type: "folder", path: e.path });
      }
      out.push(item);
      continue;
    }
    // Without this, file rows in the Yore Computer subtree would render unglyphed
    // (entry.icon is unset for plenty of file types — notes, docs,
    // music — and would never resolve through the registry).
    const glyph = glyphForEntry(e);
    const app = e.appId ? appsById[e.appId] : null;
    const subItems = app?.subItems;
    if (app && typeof subItems === "function") {
      // Submenu items come from the registry entry's subItems() at the
      // moment the flyout opens (so lazy data loads on demand).
      out.push({
        label: e.label || e.name,
        icon: glyph,
        vfsEntry: e,
        submenuItems: async () => {
          const items = await subItems();
          return items.map((it) => ({
            label: it.label,
            icon: it.icon || glyph,
            activate: it.onClick,
          }));
        },
      });
    } else {
      // All file entries — apps, games, wallpapers, savers, docs,
      // pages, music — dispatch through the file-opener so type-aware
      // handlers (e.g. saver takeover chrome, wallpaper swap) run.
      // launchApp(appId) would bypass those and just toggle start/stop
      // on the raw module — which is why savers used to paint on top
      // of the desktop from here instead of entering screensaver mode.
      out.push({
        label: e.label || e.name,
        icon: glyph,
        vfsEntry: e,
        activate: () => openEntry(e as OpenableEntry),
      });
    }
  }
  return out;
}

// Types we expose a Quick Launch pin action for in the start menu.
// Matches the PINNABLE_TYPES set in icon-menu.js.
const PINNABLE_TYPES = new Set([
  "folder",
  "alias",
  "shortcut",
  "app",
  "game",
  "wallpaper",
  "saver",
  "webpage",
]);
function pinTargetForEntry(e: VfsEntry | undefined) {
  if (!e || !e.type) return null;
  if (!PINNABLE_TYPES.has(e.type)) return null;
  return e.type === "alias" ? e.target || e.path : e.path;
}

function hasSubItems(entry: VfsEntry) {
  if (!entry.appId) return false;
  const app = appsById[entry.appId];
  return app && typeof app.subItems === "function";
}

// Shared row builder — used by both the top-level menu and every
// submenu so the interaction (hover-to-expand, click-to-activate,
// arrow-key nav) stays identical at every depth.
function buildRow(it: StartMenuItem): { el: HTMLElement; kb: KbRow | null } {
  if (it.separator) {
    const sep = document.createElement("div");
    sep.className = "yore-start-separator";
    return { el: sep, kb: null };
  }
  const row = document.createElement("div");
  row.className = "yore-start-item";
  if (it.icon) {
    const e = it.vfsEntry;
    row.appendChild(
      createGlyph(it.icon, {
        className: "yore-start-icon",
        isAlias: !!e && (e.type === "alias" || e.type === "shortcut"),
        isShared: !!e && e.type === "folder" && isSharedPath(e.path ?? ""),
      }),
    );
  }
  const label = document.createElement("span");
  label.className = "yore-start-label";
  label.textContent = it.label ?? "";
  row.appendChild(label);
  const isFolder = !!(it.submenuPath || it.submenuItems);
  if (isFolder) {
    const arrow = document.createElement("span");
    arrow.className = "yore-start-arrow";
    arrow.textContent = "▸";
    row.appendChild(arrow);
    // Hover to open — gated by the shared "triangle trick" safe zone so
    // a diagonal cursor heading for an open flyout doesn't yank away
    // when it passes over a sibling row. Skipped on mobile: touch fires
    // pointerenter on tap-down and pointerleave on scroll, which makes
    // submenus open or vanish from incidental finger drift. Mobile uses
    // pointerdown-only — see the activate handler below.
    if (!isMobile()) {
      row.addEventListener("pointerenter", (e) => {
        safeZone?.open(e.clientX, e.clientY, () =>
          showSubmenu(row, it, { x: e.clientX, y: e.clientY }),
        );
      });
      row.addEventListener("pointerleave", () => safeZone?.cancelPending());
    }
  } else if (!isMobile()) {
    // Hovering a leaf dismisses any submenu open at THIS depth or
    // deeper — but respect the triangle safe zone so passing over a
    // leaf en route to the open flyout doesn't dismiss it.
    row.addEventListener("pointerenter", (e) => {
      safeZone?.open(e.clientX, e.clientY, () => removeSubmenusBelowRow(row));
    });
    row.addEventListener("pointerleave", () => safeZone?.cancelPending());
  }
  row.addEventListener("pointerdown", (e) => {
    // Right-click is reserved for the Pin/Unpin context menu below; it
    // must not also activate the row or close the start menu.
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    safeZone?.cancelPending();
    // On mobile a folder row drills INTO its submenu on tap. Desktop opens
    // the submenu on hover and runs `activate` (open-in-Filer) on click, but
    // touch has no hover — so without this the tap falls through to
    // `activate` and a category like "Games" launches Filer instead of
    // navigating into the menu. Navigating in is the expectation.
    if (isFolder && isMobile()) {
      showSubmenu(row, it, { x: e.clientX, y: e.clientY });
    } else if (it.activate) {
      closeMenu();
      it.activate();
    } else if (isFolder) {
      showSubmenu(row, it, { x: e.clientX, y: e.clientY });
    }
  });
  // Right-click on a row that maps to a VFS entry → tiny Pin/Unpin
  // flyout overlaid on the start menu. The start menu stays open; the
  // outside-click handler exempts yore-context-menu so clicks on the
  // overlay don't dismiss the parent.
  const pinEntry = it.vfsEntry;
  const pinTarget = pinTargetForEntry(pinEntry);
  if (pinTarget && pinEntry) {
    row.addEventListener("contextmenu", async (e) => {
      e.preventDefault();
      e.stopPropagation();
      const pinned = await isQlPinned(pinTarget);
      const action = pinned
        ? {
            label: "Unpin from Taskbar",
            action: async () => {
              const pinPath = await findPinByTarget(pinTarget);
              if (pinPath) unpinFromQuickLaunch(pinPath);
            },
          }
        : {
            label: "Pin to Taskbar",
            action: () =>
              pinToQuickLaunch({
                name: pinEntry.label || pinEntry.name,
                target: pinTarget,
                icon: pinEntry.icon || null,
              }),
          };
      (await loadMenuMod()).openContextMenu(e.clientX, e.clientY, [action]);
    });
  }
  return {
    el: row,
    kb: {
      el: row,
      label: it.label,
      activate: () => {
        if (it.activate) {
          closeMenu();
          it.activate();
        } else if (isFolder) showSubmenu(row, it);
      },
      // ArrowRight on a folder opens its submenu while leaving the
      // parent visible — the stack model below handles the nesting.
      expand: isFolder
        ? () => {
            showSubmenu(row, it);
          }
        : undefined,
    },
  };
}

// Submenu stack — each pop-out flyout pushes here, deeper levels sit
// on top. Drilling into a sub-sub menu keeps the parent visible; only
// deeper levels get closed when a leaf in the parent is hovered or
// ArrowLeft is pressed. Appended to document.body (NOT to the main
// menu) because the main menu is `transform`ed for the slide
// animation, which traps `position: fixed` children — submenus would
// render inside the parent's clip rect otherwise.
const submenuStack: { el: HTMLElement; unregister: (() => void) | undefined }[] = [];

// Depth of the menu/submenu that contains `row`. 0 if it lives in the
// main menu; otherwise (stack index of its containing submenu) + 1.
function depthOfRow(row: Element) {
  const containingSub = row.closest(".yore-start-submenu");
  if (!containingSub) return 0;
  const idx = submenuStack.findIndex((s) => wrapEl(s.el).is(containingSub));
  return idx + 1;
}

function removeSubmenusFromDepth(depth: number) {
  while (submenuStack.length > depth) {
    const top = submenuStack.pop();
    if (!top) break;
    const { el, unregister } = top;
    unregister?.();
    el.classList.remove("open");
    el.classList.add("closing");
    setTimeout(() => el.remove(), 140);
  }
  // No live submenu anywhere → safe-zone has nothing to guard.
  if (submenuStack.length === 0) safeZone?.end();
}

function removeSubmenusBelowRow(row: HTMLDivElement) {
  removeSubmenusFromDepth(depthOfRow(row));
}

function removeAllSubmenus() {
  removeSubmenusFromDepth(0);
}

async function showSubmenu(
  parentRow: HTMLDivElement,
  spec: StartMenuItem,
  cursor: { x: number; y: number } | null = null,
) {
  const depth = depthOfRow(parentRow);
  // Close anything at this depth or deeper before opening a sibling.
  removeSubmenusFromDepth(depth);

  let items: StartMenuItem[];
  if (spec.submenuPath) {
    items = await buildItems(spec.submenuPath, { openOnClick: spec.openOnClick });
  } else if (spec.submenuItems) {
    items = await spec.submenuItems();
  } else {
    items = [];
  }
  // The menu may have closed while buildItems was awaiting VFS I/O — or
  // this call may be the late-firing tail of safeZone.open's triangle-trick
  // timer. Either way, parentRow is now detached and menuEl is null;
  // continuing would null-deref containerEl below.
  if (!menuEl || !parentRow.isConnected) return;

  const sub = document.createElement("div");
  sub.className = "yore-start-submenu";

  // Mobile: prepend a "back" row so the user can drill back up. On
  // desktop the parent submenu stays visible alongside, so this row
  // would be redundant.
  if (isMobile()) {
    const back = document.createElement("div");
    back.className = "yore-start-back";
    // Use just the label text — parentRow.textContent would include the
    // "▸" folder-arrow glyph that buildRow appends.
    const parentLabel =
      parentRow.querySelector(".yore-start-label")?.textContent || parentRow.textContent || "Back";
    back.textContent = parentLabel;
    back.addEventListener("click", (e) => {
      e.stopPropagation();
      removeSubmenusFromDepth(depth);
    });
    sub.appendChild(back);
  }

  const subKbItems: KbRow[] = [];
  if (items.length === 0) {
    const empty = document.createElement("div");
    empty.className = "yore-start-item yore-start-empty";
    const label = document.createElement("span");
    label.className = "yore-start-label";
    label.textContent = "(empty)";
    empty.appendChild(label);
    sub.appendChild(empty);
  } else {
    for (const it of items) {
      const { el, kb } = buildRow(it);
      sub.appendChild(el);
      if (kb) subKbItems.push(kb);
    }
  }
  document.body.appendChild(sub);

  // ArrowLeft / Escape close just this level (and anything deeper) —
  // the parent menu's keyboard handler resumes via the pushHandler
  // stack once this one unregisters.
  const closeThis = () => removeSubmenusFromDepth(depth);
  const unregister = menuMod?.wireMenuKeyboard(sub, subKbItems, closeThis, { onLeft: closeThis });
  submenuStack.push({ el: sub, unregister });

  // Position relative to the immediate parent container (main menu or
  // the containing submenu) — nested submenus walk out to the right.
  const containerEl = parentRow.closest(".yore-start-submenu") || menuEl;
  const parentRect = parentRow.getBoundingClientRect();
  const containerRect = containerEl.getBoundingClientRect();
  sub.style.left = containerRect.right + "px";
  sub.style.top = parentRect.top + "px";
  // Slide-in animation: add .open on next frame so the CSS transition
  // runs from the initial state. Also arm the triangle safe-zone using
  // the submenu's final clamped rect.
  requestAnimationFrame(() => {
    if (!sub.isConnected) return;
    sub.classList.add("open");
    // Clamp against the WM working area (excludes the taskbar's strut)
    // so a long flyout doesn't render under the dock. Horizontal: flip
    // to the left of the parent if the right edge would overflow.
    // Vertical: slide up to fit; if even that's too tall, pin to the
    // working area's top.
    const wa = workingArea();
    const subRect = sub.getBoundingClientRect();
    // Use the layout-box anchor (not subRect.left/top) — the in-flight
    // slide-in transform offsets the rect by -8px and writing that back
    // would bake the overlap into style.left.
    let left = containerRect.right;
    let top = parentRect.top;
    let side: "left" | "right" = "right";
    if (left + subRect.width > wa.right - 8) {
      left = Math.max(wa.left + 8, containerRect.left - subRect.width);
      side = "left";
    }
    if (top + subRect.height > wa.bottom - 8) {
      top = Math.max(wa.top + 8, wa.bottom - 8 - subRect.height);
    }
    sub.style.left = left + "px";
    sub.style.top = top + "px";
    if (cursor) {
      safeZone?.begin({
        rect: sub.getBoundingClientRect(),
        cursorX: cursor.x,
        cursorY: cursor.y,
        side,
        // The start menu's submenu stack has no single "parent menu"
        // element to toggle a hover-suppress class on (each level is its
        // own free-floating .yore-start-submenu) — this file never used
        // that CSS suppression (it always passed `parentMenuEl: undefined`
        // to the old beginSafeZone), so parity is a no-op here too.
        onActive: () => {},
      });
    }
  });
}

export function initStartMenu() {
  // Dynamically imported (never a static top-level import of this .js file)
  // because sdk/gui/taskbar.ts is a `.ts` module — start-menu.js is itself
  // statically imported by js/taskbar/index.js (`import { initStartMenu }
  // from "./start-menu.ts"`), which is statically imported at the very top
  // of main.js's boot graph, BEFORE the service worker is guaranteed to
  // control the page (see main.js's `swControlled` comment; js/taskbar/
  // index.js's initTaskbar() has the identical dodge for the same file's
  // adoptTaskbarStyles()). A dynamic import here only resolves once
  // initStartMenu() actually RUNS — main.js calls initTaskbar() from
  // startSession(), which is gated on `await swControlled`, and initTaskbar()
  // calls initStartMenu() near the end of its own body — so it's still
  // effectively as early as possible: well before a user can open the menu.
  import("../../sdk/gui/taskbar.ts").then(({ adoptStartMenuStyles }) => adoptStartMenuStyles());

  document.addEventListener("yore-start:toggle", () => {
    openMenu();
  });
  // Quick Launch icons hosted inside the menu dispatch this on click so
  // the launched window comes to the foreground without the menu in the
  // way. Safe to call when the menu isn't open (closeMenu is a no-op).
  document.addEventListener("yore-start:close", () => closeMenu());
  // Meta tap (Cmd / Win) is the primary shortcut. Best-effort chord
  // detection in js/meta-tracker.js — registers before keyboard.js's
  // broker so it sees every chord key. Cmd+Tab on macOS is the hard
  // case: the OS intercepts the Tab key entirely (neither keydown nor
  // keyup reach the browser), and blur timing can race. If a tap
  // false-fires on you, use Ctrl+Esc instead — guaranteed-correct.
  busOn(TOPIC_META_TAP, openMenu);

  // Ctrl+Esc — the original Win95 Start shortcut. Unambiguous, no
  // chord-detection needed. Always works — except when a guest (Machines)
  // owns the keyboard; then Esc is for the guest, not the host Start menu.
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (!e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    const t = document.activeElement as HTMLElement | null;
    if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
    if (isInputCaptured()) return;
    e.preventDefault();
    openMenu();
  });
}
