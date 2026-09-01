// Task buttons. The taskbar owns a retained toolkit tree; the window manager
// remains the source of truth for which windows exist and what they do.

import {
  Box,
  Button,
  Icon,
  Span,
  accent,
  bgWindow,
  fg,
  computed,
  each,
  bindWidget,
  effect,
  keyframes,
  signal,
  Widget,
} from "../../sdk/gui/toolkit.ts";
import type { Signal } from "../../sdk/gui/toolkit.ts";
import { on as busOn } from "../bus.ts";
import { listWindows, bringToFront, TOPIC_WINDOWS_CHANGED } from "../window-manager/index.ts";
import { closeWindow, minimizeWindow, restoreWindow, toggleMaximize } from "../window-actions.ts";
import { APPS, appPath } from "../app-registry.ts";
import { glyphForApp, paintGlyph } from "../icon-glyph.ts";
import type { GlyphSpec } from "../icon-glyph.ts";
import { isMobile } from "../mobile.ts";
import {
  isPinned as isQlPinned,
  pinToQuickLaunch,
  unpinFromQuickLaunch,
  findPinByTarget,
} from "./quick-launch.ts";
import { hostsEnabled as canPreview } from "../html-canvas.ts";
import { attachPreview } from "./task-preview.ts";
import { isOnCurrentWorkspace } from "../virtual-desktops.ts";
import { isVertical, taskbarEdge } from "./edge.ts";
import { isWindowClosed, isWindowEl, type WindowEl } from "../window-manager/window-el.ts";
import { taskButtonControlId, taskButtonIdentity } from "./window-identity.ts";
import { toggleShowDesktop } from "./show-desktop.ts";

type TaskModel = {
  readonly identity: string;
  readonly win: WindowEl;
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
  enterFrame: number | null;
  button: Box | null;
};

const appsById = APPS as Record<string, { label?: string; icon?: string } | undefined>;
const attentionPulse = keyframes("yore-task-attention", {
  "0%, 100%": { backgroundColor: accent(0.1) },
  "50%": { backgroundColor: accent(0.4) },
});

class SwitcherSurface extends Widget {
  constructor() {
    super("yore-surface");
    this.fixed().z(1000);
  }

  mount(): this {
    document.body.appendChild(this.node);
    return this;
  }
}
function isLead(win: WindowEl) {
  if (win.hasAttribute("no-task-button")) {
    if (!isMobile()) return false;
    if (win.classList.contains("minimized")) return false;
  }
  if (isWindowClosed(win)) return false;
  if (!isOnCurrentWorkspace(win)) return false;
  const group = win.getAttribute("group");
  return !group || win.hasAttribute("group-lead");
}

function titleFor(win: WindowEl) {
  return (
    win.getAttribute("task-label") ||
    win.getAttribute("label") ||
    win.getAttribute("name") ||
    "Window"
  );
}

function glyphForWindow(win: WindowEl): GlyphSpec | null {
  const iconImg = win.getAttribute("data-icon-img");
  if (iconImg) return { avatarImg: iconImg };
  return win.getAttribute("icon") || glyphForApp(win.getAttribute("app") ?? "");
}

function openContextMenu(
  x: number,
  y: number,
  items: { label?: string; action?: () => unknown; disabled?: boolean; separator?: boolean }[],
) {
  import("../../sdk/gui/menu.ts").then((m) => m.openContextMenu(x, y, items));
}

async function openButtonContextMenu(x: number, y: number, win: WindowEl) {
  const minimized = win.classList.contains("minimized");
  const maximized = win.classList.contains("maximized");
  const active = win.classList.contains("active");
  const appId = win.getAttribute("app");
  const pinTarget = appId ? appPath(appId) : null;
  const pinned = pinTarget ? await isQlPinned(pinTarget) : false;
  const items: Array<{
    label?: string;
    action?: () => unknown;
    disabled?: boolean;
    separator?: boolean;
  }> = [
    {
      label: "Restore",
      action: () => (minimized ? restoreWindow(win) : bringToFront(win)),
      disabled: active && !minimized && !maximized,
    },
    {
      label: "Minimize",
      action: () => minimizeWindow(win),
      disabled: !win.hasAttribute("no-minimize") ? minimized : true,
    },
    {
      label: maximized ? "Unmaximize" : "Maximize",
      action: () => toggleMaximize(win),
      disabled: win.hasAttribute("no-maximize"),
    },
  ];
  if (pinTarget) {
    items.push({ separator: true });
    items.push({
      label: pinned ? "Unpin from Taskbar" : "Pin to Taskbar",
      action: async () => {
        if (pinned) {
          const pinPath = await findPinByTarget(pinTarget);
          if (pinPath) unpinFromQuickLaunch(pinPath);
        } else if (appId) {
          const entry = appsById[appId];
          pinToQuickLaunch({
            name: entry?.label || appId,
            target: pinTarget,
            icon: entry?.icon || null,
          });
        }
      },
    });
  }
  items.push({ separator: true });
  items.push({
    label: "Close",
    action: () => closeWindow(win),
    disabled: win.hasAttribute("no-close"),
  });
  openContextMenu(x, y, items);
}

