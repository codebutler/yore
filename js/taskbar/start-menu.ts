// Start menu — VFS-backed rows rendered as toolkit widgets. Floating hosts
// are owned by this module; native DOM is confined to the private floating-host
// and outside-pointer seams.

import {
  Glyph,
  Span,
  accent,
  bgWindow,
  computed,
  em,
  fg,
  percent,
  foregroundColor,
  windowColor,
  signal,
} from "../../sdk/gui/toolkit.ts";
import { Box } from "../../sdk/gui/internal/legacy/box.ts";
import { Widget } from "../../sdk/gui/internal/legacy/widget.ts";
import type { Dispose, ReadSignal } from "../../sdk/gui/reactive.ts";
import { list as vfsList, stat as vfsStat, isSharedPath } from "../vfs/index.ts";
import { APPS } from "../app-registry.ts";
import { glyphForEntry } from "../icon-glyph.ts";
import type { GlyphSpec } from "../icon-glyph.ts";
import { openEntry, type OpenableEntry } from "../file-opener.ts";
import { lockScreen } from "../screensaver-orchestrator.ts";
import { showLogOffDialog } from "../boot-session.ts";
import { TOPIC_META_TAP } from "../meta-tracker.ts";
import { isInputCaptured } from "../input-capture.ts";
import { on as busOn } from "../bus.ts";
import { isMobile } from "../mobile.ts";
import { getEdge } from "./edge.ts";
import { workingArea } from "../window-manager/index.ts";
import { getIdentity } from "../net-fs/identity.ts";
import {
  isPinned as isQlPinned,
  pinToQuickLaunch,
  unpinFromQuickLaunch,
  findPinByTarget,
} from "./quick-launch.ts";
import { openRunDialog } from "../run-dialog.ts";
import { DROPLETS_DIR } from "../scripting/droplet-manifest.ts";
import { SafeZone, jumpToLetter } from "../../sdk/gui/menu.ts";
import { adoptStartMenuStyles } from "../../sdk/gui/taskbar.ts";

interface VfsEntry {
  type?: string;
  name?: string;
  label?: string;
  path?: string;
  icon?: GlyphSpec;
  target?: string;
  appId?: string;
}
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
interface AppInfo {
  label?: string;
  icon?: string;
  category?: string;
  kind?: string;
  subItems?: () => Promise<Array<{ label?: string; icon?: string; onClick?: () => void }>>;
}
const appsById = APPS as Record<string, AppInfo | undefined>;

class StartMenuSurface extends Widget {
  constructor() {
    super("yore-surface");
    this.fixed().z(801).font('"VT323", monospace').size(15).letterSpacing(0.03).color(fg(0.9));
  }

  mount(): this {
    document.body.appendChild(this.node);
    return this;
  }
}

interface StartMenuKeyboardRow {
  row: Box;
  label?: string;
  setHighlighted: (highlighted: boolean) => void;
  activate: () => void;
  expand?: () => void;
}

interface KeyboardModule {
  pushHandler(name: string, handler: (event: KeyboardEvent) => boolean | void): Dispose;
}

let keyboardPromise: Promise<KeyboardModule> | null = null;
function loadKeyboard(): Promise<KeyboardModule> {
  return (keyboardPromise ??= import("../keyboard.ts") as Promise<KeyboardModule>);
}

