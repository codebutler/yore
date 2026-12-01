import { calculatedLength, environmentLength, viewportHeight } from "../../sdk/gui/toolkit.ts";
// The Start menu implementation shared by every desktop session. The owner
// supplies its existing services; all menu state and surfaces live in this instance.
import type {
  isPinned,
  pinToQuickLaunch,
  unpinFromQuickLaunch,
  findPinByTarget,
} from "./quick-launch.ts";
import type { appContextItems } from "../../sdk/system/apps.ts";
import type { UiEnvironment } from "../../sdk/platform/ui-environment.ts";
import {
  Icon,
  Box,
  accentColor,
  computed,
  em,
  percent,
  px,
  foregroundColor,
  transparentColor,
  windowColor,
  effect,
  signal,
  Style,
  Menu,
  Text,
} from "../../sdk/gui/toolkit.ts";
import type { ReadSignal } from "../../sdk/gui/toolkit.ts";
import type { Dispose } from "../../sdk/std/signal.ts";
import type { KeyInput as KeySample } from "../../sdk/platform/keyboard.ts";
import type { OpenableEntry } from "../../sdk/system/files/internal/file-opener.ts";
import { fileIconForGlyph, glyphFromName } from "../../sdk/system/icons/policy.ts";
import type { mkAlias } from "../../sdk/system/files.ts";
import type { GlyphSpec } from "../../sdk/platform/renderer/glyph-contract.ts";
import { dropletsDir } from "../../sdk/system/scripting/internal/droplet-folder.ts";
import { openContextMenu } from "../../sdk/gui/menu.ts";
// The Start menu is its own panel, built on the menu engine's pieces.
import { SafeZone, jumpToLetter, isMenuTarget } from "../../sdk/gui/internal/menu-engine.ts";
import { StartMenuSurface } from "./surface.ts";
import { widgetKernel } from "../../sdk/gui/internal/widget-kernel-access.ts";
interface FileEntry {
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
  activate?: () => unknown;
  vfsEntry?: FileEntry;
}
interface AppInfo {
  label?: string;
  icon?: string;
  category?: string;
  kind?: string;
  startMenu?: boolean;
  subItems?: () => Promise<Array<{ label?: string; icon?: string; onClick?: () => unknown }>>;
}

interface StartMenuKeyboardRow {
  row: Box;
  label?: string;
  setHighlighted: (highlighted: boolean) => void;
  activate: () => void;
  expand?: () => void;
}

