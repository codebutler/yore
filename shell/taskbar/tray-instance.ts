import type { UiEnvironment } from "../../sdk/platform/ui-environment.ts";
// The taskbar's drawing of the system tray. The icons themselves are the
// tray model's (sdk/system/tray/internal/model.ts, edited through the public
// sdk/system/tray.ts); this file renders that list, opens an icon's menu,
// animates icons in and out, and pulses a glyph on activity. Rebuilding the
// taskbar rebuilds these views from the model.
//
// Tree reorganization: this file becomes shell/taskbar/tray.ts (plan § 4.1 (4)).

import { taskbarButton } from "./keyboard-button.ts";
import { publishTrayAnchor } from "../../sdk/system/windows/internal/minimize-anchors.ts";
import {
  trayIcons,
  type TrayIcon,
  type TrayIconState,
} from "../../sdk/system/tray/internal/model.ts";
import { openMenu } from "../../sdk/gui/menu.ts";
import type { Menu } from "../../sdk/gui/toolkit.ts";
import {
  Box,
  Canvas,
  Icon,
  accentColor,
  computed,
  each,
  effect,
  foregroundColor,
  rgbColor,
  signal,
  untrack,
  type CanvasPixels,
  type ReadSignal,
  Style,
} from "../../sdk/gui/toolkit.ts";
import { prefersReducedMotion } from "../../sdk/gui/internal/motion-preference.ts";
import { blitCanvasPixels } from "../../sdk/gui/canvas-surface.ts";
import { bindWidget } from "../../sdk/gui/reactive.ts";

type TrayView = {
  readonly icon: TrayIcon;
  readonly root: Box;
};

export interface TrayDependencies {
  desktopEnvironment: () => UiEnvironment;
  isMobile: () => boolean;
  isVertical: (edge: string) => boolean;
  taskbarEdge: ReadSignal<"top" | "bottom" | "left" | "right">;
}