function wireStartMenuKeyboard(
  items: StartMenuKeyboardRow[],
  onClose: () => void,
  opts: { onLeft?: () => void } = {},
): Dispose {
  if (!items.length) return () => {};
  let active = 0;
  const highlight = () => {
    items.forEach((item, index) => item.setHighlighted(index === active));
    items[active]?.row.scrollIntoView();
  };
  items.forEach((item, index) =>
    item.row.onHoverChange((hovered) => {
      if (!hovered || active === index) return;
      active = index;
      highlight();
    }),
  );
  highlight();

  let unregister: Dispose | null = null;
  let cancelled = false;
  void loadKeyboard().then((keyboard) => {
    if (cancelled) return;
    unregister = keyboard.pushHandler("start-menu", (event) => {
      if (event.key === "Escape") {
        onClose();
        return true;
      }
      if (event.key === "ArrowDown") active = (active + 1) % items.length;
      else if (event.key === "ArrowUp") active = (active - 1 + items.length) % items.length;
      else if (event.key === "Home") active = 0;
      else if (event.key === "End") active = items.length - 1;
      else if (event.key === "ArrowRight" && items[active]?.expand) {
        items[active].expand?.();
        return true;
      } else if (event.key === "ArrowLeft" && opts.onLeft) {
        opts.onLeft();
        return true;
      } else if (event.key === "Enter" || event.key === " ") {
        items[active]?.activate();
        return true;
      } else if (event.key === "Tab") {
        onClose();
        return true;
      } else if (event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) {
        const jump = jumpToLetter(
          items.map((item) => item.label),
          active,
          event.key,
        );
        if (jump == null) return false;
        active = jump;
      } else return false;
      highlight();
      return true;
    });
  });
  return () => {
    cancelled = true;
    unregister?.();
  };
}

const openState = signal(false);
export const startMenuOpen: ReadSignal<boolean> = computed(() => openState.get());
let main: StartMenuSurface | null = null;
let mainKbOff: Dispose | null = null;
let outsideOff: Dispose | null = null;
let openToken = 0;
const submenuStack: Array<{
  surface: StartMenuSurface;
  depth: number;
  row: Box;
  kbOff?: Dispose;
}> = [];
const submenuDepth = signal(0);
const safeZone = new SafeZone();
let quickLaunchRoot: Box | null = null;
let quickLaunchSlot: Box | null = null;
let clearQuickLaunchLayout = () => {};
let refreshQuickLaunchLayout = () => {};
let quickLaunchLayoutGeneration = 0;

function placeInWorkingArea(
  anchor: { left: number; top: number; right: number; bottom: number },
  width: number,
  height: number,
  placement: "bottom" | "top" | "left" | "right",
) {
  const wa = workingArea();
  let left =
    placement === "right" ? anchor.right : placement === "left" ? anchor.left - width : anchor.left;
  let top =
    placement === "bottom" ? anchor.bottom : placement === "top" ? anchor.top - height : anchor.top;
  if (placement === "bottom" && top + height > wa.bottom && anchor.top - height >= wa.top)
    top = anchor.top - height;
  if (placement === "top" && top < wa.top && anchor.bottom + height <= wa.bottom)
    top = anchor.bottom;
  if (placement === "right" && left + width > wa.right && anchor.left - width >= wa.left)
    left = anchor.left - width;
  if (placement === "left" && left < wa.left && anchor.right + width <= wa.right)
    left = anchor.right;
  return {
    left: Math.min(Math.max(left, wa.left), Math.max(wa.left, wa.right - width)),
    top: Math.min(Math.max(top, wa.top), Math.max(wa.top, wa.bottom - height)),
  };
}

/** Keep Quick Launch's existing Widget root alive in the taskbar tree while
 * the mobile Start menu is open. The caller passes that same owned root; no
 * DOM node is cloned or moved. */
