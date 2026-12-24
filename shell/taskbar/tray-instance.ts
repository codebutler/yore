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
  Surface,
  Text,
  accentColor,
  computed,
  each,
  effect,
  foregroundColor,
  px,
  rgbColor,
  signal,
  transparentColor,
  untrack,
  windowColor,
  type CanvasPixels,
  type ReadSignal,
  Style,
} from "../../sdk/gui/toolkit.ts";
import type { Dispose } from "../../sdk/std/signal.ts";
import { prefersReducedMotion } from "../../sdk/gui/internal/motion-preference.ts";
import { blitCanvasPixels } from "../../sdk/gui/canvas-surface.ts";
import { bindWidget } from "../../sdk/gui/reactive.ts";
import { widgetKernel } from "../../sdk/gui/internal/widget-kernel-access.ts";
import { Z_LAYERS } from "../../sdk/platform/z-bands.ts";
import { onScreensChange, primaryScreen } from "../../sdk/platform/screens.ts";
import { closeOtherTaskbarOverlays, registerTaskbarOverlay } from "./overlay-coordinator.ts";
import { fullScreens } from "../../sdk/gui/internal/full-screen.ts";
import { taskbarCovered, taskbarOverlaid } from "./covered.ts";
import { primaryInset } from "./primary-inset.ts";

const MOBILE_MINI_CELL = 14;
const MOBILE_MINI_GLYPH = 12;
const MOBILE_MINI_GAP = 2;
const MOBILE_MINI_MAX_COLS = 4;
const MOBILE_MINI_MAX_SLOTS = MOBILE_MINI_MAX_COLS * 2;

const MOBILE_POPUP_TILE_W = 64;
const MOBILE_POPUP_TILE_H = 58;
const MOBILE_POPUP_GLYPH = 24;
const MOBILE_POPUP_GAP = 6;
const MOBILE_POPUP_MAX_COLS = 4;
const MOBILE_POPUP_PAD_X = 10;
const MOBILE_POPUP_PAD_Y = 8;
const MOBILE_POPUP_OFFSET = 4;
const MOBILE_POPUP_MARGIN = 8;
const MOBILE_POPUP_ANIM_MS = 140;

type IconVisualSizing = {
  readonly glyphSize: number;
  readonly dotSize: number;
  readonly dotOffset: number;
  readonly barWidth: number;
  readonly barGap: number;
  readonly barPadX: number;
  readonly barPadY: number;
};

const DESKTOP_VISUAL: IconVisualSizing = {
  glyphSize: 16,
  dotSize: 6,
  dotOffset: 1,
  barWidth: 4,
  barGap: 2,
  barPadX: 1,
  barPadY: 2,
};

const MOBILE_MINI_VISUAL: IconVisualSizing = {
  glyphSize: MOBILE_MINI_GLYPH,
  dotSize: 4,
  dotOffset: 0,
  barWidth: 2,
  barGap: 1,
  barPadX: 1,
  barPadY: 1,
};

const MOBILE_POPUP_VISUAL: IconVisualSizing = {
  glyphSize: MOBILE_POPUP_GLYPH,
  dotSize: 6,
  dotOffset: 1,
  barWidth: 4,
  barGap: 2,
  barPadX: 4,
  barPadY: 4,
};

class TrayPopupSurface extends Surface {
  constructor() {
    super({ shadow: false });
    this.fixed().z(Z_LAYERS.taskbar).uiFont().foreground(foregroundColor(0.9));
  }
}