function clickButton(win: WindowEl) {
  if (win.classList.contains("minimized")) restoreWindow(win);
  else if (win.classList.contains("active")) minimizeWindow(win);
  else bringToFront(win);
}

function updateModel(model: TaskModel) {
  model.title.set(titleFor(model.win));
  model.glyph.set(glyphForWindow(model.win));
  model.pressed.set(
    model.win.classList.contains("active") && !model.win.classList.contains("minimized"),
  );
  model.minimized.set(model.win.classList.contains("minimized"));
  model.attention.set(model.win.hasAttribute("attention"));
}

function makeTaskButton(model: TaskModel, narrowViewport: Signal<boolean>): Box {
  const title = new Span().bindText(model.title).ellipsis().grow().upper();
  const glyph = new Span()
    .flexNone()
    .size(14)
    .w(14)
    .h(14)
    .inlineFlex()
    .items("center")
    .justify("center")
    .color(accent(0.95));
  glyph.attachPlatform((el) => {
    glyph.own(
      effect(() => {
        el.replaceChildren();
        paintGlyph(el, model.glyph.get());
      }),
    );
  });
  const button = new Box()
    .relative()
    .flexRow()
    .items("center")
    .gap(6)
    .padY(2)
    .minW(0)
    .wFull()
    .hFull()
    .border(accent(0.35))
    .bg("transparent")
    .backgroundImage(
      `repeating-linear-gradient(0deg, transparent 0px, transparent 1px, ${accent(0.04)} 1px, ${accent(0.04)} 2px)`,
    )
    .overflow("hidden")
    .bindStyle(
      "animation",
      computed(() =>
        model.attention.get() ? `${attentionPulse.name} 1.4s ease-in-out infinite` : "none",
      ),
    )
    .bindStyle(
      "border-color",
      computed(() =>
        model.attention.get() ? accent(0.85) : model.pressed.get() ? accent(0.6) : accent(0.35),
      ),
    )
    .bindStyle(
      "min-height",
      computed(() => (isVertical(taskbarEdge.get()) ? "24px" : "0")),
    )
    .bindStyle(
      "padding-left",
      computed(() => (narrowViewport.get() && !isVertical(taskbarEdge.get()) ? "4px" : "8px")),
    )
    .bindStyle(
      "padding-right",
      computed(() => (narrowViewport.get() && !isVertical(taskbarEdge.get()) ? "4px" : "8px")),
    )
    .cursor("pointer")
    .ariaLabel(model.title.get())
    .when(!canPreview(), (button) => button.bindTooltip(model.title))
    .controlId(taskButtonControlId(model.win))
    .reorderItem(model.identity)
    .bindPressed(model.pressed)
    .selected(model.pressed, (s) => s.bg(accent(0.18)))
    .hover((s) => s.bg(accent(0.08)))
    .active((s) => s.bg(accent(0.18)))
    .child(glyph)
    .child(title)
    .bindStyle(
      "filter",
      computed(() => (model.minimized.get() ? "opacity(0.7)" : "opacity(1)")),
    );
  button.onClick(() => clickButton(model.win));
  button.onRightClick((e) => {
    e.consume();
    void openButtonContextMenu(e.x, e.y, model.win);
  });
  button.own(effect(() => button.ariaLabel(model.title.get())));
  if (canPreview()) attachPreview(button, () => model.win);
  const slot = new Box()
    .overflow("hidden")
    .bindStyle(
      "min-width",
      computed(() =>
        model.expanded.get() && narrowViewport.get() && !isVertical(taskbarEdge.get())
          ? "50px"
          : "0px",
      ),
    )
    .bindStyle(
      "flex",
      computed(() => (isVertical(taskbarEdge.get()) ? "0 0 auto" : "1 1 0")),
    )
    .bindStyle(
      "max-width",
      computed(() =>
        model.expanded.get()
          ? isVertical(taskbarEdge.get())
            ? "none"
            : narrowViewport.get()
              ? "100px"
              : "160px"
          : "0px",
      ),
    )
    .bindStyle(
      "opacity",
      computed(() => (model.expanded.get() ? "1" : "0")),
    )
    .transition("max-width, opacity", 180)
    .child(button);
  model.enterFrame = requestAnimationFrame(() => {
    model.enterFrame = null;
    if (model.wanted) model.expanded.set(true);
  });
  slot.own(() => {
    if (model.enterFrame !== null) cancelAnimationFrame(model.enterFrame);
    if (model.leaveTimer !== null) clearTimeout(model.leaveTimer);
    model.enterFrame = null;
    model.leaveTimer = null;
  });
  return slot;
}