export function positionQuickLaunchRoot(root: Box): Dispose {
  const generation = ++quickLaunchLayoutGeneration;
  quickLaunchRoot = root;
  const visibleInMenu = computed(
    () => startMenuOpen.get() && isMobile() && submenuDepth.get() === 0,
  );
  const position = computed(() => (visibleInMenu.get() ? "fixed" : ""));
  const left = signal("");
  const top = signal("");
  const width = signal("");
  const z = computed(() => (visibleInMenu.get() ? "110001" : ""));
  const wrap = computed(() => (visibleInMenu.get() ? "wrap" : "nowrap"));
  const gap = computed(() => (visibleInMenu.get() ? "10px" : ""));
  const pad = computed(() => (visibleInMenu.get() ? "14px 16px" : ""));
  const border = computed(() => (visibleInMenu.get() ? `1px solid ${accent(0.25)}` : ""));
  const borderRight = computed(() => (visibleInMenu.get() ? "0 solid transparent" : ""));
  const background = computed(() => (visibleInMenu.get() ? accent(0.04) : ""));
  root
    .bindStyle("position", position)
    .bindStyle("top", top)
    .bindStyle("left", left)
    .bindStyle("width", width)
    .bindStyle("z-index", z);
  root
    .bindStyle("flex-wrap", wrap)
    .bindStyle("gap", gap)
    .bindStyle("padding", pad)
    .bindStyle("border-bottom", border)
    .bindStyle("border-right", borderRight)
    .bindStyle("background", background)
    .bindVisible(computed(() => !isMobile() || visibleInMenu.get()));
  const refresh = () => {
    if (!visibleInMenu.get() || !quickLaunchSlot) return;
    const rect = quickLaunchSlot.rect();
    left.set(`${rect.left}px`);
    top.set(`${rect.top}px`);
    width.set(`${rect.width}px`);
  };
  refreshQuickLaunchLayout = refresh;
  root.onResize((_w, h) => {
    if (!visibleInMenu.get() || !quickLaunchSlot) return;
    // ResizeObserver reports the content box. The legacy slot reserved the
    // launcher's border-box, including its 1px bottom border.
    quickLaunchSlot.h(root.rect().height || h);
    refresh();
  });
  clearQuickLaunchLayout = () => {
    quickLaunchSlot = null;
    left.set("");
    top.set("");
    width.set("");
  };
  let disposed = false;
  return () => {
    if (disposed || quickLaunchRoot !== root || quickLaunchLayoutGeneration !== generation) return;
    disposed = true;
    clearQuickLaunchLayout();
    quickLaunchRoot = null;
    quickLaunchSlot = null;
    refreshQuickLaunchLayout = () => {};
    clearQuickLaunchLayout = () => {};
  };
}

function glyphWidget(spec: GlyphSpec | null | undefined, entry?: VfsEntry): Glyph {
  const size = isMobile() ? 22 : 16;
  const resolved = spec || "px-file";
  const glyph = new Glyph(resolved, {
    isAlias: entry?.type === "alias" || entry?.type === "shortcut",
    isShared: entry?.type === "folder" && isSharedPath(entry.path || ""),
    box: size,
    icon: size,
    overlay: 9,
    overlayOffset: -3,
    badge: 6,
    accent: 1,
  });
  return glyph;
}

function pinTargetForEntry(e: VfsEntry | undefined) {
  if (
    !e?.type ||
    !new Set(["folder", "alias", "shortcut", "app", "game", "wallpaper", "saver", "webpage"]).has(
      e.type,
    )
  )
    return null;
  return e.type === "alias" ? e.target || e.path : e.path;
}

function hasSubItems(entry: VfsEntry) {
  const app = entry.appId ? appsById[entry.appId] : undefined;
  return !!app && typeof app.subItems === "function";
}

function hasStartMenuDroplets() {
  return Object.values(appsById).some((app) => (app?.category || app?.kind) === "droplet");
}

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

async function buildItems(
  path: string,
  opts: { openOnClick?: boolean } = {},
): Promise<StartMenuItem[]> {
  const entries = (await vfsList(path)) as VfsEntry[];
  entries.sort((a, b) => {
    const af = a.type === "folder" || hasSubItems(a);
    const bf = b.type === "folder" || hasSubItems(b);
    return af !== bf
      ? af
        ? -1
        : 1
      : (a.label || a.name || "").localeCompare(b.label || b.name || "");
  });
  return entries.map((entry) => {
    if (entry.type === "folder")
      return {
        label: entry.label || entry.name,
        icon: entry.icon || "px-folder",
        submenuPath: entry.path,
        openOnClick: opts.openOnClick,
        vfsEntry: entry,
        activate: opts.openOnClick
          ? () => openEntry({ type: "folder", path: entry.path })
          : undefined,
      };
    const glyph = glyphForEntry(entry);
    const app = entry.appId ? appsById[entry.appId] : null;
    if (app?.subItems)
      return {
        label: entry.label || entry.name,
        icon: glyph,
        vfsEntry: entry,
        submenuItems: async () =>
          (await app.subItems!()).map((item) => ({
            label: item.label,
            icon: item.icon || glyph,
            activate: item.onClick,
          })),
      };
    return {
      label: entry.label || entry.name,
      icon: glyph,
      vfsEntry: entry,
      activate: () => openEntry(entry as OpenableEntry),
    };
  });
}