const CORNER_TILE = 28;
const CORNER_MARGIN = 8;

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
  const popupOpen = signal(false);
  let trayHost: Box | null = null;
  let trayGeneration = 0;
  let activePopup: {
    surface: TrayPopupSurface;
    disposeBindings: () => void;
  } | null = null;
  const exitingPopups = new Set<TrayPopupSurface>();

  const snapshot = (icon: TrayIcon): TrayIconState => untrack(() => icon.spec.get());

  function glyphWidget(
    source: ReadSignal<string | null | undefined>,
    pixels: ReadSignal<CanvasPixels | null | undefined>,
    mask: ReadSignal<string | null | undefined>,
    text: ReadSignal<string | null | undefined>,
    size: number,
  ): Box {
    const slot = new Box().inlineFlex().items("center").justify("center").w(size).h(size);
    const content = bindWidget(() => {
      const letters = text.get();
      if (letters) return new Text(letters).style("inline").size(14).lineHeight(size).nowrap();
      const shape = mask.get();
      if (shape) return new Box().w(size).h(size).mask(shape);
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

  function makeIconVisual(icon: TrayIcon, sizing: IconVisualSizing) {
    const attention = computed(() => !!icon.spec.get().attention);
    const playing = computed(() => !!icon.spec.get().playing);
    const glyph = glyphWidget(
      computed(() => icon.spec.get().icon),
      computed(() => icon.spec.get().pixels),
      computed(() => icon.spec.get().mask),
      computed(() => icon.spec.get().text),
      sizing.glyphSize,
    )
      .motion(["opacity"], 120, "ease-out")
      .bindOpacity(computed(() => (playing.get() ? 0 : 1)));
    const dot = new Box()
      .absolute()
      .top(sizing.dotOffset)
      .right(sizing.dotOffset)
      .w(sizing.dotSize)
      .h(sizing.dotSize)
      .rounded(sizing.dotSize / 2)
      .background(rgbColor(255, 68, 68))
      .shadow(rgbColor(255, 80, 80, 0.7), 0, 0, 4)
      .pointerEvents("none")
      .bindVisible(attention)
      .attentionPulse(1400);
    const bars = [1, 2, 3].map((i) => {
      const bar = new Box().w(sizing.barWidth).hFull().background(accentColor(0.95));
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
      .gap(sizing.barGap)
      .padX(sizing.barPadX)
      .padY(sizing.barPadY)
      .boxBorder()
      .pointerEvents("none")
      .motion(["opacity"], 120, "ease-out")
      .bindOpacity(computed(() => (playing.get() ? 1 : 0)))
      .children(bars);
    return { attention, glyph, dot, eq };
  }

  function wireActivityPulse(owner: Box, icon: TrayIcon, glyph: Box): void {
    // flashActivity() in the model bumps `activity`; each bump is one pulse.
    let flashes = untrack(() => icon.activity.get());
    owner.own(
      effect(() => {
        const next = icon.activity.get();
        if (next === flashes) return;
        flashes = next;
        untrack(() => {
          pulse(glyph);
        });
      }),
    );
  }

  function makeInteractiveIcon(
    icon: TrayIcon,
    opts: {
      size: number;
      width?: number;
      height?: number;
      showLabel?: boolean;
      visual: IconVisualSizing;
      hoverBg?: boolean;
      publishAnchor: boolean;
      /** Its menu hangs under it, right edge at right edge, and so never lies on
       *  it. Otherwise it opens at the pointer. */
      menuHangs?: boolean;
      onActivate?: () => void;
    },
  ): Box {
    const { attention, glyph, dot, eq } = makeIconVisual(icon, opts.visual);
    const hoverStyle = opts.hoverBg
      ? new Style().foreground(accentColor(0.95)).background(accentColor(0.08))
      : new Style().foreground(accentColor(0.95));
    const tileW = opts.width ?? opts.size;
    const tileH = opts.height ?? opts.size;
    const labelText = computed(() => icon.spec.get().label || icon.id);
    const showMenu = (menu: Menu, x: number, y: number) => {
      openMenu(
        opts.menuHangs ? { menu, anchor: root.measure(), placement: "bottom-end" } : { menu, x, y },
        desktopEnvironment(),
      );
    };
    const root = new Box()
      .controlId(icon.id)
      .relative()
      .inlineFlex()
      .items("center")
      .justify("center")
      .flexNone()
      .w(tileW)
      .h(tileH)
      .overflow("hidden")
      .cursor("pointer")
      .foreground(foregroundColor(0.85))
      .bindForeground(computed(() => icon.spec.get().color ?? foregroundColor(0.85)))
      .motion(["width", "opacity", "marginRight"], 180, "ease-out")
      .hover(hoverStyle)
      .bindPressed(attention)
      .selectedStyle(new Style().foreground(accentColor(0.95)))
      .bindTooltip(computed(() => snapshot(icon).label || icon.id))
      .onClick((sample) => {
        const click = untrack(() => icon.handlers.get().click);
        if (click) click({ ...sample, source: root.id });
        else {
          const menu = snapshot(icon).menu;
          if (menu) showMenu(menu, sample.x, sample.y);
        }
        opts.onActivate?.();
      })
      .onRightClick((sample) => {
        const open = untrack(() => icon.handlers.get().contextMenu);
        const menu = snapshot(icon).menu;
        if (open) open(sample);
        else if (menu) showMenu(menu, sample.x, sample.y);
        else return;
        opts.onActivate?.();
        // The taskbar menu listens on the bar and opens after this handler.
        // A second openMenu() bumps the menu sequence and drops this icon's
        // menu, so a handled right-click has to stop here.
        return { type: "consume" };
      });
    if (opts.showLabel) {
      const iconSlot = new Box()
        .relative()
        .inlineFlex()
        .items("center")
        .justify("center")
        .flexNone()
        .w(opts.visual.glyphSize + 4)
        .h(opts.visual.glyphSize + 4)
        .children([glyph, dot, eq]);
      const caption = new Text()
        .style("inline")
        .bindText(labelText)
        .size(11)
        .lineHeight(1.1)
        .align("center")
        .wFull()
        .ellipsis()
        .nowrap()
        .foreground(foregroundColor(0.85));
      root.flexCol().gap(4).padX(3).padY(4).children([iconSlot, caption]);
    } else {
      root.children([glyph, dot, eq]);
    }
    if (opts.hoverBg) {
      root.active(new Style().background(accentColor(0.18)));
    }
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
        if (menu) showMenu(menu, box.left, box.bottom);
      }
      opts.onActivate?.();
    });
    root.own(
      effect(() => {
        root.ariaLabel(icon.spec.get().label || icon.id);
      }),
    );
    if (opts.publishAnchor) {
      // A tray-resident window (mounted with this `trayId`) minimizes here.
      root.own(publishTrayAnchor(icon.id, root));
    }
    wireActivityPulse(root, icon, glyph);
    return root;
  }

  function makeView(icon: TrayIcon): TrayView {
    return {
      icon,
      root: makeInteractiveIcon(icon, {
        size: 18,
        visual: DESKTOP_VISUAL,
        publishAnchor: true,
      }),
    };
  }

  function makeMiniView(icon: TrayIcon): Box {
    const { glyph, dot, eq } = makeIconVisual(icon, MOBILE_MINI_VISUAL);
    const cell = new Box()
      .relative()
      .inlineFlex()
      .items("center")
      .justify("center")
      .w(MOBILE_MINI_CELL)
      .h(MOBILE_MINI_CELL)
      .overflow("hidden")
      .pointerEvents("none")
      .foreground(foregroundColor(0.85))
      .bindForeground(computed(() => icon.spec.get().color ?? foregroundColor(0.85)))
      .children([glyph, dot, eq]);
    cell.own(publishTrayAnchor(icon.id, cell));
    wireActivityPulse(cell, icon, glyph);
    return cell;
  }

  function makeOverflowCell(hasAttention: ReadSignal<boolean>): Box {
    const glyph = new Icon("more-horizontal").w(MOBILE_MINI_GLYPH).h(MOBILE_MINI_GLYPH);
    const dot = new Box()
      .absolute()
      .top(0)
      .right(0)
      .w(MOBILE_MINI_VISUAL.dotSize)
      .h(MOBILE_MINI_VISUAL.dotSize)
      .rounded(MOBILE_MINI_VISUAL.dotSize / 2)
      .background(rgbColor(255, 68, 68))
      .shadow(rgbColor(255, 80, 80, 0.7), 0, 0, 4)
      .pointerEvents("none")
      .bindVisible(hasAttention)
      .attentionPulse(1400);
    return new Box()
      .relative()
      .inlineFlex()
      .items("center")
      .justify("center")
      .w(MOBILE_MINI_CELL)
      .h(MOBILE_MINI_CELL)
      .overflow("hidden")
      .pointerEvents("none")
      .foreground(accentColor(0.85))
      .children([glyph, dot]);
  }

  function closePopup(opts: { instant?: boolean } = {}): void {
    const current = activePopup;
    activePopup = null;
    popupOpen.set(false);
    if (!current) return;
    current.disposeBindings();
    if (opts.instant) {
      current.surface.dispose();
      return;
    }
    const surface = current.surface;
    exitingPopups.add(surface);
    const finish = surface
      .exit({ opacity: 0, translateY: px(-4) }, MOBILE_POPUP_ANIM_MS)
      .then(() => {
        exitingPopups.delete(surface);
        if (surface.lifecycle !== "disposed") surface.dispose();
      });
    desktopEnvironment().retirement.own(finish);
  }

  function positionPopup(surface: TrayPopupSurface, host: Box, count: number): void {
    const cols = Math.min(MOBILE_POPUP_MAX_COLS, Math.max(1, count));
    const gridW = cols * MOBILE_POPUP_TILE_W + (cols - 1) * MOBILE_POPUP_GAP;
    const measuredPopup = surface.measure();
    const popupW =
      measuredPopup.width > 0 ? measuredPopup.width : gridW + MOBILE_POPUP_PAD_X * 2 + 2;
    const anchor = host.measure();
    const { width: viewportW } = desktopEnvironment().services.geometry.read();
    const rawLeft = anchor.left + anchor.width / 2 - popupW / 2;
    const maxLeft = Math.max(MOBILE_POPUP_MARGIN, viewportW - popupW - MOBILE_POPUP_MARGIN);
    const left = Math.max(MOBILE_POPUP_MARGIN, Math.min(maxLeft, rawLeft));
    const top = anchor.bottom + MOBILE_POPUP_OFFSET;
    surface.left(left).top(top);
  }

  function openPopup(host: Box): void {
    if (activePopup) {
      closePopup();
      return;
    }
    const initial = trayIcons.get();
    if (initial.length === 0) return;

    const environment = desktopEnvironment();
    closeOtherTaskbarOverlays(environment, "tray-popup");

    const surface = new TrayPopupSurface()
      .controlId("yore-tray-popup")
      .padX(MOBILE_POPUP_PAD_X)
      .padY(MOBILE_POPUP_PAD_Y)
      .background(windowColor())
      .border(accentColor(0.6))
      .shadow(accentColor(0.2), 2, 2, 0)
      .repeatingLinearGradient(0, [
        { color: transparentColor(), position: px(0) },
        { color: transparentColor(), position: px(1) },
        { color: accentColor(0.03), position: px(1) },
        { color: accentColor(0.03), position: px(2) },
      ]);

    const grid = new Box().flow("grid").gap(MOBILE_POPUP_GAP);
    each(
      trayIcons,
      (icon) =>
        makeInteractiveIcon(icon, {
          size: MOBILE_POPUP_TILE_W,
          width: MOBILE_POPUP_TILE_W,
          height: MOBILE_POPUP_TILE_H,
          showLabel: true,
          visual: MOBILE_POPUP_VISUAL,
          hoverBg: true,
          publishAnchor: false,
          onActivate: () => {
            closePopup();
          },
        }),
      grid,
    );
    surface.child(grid);

    widgetKernel(surface)
      .onOutsidePressEvent((event) => {
        if (event.targetWidgets.includes(host.id)) return;
        closePopup();
      })
      .open(environment);

    const cleanups: Dispose[] = [];
    cleanups.push(
      registerTaskbarOverlay(environment, "tray-popup", () => {
        closePopup();
      }),
    );
    cleanups.push(
      effect(() => {
        const count = trayIcons.get().length;
        if (count === 0) {
          untrack(() => {
            closePopup();
          });
          return;
        }
        const cols = Math.min(MOBILE_POPUP_MAX_COLS, Math.max(1, count));
        const gridW = cols * MOBILE_POPUP_TILE_W + (cols - 1) * MOBILE_POPUP_GAP;
        grid.gridColumns(cols).w(gridW);
        untrack(() => {
          positionPopup(surface, host, count);
        });
      }),
    );
    cleanups.push(
      desktopEnvironment().services.keyboard.push("tray-popup", (event) => {
        if (event.kind !== "down" || event.key !== "Escape") return;
        closePopup();
        return true;
      }),
    );
    cleanups.push(
      desktopEnvironment().services.geometry.subscribe(() => {
        if (!activePopup || activePopup.surface !== surface) return;
        positionPopup(surface, host, trayIcons.get().length);
      }),
    );

    activePopup = {
      surface,
      disposeBindings: () => {
        for (const dispose of cleanups.splice(0)) dispose();
      },
    };
    popupOpen.set(true);
    surface.enter({ opacity: 0, translateY: px(-4) }, MOBILE_POPUP_ANIM_MS);
  }

  function createMobileTray(generation: number): Box {
    const OVERFLOW = { kind: "overflow" } as const;
    type MiniItem = TrayIcon | typeof OVERFLOW;
    const miniItems = computed<readonly MiniItem[]>(() => {
      const live = trayIcons.get();
      if (live.length <= MOBILE_MINI_MAX_SLOTS) return live;
      return [...live.slice(0, MOBILE_MINI_MAX_SLOTS - 1), OVERFLOW];
    });
    const overflowAttention = computed(() =>
      trayIcons
        .get()
        .slice(MOBILE_MINI_MAX_SLOTS - 1)
        .some((icon) => !!icon.spec.get().attention),
    );
    const grid = new Box()
      .controlId("yore-tray-grid")
      .flow("grid")
      .gap(MOBILE_MINI_GAP)
      .pointerEvents("none");
    each(
      miniItems,
      (item) => ("kind" in item ? makeOverflowCell(overflowAttention) : makeMiniView(item)),
      grid,
    );

    const host = new Box()
      .controlId("yore-tray")
      .inlineFlex()
      .flexNone()
      .items("center")
      .justify("center")
      .h("100%")
      .borderLeft(accentColor(0.35))
      .overflow("hidden")
      .cursor("pointer")
      .hover(new Style().background(accentColor(0.08)))
      .bindSelected(popupOpen)
      .bindPressed(popupOpen)
      .selectedStyle(new Style().background(accentColor(0.18)))
      .tooltip("System tray")
      .motion(["padding", "borderLeft", "opacity"], 180, "ease-out")
      .child(grid)
      .onClick(() => {
        openPopup(host);
      });
    taskbarButton(host, () => {
      openPopup(host);
    });

    const overflowAnchors = new Map<string, Dispose>();
    host.own(
      effect(() => {
        const live = trayIcons.get();
        const count = live.length;
        const present = count > 0;
        const shown = Math.min(count, MOBILE_MINI_MAX_SLOTS);
        const cols =
          shown <= 1 ? 1 : Math.min(MOBILE_MINI_MAX_COLS, Math.max(2, Math.ceil(shown / 2)));
        const gridW = present ? cols * MOBILE_MINI_CELL + (cols - 1) * MOBILE_MINI_GAP : 0;
        grid.gridColumns(cols).w(gridW);
        host
          .minW(present ? 44 : 0)
          .padL(present ? 7 : 0)
          .padR(present ? 7 : 0)
          .borderLeft(accentColor(0.35), present ? 1 : 0)
          .opacity(present ? 1 : 0)
          .ariaLabel(
            present
              ? `System tray (${String(count)} icon${count === 1 ? "" : "s"})`
              : "System tray",
          );

        const overflowed =
          count > MOBILE_MINI_MAX_SLOTS ? live.slice(MOBILE_MINI_MAX_SLOTS - 1) : [];
        const overflowIds = new Set(overflowed.map((icon) => icon.id));
        for (const [id, release] of overflowAnchors) {
          if (!overflowIds.has(id)) {
            release();
            overflowAnchors.delete(id);
          }
        }
        for (const icon of overflowed) {
          if (!overflowAnchors.has(icon.id)) {
            overflowAnchors.set(icon.id, publishTrayAnchor(icon.id, host));
          }
        }
      }),
    );

    trayHost = host;
    host.own(() => {
      for (const release of overflowAnchors.values()) release();
      overflowAnchors.clear();
      closePopup({ instant: true });
      for (const surface of exitingPopups) {
        if (surface.lifecycle !== "disposed") surface.dispose();
      }
      exitingPopups.clear();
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

  /** The icons that stay in sight, in a corner above whatever is over the
   *  taskbar; nowhere while the taskbar shows. */
  function showCorner(): Dispose {
    const filmOver = computed(() => {
      const { left, top } = primaryScreen();
      return fullScreens.get().some((screen) => screen.left === left && screen.top === top);
    });
    const hidden = computed(() => taskbarCovered.get() || taskbarOverlaid.get() || filmOver.get());
    const icons = computed(() =>
      hidden.get() ? trayIcons.get().filter((icon) => icon.spec.get().inSight) : [],
    );
    const wanted = computed(() => icons.get().length > 0);
    let corner: TrayPopupSurface | null = null;
    const close = () => {
      corner?.dispose();
      corner = null;
    };
    const stop = effect(() => {
      const show = wanted.get();
      untrack(() => {
        close();
        if (!show) return;
        const surface = new TrayPopupSurface()
          .controlId("yore-tray-corner")
          .z(Z_LAYERS.inSight)
          .flexRow()
          .background(windowColor())
          .border(accentColor(0.6));
        const place = () => {
          const { top, right } = primaryInset();
          surface.top(top + CORNER_MARGIN).right(right + CORNER_MARGIN);
        };
        place();
        surface.own(onScreensChange(place));
        each(
          icons,
          (icon) =>
            makeInteractiveIcon(icon, {
              size: CORNER_TILE,
              visual: DESKTOP_VISUAL,
              hoverBg: true,
              publishAnchor: false,
              menuHangs: true,
            }),
          surface,
        );
        corner = surface.open(desktopEnvironment());
      });
    });
    return () => {
      stop();
      close();
    };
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
        view.root.w(18).opacity(1).mR(0);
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
    if (isMobile()) {
      const small = createMobileTray(generation);
      small.own(showCorner());
      return small;
    }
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
    host.own(showCorner());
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
