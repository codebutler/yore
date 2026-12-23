import { calculatedLength, environmentLength } from "../../sdk/gui/toolkit.ts";
// The existing task buttons and mobile switcher, owned by one desktop.
import type { AppLaunch } from "../../sdk/system/apps/internal/launching.ts";
import { publishWindowAnchor } from "../../sdk/system/windows/internal/minimize-anchors.ts";
import { familyActive } from "../../sdk/system/windows/internal/owned-windows.ts";
import { taskbarButton } from "./keyboard-button.ts";
import type {
  isPinned,
  pinToQuickLaunch,
  unpinFromQuickLaunch,
  findPinByTarget,
} from "./quick-launch.ts";
import type { attachPreview } from "./task-preview.ts";
import {
  Button,
  Icon,
  Box,
  computed,
  effect,
  accentColor,
  foregroundColor as fg,
  percent,
  px,
  prefersReducedMotion,
  Surface,
  untrack,
  transparentColor,
  windowColor,
  each,
  Box as IconStroke,
  signal,
  Menu,
  Style,
  Text,
} from "../../sdk/gui/toolkit.ts";
import { bindWidget } from "../../sdk/gui/reactive.ts";
import type { Signal, Window } from "../../sdk/gui/toolkit.ts";
import { isTaskbarLead, taskButtonControlId, taskButtonIdentity } from "./window-identity.ts";
import { onCleanup, type ReadSignal } from "../../sdk/std/signal.ts";
import type { UiEnvironment } from "../../sdk/platform/ui-environment.ts";
import type { Dispose } from "../../sdk/std/signal.ts";
import type { GlyphSpec } from "../../sdk/platform/renderer/glyph-contract.ts";
import { glyphFromName } from "../../sdk/system/icons/policy.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import { widgetKernel } from "../../sdk/gui/internal/widget-kernel-access.ts";
import { Z_LAYERS } from "../../sdk/platform/z-bands.ts";
import { MOBILE_TASKBAR_HEIGHT } from "./surface.ts";
import { closeOtherTaskbarOverlays, registerTaskbarOverlay } from "./overlay-coordinator.ts";
/** One place on the taskbar: a window's, or an app's that is starting, which
 *  its first window then takes over as it stands. */
type TaskModel = {
  identity: string;
  readonly win: Signal<Window | null>;
  /** The app's id, while it is starting. */
  readonly launch: string | null;
  readonly title: Signal<string>;
  readonly glyph: Signal<GlyphSpec | null>;
  readonly pressed: Signal<boolean>;
  readonly minimized: Signal<boolean>;
  readonly attention: Signal<boolean>;
  readonly presence: Signal<boolean>;
  readonly expanded: Signal<boolean>;
  wanted: boolean;
  leaving: boolean;
  leaveTimer: ReturnType<typeof setTimeout> | null;
  enterFrame: Dispose | null;
  button: Box | null;
};

/** How long a button takes to come and go, and to take on another look. */
const MOVE_MS = 180;
const LOOK_MS = 140;
/** Half a pulse of the icon of an app that is starting. */
const PULSE_MS = 600;

/** A button's icon. */
const BUTTON_GLYPH = {
  box: 14,
  icon: 14,
  overlay: 8,
  overlayOffset: -2,
  badge: 5,
  accent: 1,
} as const;