function removeSubmenusFromDepth(depth: number) {
  while (submenuStack.length > depth) {
    const entry = submenuStack.pop();
    if (!entry) break;
    entry.kbOff?.();
    const mobile = isMobile();
    void entry.surface
      .exit(
        mobile ? { transform: "translateX(100%)" } : { opacity: 0, transform: "translateX(-6px)" },
        mobile ? 180 : 140,
      )
      .then(() => entry.surface.dispose());
  }
  submenuDepth.set(submenuStack.length);
  refreshQuickLaunchLayout();
  if (submenuStack.length === 0) safeZone.end();
}

function rootSlideTransform(): string {
  if (isMobile()) return "translateY(-100%)";
  switch (getEdge()) {
    case "top":
      return "translateY(-100%)";
    case "left":
      return "translateX(-100%)";
    case "right":
      return "translateX(100%)";
    default:
      return "translateY(100%)";
  }
}

function closeMenus() {
  ++openToken;
  safeZone.end();
  removeSubmenusFromDepth(0);
  mainKbOff?.();
  mainKbOff = null;
  outsideOff?.();
  outsideOff = null;
  clearQuickLaunchLayout();
  const current = main;
  main = null;
  openState.set(false);
  if (current)
    void current.exit({ transform: rootSlideTransform() }, 180).then(() => current.dispose());
}

export function closeStartMenu() {
  closeMenus();
}

function wireOutside(surface: StartMenuSurface) {
  const listener = (event: PointerEvent) => {
    const path = event.composedPath();
    if (path.includes(surface.attachPlatform((el) => el))) return;
    if (submenuStack.some((entry) => path.includes(entry.surface.attachPlatform((el) => el))))
      return;
    if (isMobile() && quickLaunchRoot && path.includes(quickLaunchRoot.attachPlatform((el) => el)))
      return;
    if (path.some((entry) => entry instanceof Element && entry.closest("#yore-start-button")))
      return;
    if (
      path.some(
        (entry) =>
          entry instanceof Element && entry.closest('yore-context-menu, yore-surface[role="menu"]'),
      )
    )
      return;
    closeMenus();
  };
  document.addEventListener("pointerdown", listener, true);
  return () => document.removeEventListener("pointerdown", listener, true);
}