function activeWindow(wins: WindowEl[]) {
  return (
    wins.find((w) => w.classList.contains("active") && !w.classList.contains("minimized")) ||
    wins.find((w) => !w.classList.contains("minimized")) ||
    null
  );
}

export function createTaskButtons(): Box {
  const narrowQuery = matchMedia("(max-width: 640px)");
  const narrowViewport = signal(narrowQuery.matches);
  const updateNarrowViewport = (event: MediaQueryListEvent) => narrowViewport.set(event.matches);
  const root = new Box()
    .controlId("yore-tasks")
    .flexRow()
    .items("stretch")
    .minW(0)
    .growAuto()
    .gap(2)
    .p(2)
    .overflow("hidden")
    .bindStyle(
      "flex-direction",
      computed(() => (isVertical(taskbarEdge.get()) ? "column" : "row")),
    );
  const taskModels = new Map<string, TaskModel>();
  const order = signal<string[]>([]);
  const version = signal(0);
  const mobile = isMobile();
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
  const taskItems = computed(() => (mobile ? [] : orderedModels.get()));
  const taskStrip = bindWidget(() => {
    const edge = taskbarEdge.get();
    const strip = new Box()
      .flexRow()
      .items("stretch")
      .gap(2)
      .minW(0)
      .grow()
      .bindStyle(
        "flex-direction",
        computed(() => (isVertical(taskbarEdge.get()) ? "column" : "row")),
      )
      .bindVisible(computed(() => !mobileState.get()))
      .reorderable({
        axis: isVertical(edge) ? "y" : "x",
        mime: "application/x-yore-task-reorder",
        onReorder: (src, target, after) => {
          const ids = order.get().slice();
          const from = ids.indexOf(src);
          if (from < 0) return;
          const [item] = ids.splice(from, 1);
          const at = ids.indexOf(target);
          if (at < 0) return;
          ids.splice(at + (after ? 1 : 0), 0, item);
          order.set(ids);
        },
      });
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
    .bindVisible(computed(() => !mobileState.get()))
    .bindStyle(
      "flex-direction",
      computed(() => (isVertical(taskbarEdge.get()) ? "column" : "row")),
    );
  root.child(taskStrip);
  narrowQuery.addEventListener("change", updateNarrowViewport);
  root.own(() => narrowQuery.removeEventListener("change", updateNarrowViewport));

  const switcherLabel = signal("—");
  const switcherGlyph = signal<GlyphSpec | null>(null);
  const switcherHasAnyWindow = signal(false);
  const switcherHasWindow = signal(false);
  const switcherCloseLabel = signal("Close window");
  let switcherActiveWin: WindowEl | null = null;
  const switcher = new Box()
    .controlId("yore-task-switcher")
    .flexRow()
    .items("center")
    .gap(6)
    .minW(0)
    .growAuto()
    .h("100%")
    .padL(12)
    .cursor("pointer")
    .selected(drawerOpen, (s) => s.bg(accent(0.18)))
    .bindPressed(drawerOpen)
    .bindVisible(computed(() => mobileState.get() && switcherHasAnyWindow.get()));
  const switcherIcon = new Span()
    .flexNone()
    .w(14)
    .h(14)
    .mR(6)
    .inlineFlex()
    .items("center")
    .justify("center")
    .bindVisible(switcherHasWindow);
  switcherIcon.attachPlatform((el) =>
    switcher.own(
      effect(() => {
        el.replaceChildren();
        paintGlyph(el, switcherGlyph.get());
        const glyph = el.firstElementChild;
        glyph?.setAttribute("style", "width:14px;height:14px");
      }),
    ),
  );
  const switcherClose = new Button()
    .type("button")
    .relative()
    .flexNone()
    .minW(0)
    .minH(0)
    .p(0)
    .w(32)
    .h(32)
    .inlineFlex()
    .items("center")
    .justify("center")
    .color(fg(0.85))
    .noDrag()
    .ariaLabel("Close window")
    .bindVisible(switcherHasWindow)
    .children([
      new Box()
        .absolute()
        .top("50%")
        .left("50%")
        .w(12)
        .h(1.5)
        .bg("currentColor")
        .transform("translate(-50%, -50%) rotate(45deg)"),
      new Box()
        .absolute()
        .top("50%")
        .left("50%")
        .w(12)
        .h(1.5)
        .bg("currentColor")
        .transform("translate(-50%, -50%) rotate(-45deg)"),
    ])
    .onClick((event) => {
      event.consume();
      if (switcherActiveWin) closeWindow(switcherActiveWin);
    });
  switcherClose.own(effect(() => switcherClose.ariaLabel(switcherCloseLabel.get())));
  const switcherTitle = new Span()
    .growAuto()
    .upper()
    .bindText(switcherLabel)
    .ellipsis()
    .bindStyle(
      "color",
      computed(() => (switcherHasWindow.get() ? fg(0.85) : fg(0.6))),
    );
  switcher.child(switcherIcon).child(switcherTitle).child(switcherClose);
  root.child(switcher);

  let drawer: { surface: SwitcherSurface; items: Signal<TaskModel[]> } | null = null;
  const closeDrawer = () => {
    if (!drawerOpen.get()) return;
    drawerOpen.set(false);
    const current = drawer;
    drawer = null;
    if (current)
      void current.surface
        .exit({ opacity: 0, transform: "translateY(-4px)" }, 140)
        .then(() => current.surface.dispose());
  };
  const renderDrawer = (wins: WindowEl[]) => {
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
    if (drawerOpen.get()) return closeDrawer();
    const surface = new SwitcherSurface()
      .controlId("yore-switcher-drawer")
      .top("calc(40px + env(safe-area-inset-top))")
      .left(0)
      .right(0)
      .bottom(0)
      .maxH("none");
    const content = new Box()
      .flexCol()
      .h("100%")
      .bg(bgWindow())
      .borderBottom(accent(0.55))
      .backgroundImage(
        `repeating-linear-gradient(0deg, transparent 0px, transparent 1px, ${accent(0.05)} 1px, ${accent(0.05)} 2px)`,
      )
      .scrollY();
    const items = signal<TaskModel[]>(
      (listWindows() as WindowEl[])
        .filter(isLead)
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
      .borderBottom(accent(0.2))
      .cursor("pointer")
      .hover((s) => s.bg(accent(0.12)))
      .child(new Icon("grid-2x2").w(18).h(18).flexNone())
      .child(new Span("Show desktop"))
      .onClick(() => {
        toggleShowDesktop();
        closeDrawer();
      });
    const rows = each(
      items,
      (model) => {
        const win = model.win;
        const row = new Box()
          .flexRow()
          .items("center")
          .gap(8)
          .minH(56)
          .padX(18)
          .size(16)
          .borderBottom(accent(0.2))
          .overflow("hidden")
          .cursor("pointer")
          .selected(model.pressed, (s) => s.bg(accent(0.12)))
          .active((s) => s.bg(accent(0.18)))
          .onClick(() => {
            if (win.classList.contains("minimized")) restoreWindow(win);
            else bringToFront(win);
            closeDrawer();
          });
        const icon = new Span()
          .flexNone()
          .w(18)
          .h(18)
          .inlineFlex()
          .items("center")
          .justify("center")
          .color(accent(0.95))
          .bindStyle(
            "opacity",
            computed(() => (model.minimized.get() ? "0.55" : "1")),
          );
        icon.attachPlatform((el) =>
          icon.own(
            effect(() => {
              el.replaceChildren();
              paintGlyph(el, model.glyph.get());
            }),
          ),
        );
        const label = new Span()
          .bindText(model.title)
          .ellipsis()
          .grow()
          .bindStyle(
            "opacity",
            computed(() => (model.minimized.get() ? "0.55" : "1")),
          );
        const close = new Button()
          .type("button")
          .flexNone()
          .minW(0)
          .p(0)
          .w(36)
          .h(36)
          .inlineFlex()
          .items("center")
          .justify("center")
          .noDrag()
          .ariaLabel(`Close ${model.title.get()}`)
          .child(new Icon("close").w(14).h(14))
          .onClick((event) => {
            event.consume();
            void row
              .exit(
                {
                  opacity: 0,
                  height: "0px",
                  "min-height": "0px",
                  "padding-top": "0px",
                  "padding-bottom": "0px",
                  "border-bottom-width": "0px",
                },
                180,
              )
              .then(() => closeWindow(win));
          });
        close.own(effect(() => close.ariaLabel(`Close ${model.title.get()}`)));
        return row.children([icon, label, close]);
      },
      new Box().flexCol(),
    );
    content.children([showDesktop, rows]);
    surface.child(content);
    surface.mount();
    const surfaceEl = surface.attachPlatform((el) => el);
    const switcherEl = switcher.attachPlatform((el) => el);
    const onOutsidePointerDown = (event: PointerEvent) => {
      const path = event.composedPath();
      if (path.includes(surfaceEl) || path.includes(switcherEl)) return;
      closeDrawer();
    };
    const outsideTimer = setTimeout(
      () => document.addEventListener("pointerdown", onOutsidePointerDown, true),
      0,
    );
    surface.own(() => {
      clearTimeout(outsideTimer);
      document.removeEventListener("pointerdown", onOutsidePointerDown, true);
    });
    drawer = { surface, items };
    drawerOpen.set(true);
    surface.enter({ opacity: 0, transform: "translateY(-4px)" }, 140);
  };
  switcher.onClick(() => openDrawer());

  const reconcile = () => {
    const wins = (listWindows() as WindowEl[]).filter(isLead);
    const live = new Set<string>();
    for (const win of wins) {
      const identity = taskButtonIdentity(win);
      live.add(identity);
      let model = taskModels.get(identity);
      if (!model) {
        model = {
          identity,
          win,
          title: signal(titleFor(win)),
          glyph: signal(glyphForWindow(win)),
          pressed: signal(false),
          minimized: signal(false),
          attention: signal(false),
          presence: signal(true),
          expanded: signal(false),
          wanted: true,
          leaving: false,
          leaveTimer: null,
          enterFrame: null,
          button: null,
        };
        taskModels.set(identity, model);
        version.set(version.get() + 1);
      } else {
        model.wanted = true;
        if (model.leaving) {
          model.leaving = false;
          if (model.leaveTimer !== null) clearTimeout(model.leaveTimer);
          model.leaveTimer = null;
          model.expanded.set(true);
        }
        model.presence.set(true);
      }
      updateModel(model);
    }
    for (const [identity, model] of taskModels) {
      if (live.has(identity)) continue;
      model.wanted = false;
      if (model.leaving) continue;
      model.leaving = true;
      if (model.button && model.presence.get()) {
        model.expanded.set(false);
        if (model.leaveTimer !== null) clearTimeout(model.leaveTimer);
        model.leaveTimer = setTimeout(() => {
          model.leaveTimer = null;
          if (model.wanted) return;
          model.leaving = false;
          model.presence.set(false);
          taskModels.delete(identity);
          version.set(version.get() + 1);
        }, 180);
      } else {
        if (model.leaveTimer !== null) clearTimeout(model.leaveTimer);
        model.leaveTimer = null;
        model.presence.set(false);
        taskModels.delete(identity);
        version.set(version.get() + 1);
      }
    }
    const ids = wins.map(taskButtonIdentity);
    const next = order.get().filter((id) => {
      const model = taskModels.get(id);
      return !!model && model.presence.get();
    });
    for (const id of ids) if (!next.includes(id)) next.push(id);
    order.set(next);
    if (mobile) {
      switcherActiveWin = activeWindow(wins);
      switcherHasAnyWindow.set(wins.length > 0);
      switcherHasWindow.set(switcherActiveWin !== null);
      switcherCloseLabel.set(
        switcherActiveWin ? `Close ${titleFor(switcherActiveWin)}` : "Close window",
      );
      switcherLabel.set(
        switcherActiveWin
          ? titleFor(switcherActiveWin)
          : wins.length
            ? `${wins.length} windows`
            : "—",
      );
      switcherGlyph.set(switcherActiveWin ? glyphForWindow(switcherActiveWin) : null);
      if (drawerOpen.get()) renderDrawer(wins);
    }
  };

  root.own(busOn(TOPIC_WINDOWS_CHANGED, reconcile));
  const observer = new MutationObserver((records) => {
    if (records.some((record) => isWindowEl(record.target))) reconcile();
  });
  observer.observe(document.body, {
    subtree: true,
    attributes: true,
    attributeFilter: ["label", "task-label", "icon", "data-icon-img", "attention", "class"],
  });
  root.own(() => observer.disconnect());
  root.own(() => closeDrawer());
  reconcile();
  return root;
}