export interface TaskButtonsDependencies {
  desktopEnvironment: () => UiEnvironment;
  appsById: Record<string, { label?: string; icon?: string } | undefined>;
  listSemanticWindows: () => Window[];
  onWindowsChanged: (callback: () => void) => Dispose;
  isDesktopSwitching: () => boolean;
  closeWindow: (win: Window) => unknown;
  minimizeWindow: (win: Window) => unknown;
  restoreWindow: (win: Window) => unknown;
  toggleMaximize: (win: Window) => unknown;
  appPath: (id: string) => string | null;
  glyphForApp: (id: string) => GlyphSpec | null;
  isMobile: () => boolean;
  isQlPinned: typeof isPinned;
  pinToQuickLaunch: typeof pinToQuickLaunch;
  unpinFromQuickLaunch: typeof unpinFromQuickLaunch;
  findPinByTarget: typeof findPinByTarget;
  attachPreview: typeof attachPreview;
  canPreview: () => boolean;
  isVertical: (edge: string) => boolean;
  taskbarEdge: ReadSignal<"top" | "bottom" | "left" | "right">;
  toggleShowDesktop: () => void;
  viewport: () => { width: number; height: number };
  onWindowResize: (callback: () => void) => Dispose;
  scheduleFrame: (callback: () => void) => Dispose;
  /** The apps that are starting: each has a button before it has a window. */
  launching: ReadSignal<readonly AppLaunch[]>;
}
export function createTaskButtons(dependencies: TaskButtonsDependencies): Box {
  const {
    desktopEnvironment,
    appsById,
    listSemanticWindows,
    onWindowsChanged,
    isDesktopSwitching,
    closeWindow,
    minimizeWindow,
    restoreWindow,
    toggleMaximize,
    appPath,
    glyphForApp,
    isMobile,
    isQlPinned,
    pinToQuickLaunch,
    unpinFromQuickLaunch,
    findPinByTarget,
    attachPreview,
    canPreview,
    isVertical,
    taskbarEdge,
    toggleShowDesktop,
    viewport,
    onWindowResize,
    scheduleFrame,
    launching,
  } = dependencies;

  class SwitcherSurface extends Surface {
    constructor() {
      super({ shadow: false });
      this.fixed().z(Z_LAYERS.taskbar - 1);
    }
  }
  function titleFor(win: Window) {
    return win.taskLabel() || win.label() || win.name() || "Window";
  }

  function glyphForWindow(win: Window): GlyphSpec | null {
    const iconImg = windowSystem(win).iconImage();
    if (iconImg) return { avatarImg: iconImg };
    const pixels = windowSystem(win).iconPixels();
    if (pixels) return { pixels };
    const icon = win.icon();
    return (icon && glyphFromName(icon)) || glyphForApp(win.app() ?? "");
  }

  function openContextMenu(x: number, y: number, menu: Menu) {
    const environment = desktopEnvironment();
    environment.retirement.own(
      import("../../sdk/gui/menu.ts").then((m) => m.openContextMenu(x, y, menu, environment)),
    );
  }

  async function openButtonContextMenu(x: number, y: number, win: Window) {
    const state = windowSystem(win).frameState();
    const minimized = state.minimized;
    const maximized = state.maximized;
    const active = state.active;
    const appId = win.app();
    const pinTarget = appId ? appPath(appId) : null;
    const pinned = pinTarget ? await isQlPinned(pinTarget) : false;
    const menu = new Menu().replaceItems([
      new Menu("Restore")
        .enabled(!(active && !minimized && !maximized))
        .onClick(() => void (minimized ? restoreWindow(win) : win.activate())),
      new Menu("Minimize")
        .enabled(win.canMinimize() && !minimized)
        .onClick(() => void minimizeWindow(win)),
      new Menu(maximized ? "Unmaximize" : "Maximize")
        .enabled(win.canMaximize())
        .onClick(() => void toggleMaximize(win)),
    ]);
    if (pinTarget) {
      menu.add(new Menu().separator());
      menu.add(
        new Menu(pinned ? "Unpin from Taskbar" : "Pin to Taskbar").onClick(async () => {
          if (pinned) {
            const pinPath = await findPinByTarget(pinTarget);
            if (pinPath) await unpinFromQuickLaunch(pinPath);
          } else if (appId) {
            const entry = appsById[appId];
            await pinToQuickLaunch({
              name: entry?.label || appId,
              target: pinTarget,
              icon: entry?.icon ? glyphFromName(entry.icon) : null,
            });
          }
        }),
      );
    }
    menu.add(new Menu().separator());
    menu.add(new Menu("Close").enabled(win.canClose()).onClick(() => void closeWindow(win)));
    openContextMenu(x, y, menu);
  }

  function clickButton(win: Window) {
    const state = windowSystem(win).frameState();
    if (state.minimized) restoreWindow(win);
    else if (familyActive(win, listSemanticWindows())) minimizeWindow(win);
    else win.activate();
  }

  function collapseDrawerRow(row: Box, onCollapsed: () => void): void {
    row
      .motion(["opacity", "height", "minHeight", "padding", "borderBottom"], 180)
      .opacity(0)
      .h(0)
      .minH(0)
      .padT(0)
      .padB(0)
      .borderBottom(accentColor(0.2), 0);
    if (prefersReducedMotion(desktopEnvironment())) onCollapsed();
    else setTimeout(onCollapsed, 180);
  }

  function makeModel(identity: string, win: Window | null, launch: AppLaunch | null): TaskModel {
    return {
      identity,
      win: signal(win),
      launch: launch?.id ?? null,
      title: signal(win ? titleFor(win) : (launch?.label ?? "")),
      glyph: signal(win ? glyphForWindow(win) : glyphForApp(launch?.id ?? "")),
      pressed: signal(false),
      minimized: signal(false),
      attention: signal(false),
      presence: signal(true),
      expanded: signal(isDesktopSwitching()),
      wanted: true,
      leaving: false,
      leaveTimer: null,
      enterFrame: null,
      button: null,
    };
  }

  function updateModel(model: TaskModel, win: Window) {
    model.title.set(titleFor(win));
    model.glyph.set(glyphForWindow(win));
    const state = windowSystem(win).frameState();
    model.pressed.set(!state.minimized && familyActive(win, listSemanticWindows()));
    model.minimized.set(state.minimized);
    model.attention.set(win.attention());
  }

  /** The icon of an app that is starting pulses, by steps of its opacity, so
   *  that it comes to rest from wherever it is when the window is there. */
  function pulseUntilShown(icon: Icon, model: TaskModel) {
    icon.own(
      effect(() => {
        if (model.win.get() || prefersReducedMotion(desktopEnvironment())) {
          icon.motion(["opacity"], LOOK_MS, "ease-out").opacity(1);
          return;
        }
        let dim = true;
        const step = () => {
          icon.motion(["opacity"], PULSE_MS, "ease-in-out").opacity(dim ? 0.5 : 1);
          dim = !dim;
          timer = setTimeout(step, PULSE_MS);
        };
        let timer = setTimeout(step, MOVE_MS);
        onCleanup(() => {
          clearTimeout(timer);
        });
      }),
    );
  }

  /** What a button does once it stands for a window. */
  function attachWindow(button: Box, model: TaskModel, win: Window) {
    // A program retitling its window, or giving it a new icon, reaches its
    // button at once: the Window's title and icon getters are reactive.
    button.own(
      effect(() => {
        model.title.set(titleFor(win));
        model.glyph.set(glyphForWindow(win));
      }),
    );
    if (!canPreview()) button.bindTooltip(model.title);
    button
      .cursor("pointer")
      .controlId(taskButtonControlId(win))
      .reorderItem(model.identity)
      .bindPressed(model.pressed)
      .selectedStyle(new Style().background(accentColor(0.18)))
      .hover(new Style().background(accentColor(0.08)))
      .active(new Style().background(accentColor(0.18)));
    button.onClick(() => {
      clickButton(win);
    });
    taskbarButton(button, () => {
      clickButton(win);
    });
    button.onRightClick((e) => {
      void openButtonContextMenu(e.x, e.y, win);
      // Same sequence race as tray icons: the bar's menu opens on the bubble
      // and replaces this button's menu unless the click stops here.
      return { type: "consume" };
    });
    if (canPreview()) attachPreview(button, () => win);
    // The window minimizes to (and restores from) this button.
    button.own(publishWindowAnchor(win, button));
  }

  /** The button of a window, or of an app that is starting: the same one, so
   *  that the window finds its place, width and icon already there. */
  function makeTaskButton(model: TaskModel, narrowViewport: Signal<boolean>): Box {
    const title = new Text()
      .style("inline")
      .bindText(model.title)
      .ellipsis()
      .grow()
      .minW(0)
      .uppercase();
    const glyph = new Icon(model.glyph.get(), BUTTON_GLYPH).foreground(accentColor(0.95));
    glyph.own(
      effect(() => {
        glyph.spec(model.glyph.get());
      }),
    );
    const button = new Box()
      .relative()
      .flexRow()
      .items("center")
      .gap(6)
      .padY(2)
      .minW(0)
      .wFull()
      .hFull()
      .background(transparentColor())
      .repeatingLinearGradient(0, [
        { color: transparentColor(), position: px(0) },
        { color: transparentColor(), position: px(1) },
        { color: accentColor(0.04), position: px(1) },
        { color: accentColor(0.04), position: px(2) },
      ])
      .overflow("hidden")
      .pulseColors(accentColor(0.1), accentColor(0.4), 1400)
      .bindBackgroundPulse(model.attention)
      .bindOpacity(computed(() => (model.win.get() && !model.minimized.get() ? 1 : 0.7)))
      .child(glyph)
      .child(title)
      .motion(["opacity", "border", "background"], LOOK_MS, "ease-out");
    button.own(
      effect(() => {
        const vertical = isVertical(taskbarEdge.get());
        const narrow = narrowViewport.get();
        button
          .minH(vertical ? 24 : 0)
          .padX(narrow && !vertical ? 4 : 8)
          .border(
            accentColor(
              !model.win.get()
                ? 0
                : model.attention.get()
                  ? 0.85
                  : model.pressed.get()
                    ? 0.6
                    : 0.35,
            ),
          );
      }),
    );
    button.own(
      effect(() => {
        const label = model.title.get();
        button.ariaLabel(model.win.get() ? label : `${label} is starting`);
      }),
    );
    button.own(
      effect(() => {
        const win = model.win.get();
        if (win)
          untrack(() => {
            attachWindow(button, model, win);
          });
      }),
    );
    const slot = new Box().relative().overflow("hidden").child(button);
    if (!untrack(() => model.win.get())) {
      pulseUntilShown(glyph, model);
      // A dashed line does not turn into a whole one: it fades out over it.
      slot.child(
        new Box()
          .absolute()
          .inset(0)
          .noPointer()
          .border(accentColor(0.35), 1, "dashed")
          .bindOpacity(computed(() => (model.win.get() ? 0 : 1)))
          .motion(["opacity"], LOOK_MS, "ease-out"),
      );
    }
    // Workspace switches remount these slots under the cube overlay. Motion
    // here would capture a collapsed bar and then grow it after the spin.
    const snap = isDesktopSwitching() || model.expanded.get();
    if (!snap) slot.motion(["maxWidth", "opacity"], MOVE_MS, "ease-out");
    slot.own(
      effect(() => {
        const vertical = isVertical(taskbarEdge.get());
        const expanded = model.expanded.get();
        slot
          .minW(expanded && narrowViewport.get() && !vertical ? 50 : 0)
          .flex(vertical ? "0 0 auto" : "1 1 0")
          .maxW(expanded ? (vertical ? "none" : narrowViewport.get() ? 100 : 160) : 0)
          .opacity(expanded ? 1 : 0);
      }),
    );
    if (snap) {
      model.expanded.set(true);
    } else {
      model.enterFrame = scheduleFrame(() => {
        model.enterFrame = null;
        if (model.wanted) model.expanded.set(true);
      });
    }
    slot.own(() => {
      model.enterFrame?.();
      if (model.leaveTimer !== null) clearTimeout(model.leaveTimer);
      model.enterFrame = null;
      model.leaveTimer = null;
    });
    return slot;
  }

  function activeWindow(wins: Window[]) {
    return (
      wins.find((w) => {
        const state = windowSystem(w).frameState();
        return state.active && !state.minimized;
      }) ||
      wins.find((w) => !windowSystem(w).frameState().minimized) ||
      null
    );
  }

  function createRoot(): Box {
    const narrowViewport = signal(viewport().width <= 640);
    const mobile = isMobile();
    const root = new Box()
      .controlId("yore-tasks")
      .flexRow()
      .items("stretch")
      .minW(0)
      .growAuto()
      .gap(2)
      .p(mobile ? 0 : 2)
      .overflow("hidden");
    root.own(
      effect(() =>
        widgetKernel(root).layout({ mode: isVertical(taskbarEdge.get()) ? "column" : "row" }),
      ),
    );
    const taskModels = new Map<string, TaskModel>();
    /** The places of the apps that are starting, a window's since or not. */
    const launches = new Map<AppLaunch, TaskModel>();
    let launchCount = 0;
    const order = signal<string[]>([]);
    const version = signal(0);
    const mobileState = signal(mobile);
    const drawerOpen = signal(false);
    const orderedModels = computed(() => {
      version.get();
      const live = [...taskModels.values()].filter((model) => model.presence.get());
      const byId = new Map(live.map((model) => [model.identity, model]));
      return order
        .get()
        .map((id) => byId.get(id))
        .filter((model): model is TaskModel => !!model);
    });
    const taskItems = computed((): readonly TaskModel[] => (mobile ? [] : orderedModels.get()));
    const taskStrip = bindWidget(() => {
      const edge = taskbarEdge.get();
      const strip = new Box()
        .flexRow()
        .items("stretch")
        .gap(2)
        .minW(0)
        .grow()
        .bindVisible(computed(() => !mobileState.get()))
        .reorderable({
          axis: isVertical(edge) ? "y" : "x",
          mime: "application/x-yore-task-reorder",
        })
        .onItemReorder(({ item: source, target, after }) => {
          const ids = order.get().slice();
          const from = ids.indexOf(source);
          if (from < 0) return;
          const [item] = ids.splice(from, 1);
          if (item === undefined) return;
          const at = ids.indexOf(target);
          if (at < 0) return;
          ids.splice(at + (after ? 1 : 0), 0, item);
          order.set(ids);
        });
      strip.own(
        effect(() =>
          widgetKernel(strip).layout({ mode: isVertical(taskbarEdge.get()) ? "column" : "row" }),
        ),
      );
      each(
        taskItems,
        (model) => {
          const button = makeTaskButton(model, narrowViewport);
          model.button = button;
          return button;
        },
        strip,
      );
      return strip;
    })
      .flexRow()
      .items("stretch")
      .minW(0)
      .grow()
      .bindVisible(computed(() => !mobileState.get()));
    taskStrip.own(
      effect(() =>
        widgetKernel(taskStrip).layout({ mode: isVertical(taskbarEdge.get()) ? "column" : "row" }),
      ),
    );
    root.child(taskStrip);
    const switcherLabel = signal("—");
    const switcherGlyph = signal<GlyphSpec | null>(null);
    const switcherCount = signal(0);
    const switcherHasAnyWindow = signal(false);
    const switcherHasWindow = signal(false);
    const switcherCloseLabel = signal("Close window");
    let switcherActive: Window | null = null;
    const switcher = new Box()
      .controlId("yore-task-switcher")
      .flexRow()
      .items("center")
      .gap(6)
      .minW(0)
      .growAuto()
      .h("100%")
      .padL(10)
      .cursor("pointer")
      .bindSelected(drawerOpen)
      .selectedStyle(new Style().background(accentColor(0.18)))
      .bindVisible(computed(() => mobileState.get() && switcherHasAnyWindow.get()));
    switcher.own(effect(() => widgetKernel(switcher).semantics({ pressed: drawerOpen.get() })));
    const switcherIcon = new Icon(switcherGlyph.get(), {
      box: 14,
      icon: 14,
      overlay: 8,
      overlayOffset: -2,
      badge: 5,
      accent: 1,
    })
      .flexNone()
      .inheritForeground()
      .bindVisible(switcherHasWindow);
    switcherIcon.own(effect(() => switcherIcon.spec(switcherGlyph.get())));
    const switcherBadge = new Box()
      .controlId("yore-task-switcher-badge")
      .inlineFlex()
      .flexNone()
      .items("center")
      .justify("center")
      .gap(2)
      .padX(5)
      .padY(1)
      .border(accentColor(0.45))
      .background(accentColor(0.1))
      .foreground(accentColor(0.95))
      .size(12)
      .lineHeight(1.1)
      .child(
        new Text()
          .style("inline")
          .bindText(
            computed(() => (switcherHasWindow.get() ? `${String(switcherCount.get())} ▾` : "▾")),
          )
          .nowrap(),
      );
    const switcherClose = new Button()
      .type("button")
      .relative()
      .flexNone()
      .minW(0)
      .minH(0)
      .p(0)
      .w(38)
      .h("100%")
      .borderLeft(accentColor(0.2))
      .inlineFlex()
      .items("center")
      .justify("center")
      .foreground(fg(0.85))
      .noDrag()
      .ariaLabel("Close window")
      .bindVisible(switcherHasWindow)
      .children([
        new IconStroke()
          .absolute()
          .top("50%")
          .left("50%")
          .w(12)
          .h(1.5)
          .background(fg(0.85))
          .translate(percent(-50), percent(-50))
          .rotate(45),
        new IconStroke()
          .absolute()
          .top("50%")
          .left("50%")
          .w(12)
          .h(1.5)
          .background(fg(0.85))
          .translate(percent(-50), percent(-50))
          .rotate(-45),
      ])
      .onClick((event) => {
        event.consume();
        if (switcherActive) closeWindow(switcherActive);
      });
    switcherClose.own(effect(() => switcherClose.ariaLabel(switcherCloseLabel.get())));
    const switcherTitle = new Text()
      .style("inline")
      .growAuto()
      .minW(0)
      .uppercase()
      .bindText(switcherLabel)
      .ellipsis()
      .bindForeground(computed(() => (switcherHasWindow.get() ? fg(0.85) : fg(0.6))));
    switcher.child(switcherIcon).child(switcherTitle).child(switcherBadge).child(switcherClose);
    root.child(switcher);

    let drawer: {
      surface: SwitcherSurface;
      items: Signal<TaskModel[]>;
      disposeBindings: () => void;
    } | null = null;
    const closeDrawer = () => {
      if (!drawerOpen.get()) return;
      drawerOpen.set(false);
      const current = drawer;
      drawer = null;
      if (current) {
        current.disposeBindings();
        void current.surface.exit({ opacity: 0, translateY: px(-4) }, 140).then(() => {
          current.surface.dispose();
        });
      }
    };
    const renderDrawer = (wins: Window[]) => {
      if (!drawer) return;
      if (!wins.length && drawerOpen.get()) {
        closeDrawer();
        return;
      }
      const models = wins
        .map((win) => taskModels.get(taskButtonIdentity(win)))
        .filter((model): model is TaskModel => !!model);
      drawer.items.set(models);
    };
    const openDrawer = () => {
      if (drawerOpen.get()) {
        closeDrawer();
        return;
      }
      const environment = desktopEnvironment();
      closeOtherTaskbarOverlays(environment, "switcher");
      const surface = new SwitcherSurface()
        .controlId("yore-switcher-drawer")
        .top(
          calculatedLength(
            px(MOBILE_TASKBAR_HEIGHT),
            "add",
            environmentLength("safe-area-inset-top"),
          ),
        )
        .left(0)
        .right(0)
        .bottom(0)
        .maxH("none");
      const content = new Box()
        .flexCol()
        .h("100%")
        .padBSafeArea(16)
        .background(windowColor())
        .borderBottom(accentColor(0.55))
        .repeatingLinearGradient(0, [
          { color: transparentColor(), position: px(0) },
          { color: transparentColor(), position: px(1) },
          { color: accentColor(0.05), position: px(1) },
          { color: accentColor(0.05), position: px(2) },
        ])
        .scrollY();
      const items = signal<TaskModel[]>(
        listSemanticWindows()
          .filter(isTaskbarLead)
          .map((win) => taskModels.get(taskButtonIdentity(win)))
          .filter((model): model is TaskModel => !!model),
      );
      const showDesktop = new Box()
        .flexRow()
        .items("center")
        .gap(8)
        .minH(56)
        .padX(18)
        .size(16)
        .borderBottom(accentColor(0.2))
        .cursor("pointer")
        .hover(new Style().background(accentColor(0.12)))
        .child(new Icon("show-desktop").w(18).h(18).flexNone())
        .child(new Text("Show desktop").style("inline"))
        .onClick(() => {
          toggleShowDesktop();
          closeDrawer();
        });
      const rows = each(
        items,
        (model) => {
          const win = model.win.get();
          if (!win) return new Box();
          const row = new Box()
            .flexRow()
            .items("center")
            .gap(8)
            .minH(56)
            .padL(18)
            .padR(10)
            .size(16)
            .borderBottom(accentColor(0.2))
            .overflow("hidden")
            .cursor("pointer")
            .bindSelected(model.pressed)
            .selectedStyle(new Style().background(accentColor(0.12)))
            .active(new Style().background(accentColor(0.18)))
            .onClick(() => {
              if (windowSystem(win).frameState().minimized) restoreWindow(win);
              else win.activate();
              closeDrawer();
            });
          const icon = new Icon(model.glyph.get(), {
            box: 18,
            icon: 16,
            overlay: 9,
            overlayOffset: -3,
            badge: 6,
            accent: 1,
          })
            .foreground(accentColor(0.95))
            .bindOpacity(computed(() => (model.minimized.get() ? 0.55 : 1)));
          icon.own(effect(() => icon.spec(model.glyph.get())));
          const label = new Text()
            .style("inline")
            .bindText(model.title)
            .ellipsis()
            .grow()
            .bindOpacity(computed(() => (model.minimized.get() ? 0.55 : 1)));
          const close = new Button()
            .type("button")
            .flexNone()
            .minW(44)
            .minH(44)
            .p(0)
            .w(44)
            .h(44)
            .inlineFlex()
            .items("center")
            .justify("center")
            .noDrag()
            .ariaLabel(`Close ${model.title.get()}`)
            .child(new Icon("close").w(16).h(16))
            .onClick((event) => {
              event.consume();
              collapseDrawerRow(row, () => closeWindow(win));
            });
          close.own(effect(() => close.ariaLabel(`Close ${model.title.get()}`)));
          return row.children([icon, label, close]);
        },
        new Box().flexCol(),
      );
      const inner = widgetKernel(new Box().flexCol()).layout({
        marginLeft: environmentLength("safe-area-inset-left"),
        marginRight: environmentLength("safe-area-inset-right"),
      });
      inner.children([showDesktop, rows]);
      content.child(inner);
      surface.child(content);
      widgetKernel(surface)
        .onOutsidePressEvent((event) => {
          if (event.targetWidgets.includes(switcher.id)) return;
          closeDrawer();
        })
        .open(environment);
      const cleanups: Dispose[] = [
        registerTaskbarOverlay(environment, "switcher", closeDrawer),
        environment.services.keyboard.push("switcher-drawer", (event) => {
          if (event.kind !== "down" || event.key !== "Escape") return;
          closeDrawer();
          return true;
        }),
      ];
      drawer = {
        surface,
        items,
        disposeBindings: () => {
          for (const dispose of cleanups.splice(0)) dispose();
        },
      };
      drawerOpen.set(true);
      surface.enter({ opacity: 0, translateY: px(-4) }, 140);
    };
    switcher.onClick(() => {
      openDrawer();
    });

    /** Takes a model off the bar at once. */
    const drop = (model: TaskModel) => {
      if (model.leaveTimer !== null) clearTimeout(model.leaveTimer);
      model.leaveTimer = null;
      model.leaving = false;
      model.presence.set(false);
      taskModels.delete(model.identity);
      version.set(version.get() + 1);
    };
    /** Takes a model off the bar as it closes up. */
    const leave = (model: TaskModel) => {
      model.wanted = false;
      if (model.leaving) return;
      model.leaving = true;
      if (!model.button || !model.presence.get()) {
        drop(model);
        return;
      }
      model.expanded.set(false);
      if (model.leaveTimer !== null) clearTimeout(model.leaveTimer);
      model.leaveTimer = setTimeout(() => {
        model.leaveTimer = null;
        if (!model.wanted) drop(model);
      }, MOVE_MS);
    };
    /** Keeps a model that may have begun to leave. */
    const keep = (model: TaskModel) => {
      model.wanted = true;
      if (!model.leaving) return;
      model.leaving = false;
      if (model.leaveTimer !== null) clearTimeout(model.leaveTimer);
      model.leaveTimer = null;
      model.expanded.set(true);
    };
    /** Gives `win` the place that says its app is starting, if there is one. */
    const adopt = (win: Window, identity: string): TaskModel | undefined => {
      const app = win.app();
      const model = [...taskModels.values()].find((each) => !each.win.get() && each.launch === app);
      if (!model) return undefined;
      const starting = model.identity;
      taskModels.delete(starting);
      model.identity = identity;
      taskModels.set(identity, model);
      // Last, when both agree: a model the order lacks loses its button.
      order.set(order.get().map((id) => (id === starting ? identity : id)));
      updateModel(model, win);
      model.win.set(win);
      return model;
    };

    // Also run when an app starts or is done starting. A window opens a moment
    // before or after its launch ends, and either way takes the launch's place.
    const reconcile = () => {
      const starting = mobile ? [] : launching.get();
      for (const launch of starting) {
        if (launches.has(launch)) continue;
        const model = makeModel(`launch-${String(++launchCount)}`, null, launch);
        launches.set(launch, model);
        taskModels.set(model.identity, model);
        order.set([...order.get(), model.identity]);
        version.set(version.get() + 1);
      }
      const wins = listSemanticWindows().filter(isTaskbarLead);
      const live = new Set<string>();
      for (const win of wins) {
        const identity = taskButtonIdentity(win);
        live.add(identity);
        let model = taskModels.get(identity) ?? adopt(win, identity);
        if (!model) {
          model = makeModel(identity, win, null);
          taskModels.set(identity, model);
          version.set(version.get() + 1);
        } else {
          keep(model);
          model.presence.set(true);
          if (isDesktopSwitching()) model.expanded.set(true);
        }
        updateModel(model, win);
      }
      for (const [launch, model] of launches) {
        if (starting.includes(launch)) continue;
        launches.delete(launch);
        if (!model.win.get()) leave(model);
      }
      for (const [identity, model] of taskModels) {
        const win = model.win.get();
        if (!win || live.has(identity)) continue;
        model.wanted = false;
        // Off-desktop windows still exist — snap them off the bar so a cube
        // face isn't captured with the previous desktop's departing button.
        // Keep the model (expanded) so coming back is instant, not a 180ms
        // enter that would mismatch the landed face.
        // Closed windows keep the 180ms leave animation. A window that was
        // removed outright (killApp, the dev-loop relaunch) is already
        // unmounted and cannot report state — it is as gone as closed. The
        // content root can still be mounted while its frame is being retired.
        const gone = !windowSystem(win).frameMounted();
        if (!gone && !windowSystem(win).frameState().closed) {
          if (model.leaveTimer !== null) clearTimeout(model.leaveTimer);
          model.leaveTimer = null;
          model.leaving = false;
          model.enterFrame?.();
          model.enterFrame = null;
          model.expanded.set(true);
          model.presence.set(false);
          version.set(version.get() + 1);
          continue;
        }
        leave(model);
      }
      const ids = wins.map(taskButtonIdentity);
      const next = order.get().filter((id) => {
        const model = taskModels.get(id);
        return !!model && model.presence.get();
      });
      for (const id of ids) if (!next.includes(id)) next.push(id);
      order.set(next);
      if (mobile) {
        const switcherActiveWin = activeWindow(wins);
        switcherActive = switcherActiveWin;
        switcherCount.set(wins.length);
        switcherHasAnyWindow.set(wins.length > 0);
        switcherHasWindow.set(switcherActiveWin !== null);
        switcherCloseLabel.set(
          switcherActiveWin ? `Close ${titleFor(switcherActiveWin)}` : "Close window",
        );
        switcherLabel.set(
          switcherActiveWin
            ? titleFor(switcherActiveWin)
            : wins.length === 1
              ? "1 window"
              : wins.length
                ? `${String(wins.length)} windows`
                : "—",
        );
        switcherGlyph.set(switcherActiveWin ? glyphForWindow(switcherActiveWin) : null);
        if (drawerOpen.get()) renderDrawer(wins);
      }
    };

    root.own(onWindowsChanged(reconcile));
    root.own(
      onWindowResize(() => {
        narrowViewport.set(viewport().width <= 640);
      }),
    );
    root.own(() => {
      closeDrawer();
    });
    root.own(
      effect(() => {
        launching.get();
        untrack(reconcile);
      }),
    );
    return root;
  }

  return createRoot();
}