async function showSubmenu(
  parent: Box,
  spec: StartMenuItem,
  depth: number,
  cursor?: { x: number; y: number },
) {
  const token = openToken;
  removeSubmenusFromDepth(depth);
  const items = spec.submenuPath
    ? await buildItems(spec.submenuPath, { openOnClick: spec.openOnClick })
    : spec.submenuItems
      ? await spec.submenuItems()
      : [];
  if (token !== openToken || !main?.isConnected() || !parent.isConnected()) return;
  const mobile = isMobile();
  const narrow = !mobile && matchMedia("(max-width: 640px)").matches;
  const surface = new StartMenuSurface().top(0).left(0);
  const content = new Box()
    .flexCol()
    .minW(mobile ? 0 : 180)
    .maxW(mobile || narrow ? "100vw" : 240)
    .maxH(mobile ? "none" : "70vh")
    .bg(bgWindow())
    .border(accent(0.6))
    .shadow(`2px 2px 0 ${accent(0.2)}`)
    .backgroundImage(
      `repeating-linear-gradient(0deg, transparent 0px, transparent 1px, ${accent(0.03)} 1px, ${accent(0.03)} 2px)`,
    )
    .scrollY();
  if (narrow) {
    surface.top("auto").right(0).bottom(0).w("auto");
    content.w("100%");
  }
  if (mobile) {
    surface.top("calc(40px + env(safe-area-inset-top))").left(0).right(0).bottom(0).w("100vw");
    content.w("100%").h("100%");
  }
  surface.child(content);
  surface.mount();
  const rowList: StartMenuKeyboardRow[] = [];
  if (mobile) {
    const back = new Box()
      .flexRow()
      .items("center")
      .sticky()
      .z(1)
      .gap(8)
      .padX(14)
      .minH(44)
      .bg(bgWindow())
      .backgroundImage(
        `repeating-linear-gradient(0deg, transparent 0px, transparent 1px, ${accent(0.05)} 1px, ${accent(0.05)} 2px)`,
      )
      .borderBottom(accent(0.55))
      .color(accent(0.95))
      .weight(500)
      .letterSpacing(0.04)
      .cursor("pointer")
      .hover((s) => s.bg(accent(0.12)))
      .active((s) => s.bg(accent(0.18)))
      .child(
        new Box()
          .display("inline-block")
          // Legacy ::before used content-box sizing: 8px content plus the
          // 2px left/bottom strokes yielded a 10px flex item.
          .w(10)
          .h(10)
          .borderLeft("currentColor", 2)
          .borderBottom("currentColor", 2)
          .rotate(45)
          .mR(4),
      )
      .child(new Span(spec.label || "Back"))
      .onClick(() => removeSubmenusFromDepth(depth));
    content.child(back);
  }
  if (!items.length) {
    content.child(new Box().flexRow().items("center").p(8).child(new Span("(empty)")));
  } else {
    for (const item of items) {
      const built = buildRow(item, depth + 1);
      content.child(built.row);
      if (built.kb) rowList.push(built.kb);
    }
  }
  const parentRect = parent.rect();
  const ownerSurface =
    depth === 0 ? main : submenuStack.find((entry) => entry.depth === depth - 1)?.surface;
  const ownerRect = ownerSurface?.rect() ?? parentRect;
  const anchorRect = {
    left: ownerRect.left,
    top: parentRect.top,
    right: ownerRect.right,
    bottom: parentRect.bottom,
  };
  const sub = surface.rect();
  const placed = mobile
    ? { left: 0, top: 0 }
    : placeInWorkingArea(
        anchorRect,
        sub.width,
        sub.height,
        ownerRect.right + sub.width <= workingArea().right ? "right" : "left",
      );
  if (mobile) surface.enter({ transform: "translateX(100%)" }, 180);
  else if (narrow) surface.enter({ opacity: 0, transform: "translateX(-6px)" }, 140);
  else
    surface
      .left(placed.left)
      .top(placed.top)
      .enter({ opacity: 0, transform: "translateX(-6px)" }, 140);
  if (cursor && !mobile) {
    safeZone.begin({
      rect: {
        left: placed.left,
        top: placed.top,
        right: placed.left + sub.width,
        bottom: placed.top + sub.height,
      },
      cursorX: cursor.x,
      cursorY: cursor.y,
      side: placed.left >= ownerRect.right ? "right" : "left",
      onActive: () => {},
    });
  }
  if (token !== openToken || !main?.isConnected()) {
    surface.dispose();
    return;
  }
  const off = wireStartMenuKeyboard(rowList, () => removeSubmenusFromDepth(depth), {
    onLeft: () => removeSubmenusFromDepth(depth),
  });
  submenuStack.push({ surface, depth, row: parent, kbOff: off });
  submenuDepth.set(submenuStack.length);
}