export function createTrayInstance({
  desktopEnvironment,
  isMobile,
  isVertical,
  taskbarEdge,
}: TrayDependencies) {
  const pending = new Set<() => void>();
  function schedule(callback: () => void, milliseconds?: number) {
    const host = trayHost;
    const generation = trayGeneration;
    let cancel = () => {};
    const run = () => {
      pending.delete(cancel);
      if (trayHost === host && trayGeneration === generation && host?.lifecycle !== "disposed")
        callback();
    };
    const scheduler = desktopEnvironment().services.scheduler;
    cancel = milliseconds === undefined ? scheduler.frame(run) : scheduler.delay(milliseconds, run);
    pending.add(cancel);
  }
  const scheduleFrame = (callback: () => void) => {
    schedule(callback);
  };
  const scheduleDelay = (milliseconds: number, callback: () => void) => {
    schedule(callback, milliseconds);
  };
  const views = new Map<string, TrayView>();
  /** The icons drawn: the model's list, plus icons that left it and are still
   * animating out. */
  const rendered = signal<readonly TrayIcon[]>([]);
  const leaving = new Set<TrayIcon>();
  const bootstrapping = signal(true);
  let trayHost: Box | null = null;
  let trayGeneration = 0;

  const snapshot = (icon: TrayIcon): TrayIconState => untrack(() => icon.spec.get());

  function glyphWidget(
    source: ReadSignal<string | null | undefined>,
    pixels: ReadSignal<CanvasPixels | null | undefined>,
  ): Box {
    const size = isMobile() ? 22 : 16;
    const slot = new Box().inlineFlex().items("center").justify("center").w(size).h(size);
    const content = bindWidget(() => {
      const image = pixels.get();
      if (image) {
        const canvas = new Canvas().backing(image.width, image.height).w(size).h(size);
        // A blit needs a mounted surface; onResize fires once laid out, which
        // only happens after mount, so this is the first safe moment.
        canvas.onResize(() => {
          blitCanvasPixels(canvas, image, 0, 0);
        });
        return canvas;
      }
      const icon = source.get();
      if (typeof icon === "string") return new Icon(icon).w(size).h(size);
      return new Icon(null, { box: size, icon: size }).w(size).h(size);
    })
      .inlineFlex()
      .items("center")
      .justify("center")
      .w(size)
      .h(size);
    return slot.child(content);
  }

  function makeView(icon: TrayIcon): TrayView {
    const size = isMobile() ? 32 : 18;
    const attention = computed(() => !!icon.spec.get().attention);
    const playing = computed(() => !!icon.spec.get().playing);
    const glyph = glyphWidget(
      computed(() => icon.spec.get().icon),
      computed(() => icon.spec.get().pixels),
    )
      .motion(["opacity"], 120, "ease-out")
      .bindOpacity(computed(() => (playing.get() ? 0 : 1)));
    const dot = new Box()
      .absolute()
      .top(1)
      .right(1)
      .w(6)
      .h(6)
      .rounded(3)
      .background(rgbColor(255, 68, 68))
      .shadow(rgbColor(255, 80, 80, 0.7), 0, 0, 4)
      .pointerEvents("none")
      .bindVisible(attention)
      .attentionPulse(1400);
    const bars = [1, 2, 3].map((i) => {
      const bar = new Box().w(4).hFull().background(accentColor(0.95));
      bar.own(
        effect(() => {
          const level = icon.spec.get().equalizer?.[i - 1] ?? 0.2;
          bar.scale(1, prefersReducedMotion(desktopEnvironment()) ? 0.6 : level * 0.85 + 0.15);
        }),
      );
      return bar;
    });
    const eq = new Box()
      .absolute()
      .inset(0)
      .flexRow()
      .items("end")
      .justify("center")
      .gap(2)
      .padX(1)
      .padY(2)
      .boxBorder()
      .pointerEvents("none")
      .motion(["opacity"], 120, "ease-out")
      .bindOpacity(computed(() => (playing.get() ? 1 : 0)))
      .children(bars);
    const root = new Box()
      .controlId(icon.id)
      .relative()
      .inlineFlex()
      .items("center")
      .justify("center")
      .flexNone()
      .w(size)
      .h(size)
      .overflow("hidden")
      .cursor("pointer")
      .foreground(foregroundColor(0.85))
      .bindForeground(computed(() => icon.spec.get().color ?? foregroundColor(0.85)))
      .motion(["width", "opacity", "marginRight"], 180, "ease-out")
      .hover(new Style().foreground(accentColor(0.95)))
      .bindPressed(attention)
      .selectedStyle(new Style().foreground(accentColor(0.95)))
      .bindTooltip(computed(() => snapshot(icon).label || icon.id))
      .onClick((sample) => {
        const click = untrack(() => icon.handlers.get().click);
        if (click) click({ ...sample, source: root.id });
        else {
          const menu = snapshot(icon).menu;
          if (menu) openIconMenu(menu, sample.x, sample.y);
        }
      })
      .onRightClick((sample) => {
        const open = untrack(() => icon.handlers.get().contextMenu);
        const menu = snapshot(icon).menu;
        if (open) open(sample);
        else if (menu) openIconMenu(menu, sample.x, sample.y);
        else return;
        // The taskbar menu listens on the bar and opens after this handler.
        // A second openMenu() bumps the menu sequence and drops this icon's
        // menu, so a handled right-click has to stop here.
        return { type: "consume" };
      })
      .children([glyph, dot, eq]);
    // Enter or Space does what a click does, at the icon's own box.
    taskbarButton(root, () => {
      const box = root.measure();
      const bounds = {
        left: box.left,
        top: box.top,
        right: box.right,
        bottom: box.bottom,
        width: box.width,
        height: box.height,
      };
      const click = untrack(() => icon.handlers.get().click);
      if (click)
        click({
          ...bounds,
          bounds,
          source: root.id,
          x: box.left + box.width / 2,
          y: box.top + box.height / 2,
          button: 0,
          clickCount: 1,
          ctrl: false,
          meta: false,
          alt: false,
          shift: false,
        });
      else {
        const menu = snapshot(icon).menu;
        if (menu) openIconMenu(menu, box.left, box.bottom);
      }
    });
    root.own(
      effect(() => {
        root.ariaLabel(icon.spec.get().label || icon.id);
      }),
    );
    // A tray-resident window (mounted with this `trayId`) minimizes here.
    root.own(publishTrayAnchor(icon.id, root));
    // flashActivity() in the model bumps `activity`; each bump is one pulse.
    let flashes = untrack(() => icon.activity.get());
    root.own(
      effect(() => {
        const next = icon.activity.get();
        if (next === flashes) return;
        flashes = next;
        untrack(() => {
          pulse(glyph);
        });
      }),
    );
    return { icon, root };
  }

  /** An icon's own menu (its spec's `menu`), read as it is now. */
  function openIconMenu(menu: Menu, x: number, y: number): void {
    openMenu({ menu, x, y }, desktopEnvironment());
  }

  function pulse(glyph: Box): void {
    if (prefersReducedMotion(desktopEnvironment())) return;
    glyph.motion(["brightness"], 220, "ease-out").brightness(1.8).flush();
    scheduleFrame(() => {
      if (glyph.lifecycle !== "disposed") glyph.brightness(1);
    });
  }

  function mount(icon: TrayIcon): Box {
    const existing = views.get(icon.id);
    if (existing?.icon === icon) return existing.root;
    if (existing) existing.root.dispose();
    const view = makeView(icon);
    views.set(icon.id, view);
    if (!bootstrapping.get()) {
      view.root.motion(["width", "opacity"], 180, "ease-out").w(0).opacity(0).mR(-4);
      scheduleFrame(() => {
        if (view.root.lifecycle === "disposed") return;
        view.root
          .w(isMobile() ? 32 : 18)
          .opacity(1)
          .mR(0);
      });
    }
    view.root.own(() => {
      if (views.get(icon.id) === view) views.delete(icon.id);
    });
    return view.root;
  }

  /** Follow the model: new icons appear at once, removed ones animate out
   * before they leave the drawn list. */
  function reconcile(live: readonly TrayIcon[]): void {
    const present = new Set(live);
    const liveIds = new Set(live.map((icon) => icon.id));
    // An icon re-added while its old self is still fading out replaces it at
    // once: two rows must never share an id. The pending timer then no-ops.
    for (const icon of leaving) {
      if (liveIds.has(icon.id) && !present.has(icon)) leaving.delete(icon);
    }
    const drawn = rendered.get();
    const current = drawn.filter((icon) => present.has(icon) || !liveIds.has(icon.id));
    for (const icon of current) {
      if (present.has(icon) || leaving.has(icon)) continue;
      leaving.add(icon);
      const view = views.get(icon.id);
      if (view?.icon === icon) {
        view.root.motion(["width", "opacity"], 180, "ease-in").w(0).opacity(0).mR(-4);
      }
      scheduleDelay(180, () => {
        if (!leaving.delete(icon)) return;
        rendered.set(rendered.get().filter((item) => item !== icon));
      });
    }
    const kept = current.filter((icon) => present.has(icon) || leaving.has(icon));
    const shown = new Set(kept);
    const next = [...kept, ...live.filter((icon) => !shown.has(icon))];
    if (next.length !== drawn.length || next.some((icon, i) => icon !== drawn[i])) {
      rendered.set(next);
    }
  }

  function createTray(): Box {
    if (trayHost) return trayHost;
    bootstrapping.set(true);
    const generation = ++trayGeneration;
    const host = new Box()
      .controlId("yore-tray")
      .inlineFlex()
      .flexNone()
      .items("center")
      .gap(4)
      .padX(8)
      .borderLeft(accentColor(0.35))
      .borderTop(accentColor(0.35))
      .overflow("hidden")
      .motion(["padding", "borderTop", "borderLeft", "opacity"], 180, "ease-out");
    host.own(
      effect(() => {
        const vertical = isVertical(taskbarEdge.get());
        const present = trayIcons.get().length > 0;
        host
          .flexWrap(vertical ? "wrap" : "nowrap")
          .justify(vertical ? "center" : "start")
          .padT(vertical ? 6 : 0)
          .padB(vertical ? 6 : 0)
          .borderTop(accentColor(0.35), vertical && present ? 1 : 0)
          .padL(present ? (vertical ? 6 : 8) : 0)
          .padR(present ? (vertical ? 6 : 8) : 0)
          .borderLeft(accentColor(0.35), present && !vertical ? 1 : 0)
          .opacity(present ? 1 : 0);
      }),
    );
    trayHost = host;
    // A rebuilt tray starts from the model as it is now; icons that were still
    // animating out of the previous tray are simply gone.
    leaving.clear();
    rendered.set(untrack(() => trayIcons.get()));
    host.own(
      effect(() => {
        const live = trayIcons.get();
        untrack(() => {
          reconcile(live);
        });
      }),
    );
    each(rendered, (icon) => mount(icon), host);
    host.own(() => {
      if (trayHost === host && trayGeneration === generation) {
        trayHost = null;
        ++trayGeneration;
        bootstrapping.set(true);
        leaving.clear();
        for (const cancel of pending) cancel();
        pending.clear();
        rendered.set([]);
      }
    });
    return host;
  }

  function finishBootstrap(): void {
    const host = trayHost;
    const generation = trayGeneration;
    if (!host) return;
    scheduleFrame(() => {
      if (trayHost !== host || trayGeneration !== generation) return;
      scheduleFrame(() => {
        if (trayHost !== host || trayGeneration !== generation) return;
        bootstrapping.set(false);
      });
    });
  }

  return { createTray, finishBootstrap, dispose: () => trayHost?.dispose() };
}