export interface StartMenuDependencies {
  desktopEnvironment: () => UiEnvironment;
  appsById: Record<string, AppInfo | undefined>;
  vfsList: (path: string) => Promise<unknown[]>;
  vfsStat: (path: string) => Promise<unknown>;
  /** The desktop folder (`folder("desktop")`): where Add to Desktop puts an alias. */
  desktopFolder: () => string;
  mkAlias: typeof mkAlias;
  isSharedPath: (path: string) => boolean;
  appContextItems: typeof appContextItems;
  glyphForEntry: (entry: FileEntry) => GlyphSpec | null;
  openEntry: (entry: OpenableEntry) => unknown;
  lockScreen: () => unknown;
  showLogOffDialog: () => unknown;
  openRunDialog: () => unknown;
  onMetaTap: (callback: () => void) => Dispose;
  onOpened: () => void;
  isAppInputCaptured: () => boolean;
  onGlobalKeys: (callback: (event: KeySample) => void) => Dispose;
  isMobile: () => boolean;
  getEdge: () => "top" | "bottom" | "left" | "right";
  workingArea: () => { left: number; top: number; right: number; bottom: number };
  getIdentity: () => Promise<{ hostname?: string }>;
  isQlPinned: typeof isPinned;
  pinToQuickLaunch: typeof pinToQuickLaunch;
  unpinFromQuickLaunch: typeof unpinFromQuickLaunch;
  findPinByTarget: typeof findPinByTarget;
  isNarrowViewport: () => boolean;
  onItemHover: () => void;
  controlBounds: (
    id: string,
  ) => { left: number; top: number; right: number; bottom: number } | null;
  scheduleFrame: (callback: () => void) => Dispose;
  onStartMenuCloseRequest: (callback: () => void) => Dispose;
}
export function createStartMenu(dependencies: StartMenuDependencies) {
  const {
    desktopEnvironment,
    appsById,
    vfsList,
    vfsStat,
    desktopFolder,
    mkAlias,
    isSharedPath,
    appContextItems,
    glyphForEntry,
    openEntry,
    lockScreen,
    showLogOffDialog,
    openRunDialog,
    onMetaTap,
    onOpened,
    isAppInputCaptured,
    onGlobalKeys,
    isMobile,
    getEdge,
    workingArea,
    getIdentity,
    isQlPinned,
    pinToQuickLaunch,
    unpinFromQuickLaunch,
    findPinByTarget,
    isNarrowViewport,
    onItemHover,
    controlBounds,
    scheduleFrame: hostScheduleFrame,
    onStartMenuCloseRequest,
  } = dependencies;
  // Keyboard, hover and tray notification ports discard callback results.
  // Capture their desktop owner before a callback can close its own surface.
  function ownAction(run: (environment: UiEnvironment) => unknown): unknown {
    const environment = desktopEnvironment();
    const result = run(environment);
    if (result instanceof Promise) environment.retirement.own(result);
    return result;
  }

  function wireStartMenuKeyboard(
    items: StartMenuKeyboardRow[],
    onClose: () => void,
    opts: { onLeft?: () => void } = {},
  ): Dispose {
    if (!items.length) return () => {};
    let active = 0;
    const highlight = () => {
      items.forEach((item, index) => {
        item.setHighlighted(index === active);
      });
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
    ownAction(() =>
      Promise.resolve().then(() => {
        if (cancelled) return;
        unregister = desktopEnvironment().services.keyboard.push("start-menu", (event) => {
          if (event.kind !== "down") return;
          if (event.key === "Escape") {
            onClose();
            return true;
          }
          if (event.key === "ArrowDown") active = (active + 1) % items.length;
          else if (event.key === "ArrowUp") active = (active - 1 + items.length) % items.length;
          else if (event.key === "Home") active = 0;
          else if (event.key === "End") active = items.length - 1;
          else if (event.key === "ArrowRight" && items[active]?.expand) {
            const activeItem = items[active];
            activeItem?.expand?.();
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
          } else if (event.key.length === 1 && !event.meta && !event.ctrl && !event.alt) {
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
      }),
    );
    return () => {
      cancelled = true;
      unregister?.();
    };
  }

  /** Emitted each time the Start menu opens (the optional UI sound plays its click on it). */

  let disposed = false;
  const surfaces = new Set<StartMenuSurface>();
  const scheduled = new Set<Dispose>();
  const registrations = new Set<Dispose>();
  function schedule(install: (run: () => void) => Dispose, callback: () => void) {
    let cancel = () => {};
    const run = () => {
      scheduled.delete(cancel);
      if (!disposed) callback();
    };
    cancel = install(run);
    scheduled.add(cancel);
  }
  const scheduleFrame = (callback: () => void) => {
    schedule(hostScheduleFrame, callback);
  };
  function cancelScheduled() {
    const pending = [...scheduled];
    scheduled.clear();
    for (const cancel of pending) cancel();
  }
  const openState = signal(false);
  const startMenuOpen: ReadSignal<boolean> = computed(() => openState.get());
  let main: StartMenuSurface | null = null;
  const readMain = () => main;
  let mainKbOff: Dispose | null = null;
  let outsideOff: Dispose | null = null;
  let openToken = 0;
  // Bumped per showSubmenu call: the newest request wins, so two in-flight
  // opens (a touch tap fires hover AND click) can't both mount a surface.
  let submenuRequest = 0;
  // Depth the in-flight showSubmenu will mount at (-1 = none pending), so
  // closing that depth also cancels an open that hasn't mounted yet.
  let pendingSubmenuDepth = -1;
  const submenuStack: Array<{
    surface: StartMenuSurface;
    depth: number;
    row: Box;
    kbOff?: Dispose;
  }> = [];
  const submenuDepth = signal(0);
  const safeZones = new WeakMap<UiEnvironment, SafeZone>();
  function safeZone(): SafeZone {
    const environment = desktopEnvironment();
    let zone = safeZones.get(environment);
    if (!zone) {
      zone = new SafeZone(environment.services.scheduler);
      safeZones.set(environment, zone);
    }
    return zone;
  }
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
      placement === "right"
        ? anchor.right
        : placement === "left"
          ? anchor.left - width
          : anchor.left;
    let top =
      placement === "bottom"
        ? anchor.bottom
        : placement === "top"
          ? anchor.top - height
          : anchor.top;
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
  function positionQuickLaunchRoot(root: Box): Dispose {
    const generation = ++quickLaunchLayoutGeneration;
    quickLaunchRoot = root;
    const visibleInMenu = computed(
      () => startMenuOpen.get() && isMobile() && submenuDepth.get() === 0,
    );
    const left = signal<number | undefined>(undefined);
    const top = signal<number | undefined>(undefined);
    const width = signal<number | undefined>(undefined);
    root.own(
      effect(() => {
        const visible = visibleInMenu.get();
        const currentTop = visible ? top.get() : undefined;
        const currentLeft = visible ? left.get() : undefined;
        const currentWidth = visible ? width.get() : undefined;
        widgetKernel(root)
          .layout({
            position: visible ? "fixed" : undefined,
            top: visible && currentTop !== undefined ? px(currentTop) : undefined,
            left: visible && currentLeft !== undefined ? px(currentLeft) : undefined,
            width: visible && currentWidth !== undefined ? px(currentWidth) : undefined,
          })
          .flexWrap(visible ? "wrap" : "nowrap")
          .gap(visible ? 10 : 2)
          .p(visible ? 14 : 0)
          // Quick Launch's normal host reserves 6px on either side when it has
          // entries; retaining that baseline avoids clobbering its own effect
          // when the mobile menu closes.
          .padX(visible ? 16 : 6)
          .borderBottom(visible ? accentColor(0.25) : transparentColor(), visible ? 1 : 0)
          .background(visible ? accentColor(0.04) : transparentColor())
          .z(visible ? 110001 : 0);
      }),
    );
    root.bindVisible(computed(() => !isMobile() || visibleInMenu.get()));
    const refresh = () => {
      if (!visibleInMenu.get() || !quickLaunchSlot || !main) return;
      const rect = quickLaunchSlot.rect();
      // The menu slides in with a transform. Measure the slot relative to
      // the menu so its animated offset never moves the fixed launcher away.
      const menuRect = main.rect();
      left.set(rect.left - menuRect.left);
      top.set(rect.top - menuRect.top + (controlBounds("yore-taskbar")?.bottom ?? 0));
      width.set(rect.width);
    };
    refreshQuickLaunchLayout = refresh;
    root.onResize((sample) => {
      if (!visibleInMenu.get() || !quickLaunchSlot) return;
      // ResizeObserver reports the content box. The legacy slot reserved the
      // launcher's border-box, including its 1px bottom border.
      quickLaunchSlot.h(root.rect().height || sample.height);
      refresh();
    });
    clearQuickLaunchLayout = () => {
      quickLaunchSlot = null;
      left.set(undefined);
      top.set(undefined);
      width.set(undefined);
    };
    let disposed = false;
    return () => {
      if (disposed || quickLaunchRoot !== root || quickLaunchLayoutGeneration !== generation)
        return;
      disposed = true;
      clearQuickLaunchLayout();
      quickLaunchRoot = null;
      quickLaunchSlot = null;
      refreshQuickLaunchLayout = () => {};
      clearQuickLaunchLayout = () => {};
    };
  }

  function glyphWidget(spec: GlyphSpec | null | undefined, entry?: FileEntry): Icon {
    const size = isMobile() ? 22 : 16;
    const resolved = spec || "px-file";
    const glyph = new Icon(resolved, {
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

  function pinTargetForEntry(e: FileEntry | undefined) {
    if (
      !e?.type ||
      !new Set(["folder", "alias", "shortcut", "app", "wallpaper", "saver", "webpage", "wap"]).has(
        e.type,
      )
    )
      return null;
    return e.type === "alias" ? e.target || e.path : e.path;
  }

  async function addToDesktop(entry: FileEntry) {
    if (!entry.path) return;
    const desktop = desktopFolder();
    const label = entry.label || entry.name || "Item";
    try {
      const names = new Set(
        ((await vfsList(desktop)) as FileEntry[]).map((item) => item.name || item.label),
      );
      let name = label;
      for (let n = 2; names.has(name); n++) name = `${label} ${String(n)}`;
      await mkAlias(`${desktop}/${name}`, entry.path, {
        icon: fileIconForGlyph(glyphForEntry(entry)),
      });
    } catch (error) {
      console.error("[start-menu] Add to desktop failed:", error);
    }
  }

  function hasSubItems(entry: FileEntry) {
    const app = entry.appId ? appsById[entry.appId] : undefined;
    return !!app && typeof app.subItems === "function";
  }

  function hasStartMenuDroplets() {
    return Object.values(appsById).some((app) => (app?.category || app?.kind) === "droplet");
  }

  // Menus identify special folders by their symbol; Filer keeps the folder shape.
  function folderMenuIcon(entry: FileEntry | null): GlyphSpec {
    const glyph = entry ? glyphForEntry(entry) : null;
    return glyph && typeof glyph !== "string" && glyph.base === "px-folder" && glyph.inside
      ? glyph.inside
      : glyph || "px-folder";
  }

  async function folderShortcut(path: string, label: string): Promise<StartMenuItem> {
    const entry = (await vfsStat(path).catch(() => null)) as FileEntry | null;
    return {
      label,
      icon: folderMenuIcon(entry),
      submenuPath: path,
      openOnClick: true,
      activate: () => openEntry({ type: "folder", path }),
    };
  }

  async function buildItems(
    path: string,
    opts: { openOnClick?: boolean } = {},
  ): Promise<StartMenuItem[]> {
    const entries = (await vfsList(path)) as FileEntry[];
    entries.sort((a, b) => {
      const af = a.type === "folder" || hasSubItems(a);
      const bf = b.type === "folder" || hasSubItems(b);
      return af !== bf
        ? af
          ? -1
          : 1
        : (a.label || a.name || "").localeCompare(b.label || b.name || "");
    });
    const visibleEntries = entries.filter(
      (entry) => !entry.appId || appsById[entry.appId]?.startMenu !== false,
    );
    return visibleEntries.map((entry) => {
      if (entry.type === "folder")
        return {
          label: entry.label || entry.name,
          icon: folderMenuIcon(entry),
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
          submenuItems: async () => {
            const subItems = app.subItems;
            if (!subItems) throw new TypeError("App submenu provider is no longer available");
            return (await subItems.call(app)).map((item) => ({
              label: item.label,
              icon: (item.icon && glyphFromName(item.icon)) || glyph,
              activate: item.onClick,
            }));
          },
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
    if (pendingSubmenuDepth >= depth) {
      ++submenuRequest;
      pendingSubmenuDepth = -1;
    }
    while (submenuStack.length > depth) {
      const entry = submenuStack.pop();
      if (!entry) break;
      entry.kbOff?.();
      const mobile = isMobile();
      ownAction(() =>
        entry.surface
          .exit(
            mobile ? { translateX: percent(100) } : { opacity: 0, translateX: px(-6) },
            mobile ? 180 : 140,
          )
          .then(() => {
            entry.surface.dispose();
          }),
      );
    }
    submenuDepth.set(submenuStack.length);
    refreshQuickLaunchLayout();
    if (submenuStack.length === 0) safeZone().end();
  }

  function rootSlideTransform() {
    if (isMobile()) return { translateY: percent(-100) };
    switch (getEdge()) {
      case "top":
        return { translateY: percent(-100) };
      case "left":
        return { translateX: percent(-100) };
      case "right":
        return { translateX: percent(100) };
      default:
        return { translateY: percent(100) };
    }
  }

  function closeMenus() {
    ++openToken;
    cancelScheduled();
    safeZone().end();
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
      ownAction(() =>
        current.exit(rootSlideTransform(), 180).then(() => {
          current.dispose();
        }),
      );
  }

  function closeStartMenu() {
    closeMenus();
  }

  let startTrigger: Box | null = null;

  function wireOutside(surface: StartMenuSurface) {
    widgetKernel(surface).onOutsidePressEvent((event) => {
      const ids = new Set(event.targetWidgets);
      if (
        [startTrigger, quickLaunchRoot, main, ...submenuStack.map((entry) => entry.surface)].some(
          (widget) => widget !== null && ids.has(widget.id),
        )
      )
        return;
      if (isMenuTarget(widgetKernel(surface).requireEnvironment(), event.targetWidgets)) return;
      closeMenus();
    });
    return () => {};
  }

  async function showSubmenu(
    parent: Box,
    spec: StartMenuItem,
    depth: number,
    cursor?: { x: number; y: number },
  ) {
    const token = openToken;
    // Remove first: it cancels whatever was pending at this depth, then this
    // call becomes the pending one.
    removeSubmenusFromDepth(depth);
    const request = ++submenuRequest;
    pendingSubmenuDepth = depth;
    const items = spec.submenuPath
      ? await buildItems(spec.submenuPath, { openOnClick: spec.openOnClick })
      : spec.submenuItems
        ? await spec.submenuItems()
        : [];
    if (
      token !== openToken ||
      request !== submenuRequest ||
      main?.lifecycle !== "mounted" ||
      parent.lifecycle !== "mounted"
    )
      return;
    const mobile = isMobile();
    const narrow = !mobile && isNarrowViewport();
    const surface = new StartMenuSurface()
      .controlId(`yore-start-submenu-${String(depth)}`)
      .top(0)
      .left(0);
    const content = new Box()
      .flexCol()
      .minW(mobile ? 0 : 180)
      .maxW(mobile || narrow ? "100vw" : 240)
      .maxH(mobile ? "none" : "70vh")
      .background(windowColor())
      .border(accentColor(0.6))
      .shadow(accentColor(0.2), 2, 2, 0)
      .repeatingLinearGradient(0, [
        { color: transparentColor(), position: px(0) },
        { color: transparentColor(), position: px(1) },
        { color: accentColor(0.03), position: px(1) },
        { color: accentColor(0.03), position: px(2) },
      ])
      .scrollY();
    if (narrow) {
      surface.top("auto").right(0).bottom(0).w("auto");
      content.w("100%");
    }
    if (mobile) {
      surface
        .top(calculatedLength(px(40), "add", environmentLength("safe-area-inset-top")))
        .left(0)
        .right(0)
        .bottom(0)
        .w("100vw");
      content.w("100%").h("100%");
    }
    surface.child(content);
    surfaces.add(surface);
    surface.own(() => surfaces.delete(surface));
    surface.open(desktopEnvironment());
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
        .background(windowColor())
        .repeatingLinearGradient(0, [
          { color: transparentColor(), position: px(0) },
          { color: transparentColor(), position: px(1) },
          { color: accentColor(0.05), position: px(1) },
          { color: accentColor(0.05), position: px(2) },
        ])
        .borderBottom(accentColor(0.55))
        .foreground(accentColor(0.95))
        .weight(500)
        .letterSpacing(0.04)
        .cursor("pointer")
        .hover(new Style().background(accentColor(0.12)))
        .active(new Style().background(accentColor(0.18)))
        .child(
          new Box()
            .block()
            // Legacy ::before used content-box sizing: 8px content plus the
            // 2px left/bottom strokes yielded a 10px flex item.
            .w(10)
            .h(10)
            .borderLeft(accentColor(0.95), 2)
            .borderBottom(accentColor(0.95), 2)
            .rotate(45)
            .mR(4),
        )
        .child(new Text(spec.label || "Back").style("inline"))
        .onClick(() => {
          removeSubmenusFromDepth(depth);
        });
      content.child(back);
    }
    if (!items.length) {
      content.child(
        new Box().flexRow().items("center").p(8).child(new Text("(empty)").style("inline")),
      );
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
    if (mobile) surface.enter({ translateX: percent(100) }, 180);
    else if (narrow) surface.enter({ opacity: 0, translateX: px(-8) }, 120);
    else
      surface
        .left(placed.left)
        .top(placed.top)
        .enter({ opacity: 0, translateX: px(-8) }, 120);
    if (cursor && !mobile) {
      safeZone().begin({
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
    if (token !== openToken || request !== submenuRequest || readMain()?.lifecycle !== "mounted") {
      surface.dispose();
      return;
    }
    pendingSubmenuDepth = -1;
    const off = wireStartMenuKeyboard(
      rowList,
      () => {
        removeSubmenusFromDepth(depth);
      },
      {
        onLeft: () => {
          removeSubmenusFromDepth(depth);
        },
      },
    );
    submenuStack.push({ surface, depth, row: parent, kbOff: off });
    submenuDepth.set(submenuStack.length);
  }

  function buildRow(
    item: StartMenuItem,
    ownerDepth: number,
  ): { row: Box; kb: StartMenuKeyboardRow | null } {
    if (item.separator)
      return {
        row: new Box().flexNone().h(1).marginX(8).marginY(4).background(accentColor(0.5)),
        kb: null,
      };
    const mobile = isMobile();
    const highlighted = signal(false);
    const folder = !!(item.submenuPath || item.submenuItems);
    const row = new Box()
      .controlId(
        `start-menu-entry-${String(item.vfsEntry?.path || item.submenuPath || item.label)}`,
      )
      .flexRow()
      .items("center")
      .gap(mobile ? 12 : 10)
      .minH(mobile ? 44 : 24)
      .padX(mobile ? 16 : 12)
      .padY(mobile ? 8 : 4)
      .size(mobile ? 17 : 15)
      .lineHeight("16px")
      .foreground(foregroundColor(0.85))
      .cursor("pointer")
      .bindSelected(highlighted)
      .selectedStyle(new Style().background(accentColor(0.1)))
      .hover(new Style().background(accentColor(0.1)))
      .child(glyphWidget(item.icon, item.vfsEntry));
    const label = new Text(item.label || "").style("inline").ellipsis().grow();
    if (mobile) label.flexRow().items("center");
    row.child(label);
    if (folder)
      row.child(
        new Text("▸")
          .style("inline")
          .flexNone()
          .size(mobile ? 18 : 11)
          .foreground(foregroundColor(0.55)),
      );
    row.onHoverChange((hovered, sample) => {
      if (isMobile()) return;
      if (!hovered) {
        safeZone().cancelPending();
        return;
      }
      onItemHover();
      if (folder)
        safeZone().open(sample.x, sample.y, () => {
          ownAction(() => showSubmenu(row, item, ownerDepth, { x: sample.x, y: sample.y }));
        });
      else
        safeZone().open(sample.x, sample.y, () => {
          removeSubmenusFromDepth(ownerDepth);
        });
    });
    row.onClick((event) => {
      ownAction(() => {
        event.consume();
        // A finger (or Pencil) can't hover a folder open, so a TAP drills in — on the phone
        // menu and on a tablet's desktop menu alike. Keyed on this event's pointer,
        // not the device: a mouse click on a touch laptop still activates.
        if (
          folder &&
          (isMobile() || event.pointerType === "touch" || event.pointerType === "pen")
        ) {
          // Already open for this row (a hover-capable Pencil, or the hover half
          // of this same tap) — leave it rather than tearing it down to remount.
          if (submenuStack[ownerDepth]?.row !== row)
            return showSubmenu(row, item, ownerDepth, event);
        } else if (item.activate) {
          closeMenus();
          return item.activate();
        } else if (folder) return showSubmenu(row, item, ownerDepth, event);
        return;
      });
    });
    const pinEntry = item.vfsEntry;
    const target = pinTargetForEntry(pinEntry);
    // The app's own right-click verbs (manifest `contextItems`) follow the shortcuts.
    const appItems = appContextItems(pinEntry?.appId);
    if (pinEntry && (target || appItems.length))
      row.onRightClick((event) => {
        ownAction((environment) => {
          return (target ? isQlPinned(target) : Promise.resolve(false)).then((pinned) => {
            if (disposed || environment.disposed) return;
            const menu = new Menu();
            if (target)
              menu.add(
                new Menu(pinned ? "Remove from quick launch" : "Add to quick launch").onClick(
                  () => {
                    return (async () => {
                      if (pinned) {
                        const pin = await findPinByTarget(target);
                        if (pin) return unpinFromQuickLaunch(pin);
                      } else {
                        return pinToQuickLaunch({
                          name: pinEntry.label || pinEntry.name,
                          target,
                          icon: pinEntry.icon || null,
                        });
                      }
                    })();
                  },
                ),
              );
            if (target)
              menu.add(
                new Menu("Add to desktop").onClick(() => {
                  return addToDesktop(pinEntry);
                }),
              );
            if (target && appItems.length) menu.add(new Menu().separator());
            for (const extra of appItems)
              menu.add(
                new Menu(extra.label).icon(extra.icon ?? null).onClick(() => {
                  closeMenus();
                  return extra.action();
                }),
              );
            openContextMenu(event.x, event.y, menu, environment);
          });
        });
      });
    const kb: StartMenuKeyboardRow = {
      row,
      label: item.label,
      setHighlighted: (value: boolean) => {
        highlighted.set(value);
      },
      activate: () => {
        ownAction(() => {
          if (folder && !item.activate) return showSubmenu(row, item, ownerDepth);
          if (item.activate) {
            closeMenus();
            return item.activate();
          }
          return;
        });
      },
      expand: folder
        ? () => {
            ownAction(() => showSubmenu(row, item, ownerDepth));
          }
        : undefined,
    };
    return { row, kb };
  }

  async function toggleStartMenu() {
    if (disposed) return;
    if (openState.get()) {
      closeMenus();
      return;
    }
    const token = ++openToken;
    const items = await buildItems("/Apps", { openOnClick: true });
    if (token !== openToken) return;
    if (hasStartMenuDroplets()) items.push(await folderShortcut(dropletsDir(), "Droplets"));
    if (items.length) items.push({ separator: true });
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
    const hostname = (await getIdentity()).hostname || "";
    if (token !== openToken) return;
    const mobile = isMobile();
    const narrow = !mobile && isNarrowViewport();
    const surface = new StartMenuSurface()
      .controlId("yore-start-menu")
      .top(0)
      .left(0)
      .minW(mobile ? 0 : 224)
      .maxW(mobile || narrow ? "100vw" : 304)
      .maxH(
        mobile
          ? "none"
          : narrow
            ? calculatedLength(viewportHeight(100), "subtract", px(28))
            : "70vh",
      )
      .flexRow()
      .items("stretch")
      .background(windowColor())
      .border(accentColor(0.6))
      .shadow(accentColor(0.2), 2, 2, 0);
    if (mobile)
      surface
        .top(calculatedLength(px(40), "add", environmentLength("safe-area-inset-top")))
        .left(0)
        .right(0)
        .bottom(0)
        .w("100vw");
    else if (narrow) surface.left(0).right(0).w("auto");
    const content = new Box().flexRow().items("stretch").growAuto();
    if (mobile) content.w("100%").h("100%");
    if (narrow) content.w("100%");
    content.child(
      new Box()
        .relative()
        .w(24)
        .flexNone()
        .background(accentColor(0.9))
        .borderRight(accentColor(0.35))
        .overflow("hidden")
        .child(
          new Text("YoreOS")
            .style("inline")
            .absolute()
            .left(percent(50))
            .bottom(12)
            .translate(em(0.5), 0)
            .rotate(-90)
            .transformOrigin("left", "bottom")
            .nowrap()
            .weight(700)
            .size(18)
            .letterSpacing(0.18)
            .foreground(windowColor()),
        )
        .child(
          new Text(hostname)
            .style("inline")
            .absolute()
            .right(percent(50))
            .top(12)
            .translate(em(-0.5), 0)
            .rotate(-90)
            .transformOrigin("right", "top")
            .nowrap()
            .technicalFont()
            .size(13)
            .letterSpacing(0.1)
            .foreground(windowColor())
            .opacity(0.7),
        ),
    );
    const list = new Box()
      .flexCol()
      .growAuto()
      .minW(0)
      .repeatingLinearGradient(0, [
        { color: transparentColor(), position: px(0) },
        { color: transparentColor(), position: px(1) },
        { color: accentColor(0.03), position: px(1) },
        { color: accentColor(0.03), position: px(2) },
      ])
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
    surfaces.add(surface);
    surface.own(() => surfaces.delete(surface));
    surface.open(desktopEnvironment());
    main = surface;
    openState.set(true);
    onOpened();
    const placeMainSurface = () => {
      if (mobile) return;
      const r = controlBounds("yore-start-button");
      if (!r) return;
      const bar = controlBounds("yore-taskbar") || r;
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
    scheduleFrame(() => {
      if (token === openToken && main === surface && surface.lifecycle === "mounted")
        placeMainSurface();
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
    surface.enter(rootSlideTransform(), 180);
  }

  function initStartMenu(trigger: Box): Dispose {
    startTrigger = trigger;
    const toggle = () => {
      ownAction(toggleStartMenu);
    };
    const close = () => {
      closeStartMenu();
    };
    const offMeta = onMetaTap(toggle);
    const offClose = onStartMenuCloseRequest(close);
    const offKeys = onGlobalKeys((event) => {
      if (
        event.kind !== "down" ||
        event.key !== "Escape" ||
        !event.ctrl ||
        event.meta ||
        event.alt ||
        event.shift
      )
        return;
      if (event.inText) return;
      if (isAppInputCaptured()) return;
      event.preventDefault();
      toggle();
    });
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      registrations.delete(release);
      if (startTrigger === trigger) startTrigger = null;
      ++openToken;
      const failures: unknown[] = [];
      for (const cleanup of [offMeta, offClose, offKeys, closeMenus]) {
        try {
          cleanup();
        } catch (error) {
          failures.push(error);
        }
      }
      if (failures.length) throw new AggregateError(failures, "Start menu trigger cleanup failed");
    };
    registrations.add(release);
    return release;
  }

  return {
    startMenuOpen,
    closeStartMenu,
    toggleStartMenu,
    initStartMenu,
    positionQuickLaunchRoot,
    dispose(this: void) {
      if (disposed) return;
      disposed = true;
      // Invalidate before invoking any user/renderer cleanup, and keep releasing
      // sibling roots even when one of those cleanups throws.
      ++openToken;
      ++submenuRequest;
      const failures: unknown[] = [];
      const cleanup = (release: Dispose) => {
        try {
          release();
        } catch (error) {
          failures.push(error);
        }
      };
      for (const release of Array.from(registrations)) cleanup(release);
      registrations.clear();
      cleanup(cancelScheduled);
      cleanup(() => {
        safeZone().end();
      });
      for (const entry of submenuStack.splice(0)) if (entry.kbOff) cleanup(entry.kbOff);
      if (mainKbOff) cleanup(mainKbOff);
      if (outsideOff) cleanup(outsideOff);
      mainKbOff = outsideOff = null;
      main = null;
      openState.set(false);
      submenuDepth.set(0);
      cleanup(clearQuickLaunchLayout);
      for (const surface of Array.from(surfaces))
        cleanup(() => {
          surface.dispose();
        });
      surfaces.clear();
      if (failures.length) throw new AggregateError(failures, "Start menu disposal failed");
    },
  };
}