function buildRow(
  item: StartMenuItem,
  ownerDepth: number,
): { row: Box; kb: StartMenuKeyboardRow | null } {
  if (item.separator) return { row: new Box().h(1).bg(accent(0.35)), kb: null };
  const mobile = isMobile();
  const highlighted = signal(false);
  const folder = !!(item.submenuPath || item.submenuItems);
  const row = new Box()
    .flexRow()
    .items("center")
    .gap(mobile ? 12 : 10)
    .minH(mobile ? 44 : 24)
    .padX(mobile ? 16 : 12)
    .padY(mobile ? 8 : 4)
    .size(mobile ? 17 : 15)
    .lineHeight("16px")
    .color(fg(0.85))
    .cursor("pointer")
    .selected(highlighted, (s) => s.bg(accent(0.1)))
    .hover((s) => s.bg(accent(0.1)))
    .child(glyphWidget(item.icon, item.vfsEntry));
  const label = new Span(item.label || "").ellipsis().grow();
  if (mobile) label.flexRow().items("center");
  row.child(label);
  if (folder)
    row.child(
      new Span("▸")
        .flexNone()
        .size(mobile ? 18 : 11)
        .color(foregroundColor(0.55)),
    );
  row.own(
    row.attachPlatform((el) => {
      if (isMobile()) return () => {};
      const onEnter = (event: PointerEvent) => {
        if (folder)
          safeZone.open(
            event.clientX,
            event.clientY,
            () => void showSubmenu(row, item, ownerDepth, event),
          );
        else safeZone.open(event.clientX, event.clientY, () => removeSubmenusFromDepth(ownerDepth));
      };
      const onLeave = () => safeZone.cancelPending();
      el.addEventListener("pointerenter", onEnter);
      el.addEventListener("pointerleave", onLeave);
      return () => {
        el.removeEventListener("pointerenter", onEnter);
        el.removeEventListener("pointerleave", onLeave);
      };
    }),
  );
  row.onClick((event) => {
    event.consume();
    if (folder && isMobile()) void showSubmenu(row, item, ownerDepth, event);
    else if (item.activate) {
      closeMenus();
      item.activate();
    } else if (folder) void showSubmenu(row, item, ownerDepth, event);
  });
  const pinEntry = item.vfsEntry;
  const target = pinTargetForEntry(pinEntry);
  if (target && pinEntry)
    row.onRightClick((event) => {
      void isQlPinned(target).then((pinned) =>
        import("../../sdk/gui/menu.ts").then((m) =>
          m.openContextMenu(event.x, event.y, [
            {
              label: pinned ? "Unpin from Taskbar" : "Pin to Taskbar",
              action: async () => {
                if (pinned) {
                  const pin = await findPinByTarget(target);
                  if (pin) unpinFromQuickLaunch(pin);
                } else {
                  pinToQuickLaunch({
                    name: pinEntry.label || pinEntry.name,
                    target,
                    icon: pinEntry.icon || null,
                  });
                }
              },
            },
          ]),
        ),
      );
    });
  const kb: StartMenuKeyboardRow = {
    row,
    label: item.label,
    setHighlighted: (value: boolean) => highlighted.set(value),
    activate: () => {
      if (folder && !item.activate) void showSubmenu(row, item, ownerDepth);
      else if (item.activate) {
        closeMenus();
        item.activate();
      }
    },
    expand: folder ? () => void showSubmenu(row, item, ownerDepth) : undefined,
  };
  return { row, kb };
}

export async function toggleStartMenu() {
  if (openState.get()) {
    closeMenus();
    return;
  }
  const token = ++openToken;
  const items = await buildItems("/Apps", { openOnClick: true });
  if (token !== openToken) return;
  items.push({ separator: true });
  if (hasStartMenuDroplets()) items.push(await folderShortcut(DROPLETS_DIR, "Droplets"));
  items.push(
    await folderShortcut("/", "Yore Computer"),
    await folderShortcut("/System/Settings", "Settings"),
  );
  items.push(
    { label: "Run…", icon: "px-terminal", activate: () => openRunDialog() },
    { separator: true },
    { label: "Lock", icon: "px-lock", activate: () => lockScreen() },
    { label: "Log Off…", icon: "px-logout", activate: () => showLogOffDialog() },
  );
  const sideText = ((await getIdentity()) as { hostname?: string }).hostname || "";
  if (token !== openToken) return;
  const mobile = isMobile();
  const narrow = !mobile && matchMedia("(max-width: 640px)").matches;
  const surface = new StartMenuSurface()
    .controlId("yore-start-menu")
    .top(0)
    .left(0)
    .minW(mobile ? 0 : 224)
    .maxW(mobile || narrow ? "100vw" : 304)
    .maxH(mobile ? "none" : narrow ? "calc(100vh - 28px)" : "70vh");
  if (mobile)
    surface.top("calc(40px + env(safe-area-inset-top))").left(0).right(0).bottom(0).w("100vw");
  else if (narrow) surface.left(0).right(0).w("auto");
  const content = new Box()
    .flexRow()
    .items("stretch")
    .when(mobile, (content) => content.w("100%").h("100%"))
    .when(narrow, (content) => content.w("100%"))
    .bg(bgWindow())
    .border(accent(0.6))
    .shadow(`2px 2px 0 ${accent(0.2)}`);
  content.child(
    new Box()
      .relative()
      .w(24)
      .flexNone()
      .bg(accent(0.9))
      .borderRight(accent(0.35))
      .overflow("hidden")
      .child(
        new Span(sideText)
          .absolute()
          .left(percent(50))
          .bottom(12)
          .translate(em(0.5), 0)
          .rotate(-90)
          .transformOrigin("left", "bottom")
          .nowrap()
          .size(18)
          .letterSpacing(0.18)
          .color(windowColor()),
      ),
  );
  const list = new Box()
    .flexCol()
    .growAuto()
    .minW(0)
    .backgroundImage(
      `repeating-linear-gradient(0deg, transparent 0px, transparent 1px, ${accent(0.03)} 1px, ${accent(0.03)} 2px)`,
    )
    .scrollY();
  const launcherSlot = quickLaunchRoot && isMobile() ? new Box().flexNone().w("100%") : null;
  if (launcherSlot) {
    list.child(launcherSlot);
    quickLaunchSlot = launcherSlot;
  }
  const kbItems: StartMenuKeyboardRow[] = [];
  for (const item of items) {
    const built = buildRow(item, 0);
    list.child(built.row);
    if (built.kb) kbItems.push(built.kb);
  }
  content.child(list);
  surface.child(content);
  surface.mount();
  main = surface;
  openState.set(true);
  const placeMainSurface = () => {
    if (mobile) return;
    const btn = document.querySelector("#yore-start-button");
    if (!btn) return;
    const r = btn.getBoundingClientRect();
    const bar = document.querySelector("#yore-taskbar")?.getBoundingClientRect() || r;
    const size = surface.rect();
    const edge = getEdge();
    const placement =
      edge === "top"
        ? "bottom-start"
        : edge === "right"
          ? "left-start"
          : edge === "left"
            ? "right-start"
            : "top-start";
    const anchor = edge === "left" || edge === "right" ? bar : r;
    const placed = placeInWorkingArea(
      anchor,
      size.width,
      size.height,
      placement === "bottom-start"
        ? "bottom"
        : placement === "top-start"
          ? "top"
          : placement === "left-start"
            ? "left"
            : "right",
    );
    const wa = workingArea();
    if (edge === "bottom" && r.top - size.height >= wa.top)
      placed.top = (narrow ? bar.top : r.top) - size.height;
    if (edge === "top" && r.bottom + size.height <= wa.bottom) placed.top = r.bottom;
    if (edge === "left" && bar.right + size.width <= wa.right) placed.left = bar.right;
    if (edge === "right" && bar.left - size.width >= wa.left) placed.left = bar.left - size.width;
    surface.left(placed.left).top(placed.top);
  };
  placeMainSurface();
  requestAnimationFrame(() => {
    if (token === openToken && main === surface && surface.isConnected()) placeMainSurface();
  });
  refreshQuickLaunchLayout();
  surface.onResize(() => {
    placeMainSurface();
    refreshQuickLaunchLayout();
  });
  if (token !== openToken) {
    surface.dispose();
    return;
  }
  mainKbOff = wireStartMenuKeyboard(kbItems, closeMenus);
  outsideOff = wireOutside(surface);
  surface.enter({ transform: rootSlideTransform() }, 180);
}

export function initStartMenu(): Dispose {
  adoptStartMenuStyles();
  const toggle = () => void toggleStartMenu();
  const close = () => closeStartMenu();
  const offMeta = busOn(TOPIC_META_TAP, toggle);
  const onToggle = () => toggle();
  const onClose = () => close();
  const onKey = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !event.ctrlKey || event.metaKey || event.altKey || event.shiftKey)
      return;
    const target = document.activeElement as HTMLElement | null;
    if (
      target &&
      (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)
    )
      return;
    if (isInputCaptured()) return;
    event.preventDefault();
    toggle();
  };
  document.addEventListener("yore-start:toggle", onToggle);
  document.addEventListener("yore-start:close", onClose);
  document.addEventListener("keydown", onKey);
  return () => {
    ++openToken;
    offMeta();
    document.removeEventListener("yore-start:toggle", onToggle);
    document.removeEventListener("yore-start:close", onClose);
    document.removeEventListener("keydown", onKey);
    closeMenus();
  };
}
