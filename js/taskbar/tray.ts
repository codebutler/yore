import { desktopEnvironment } from "../ui-environment.ts";
// System tray API. Persistent app registrations are kept separately from
// the taskbar-owned Widget views so the taskbar can be rebuilt safely.

import { registerTrayIcon, unregisterTrayIcon } from "../app-registry.ts";
import { isMobile } from "../mobile.ts";
import { isVertical, taskbarEdge } from "./edge.ts";
import {
  Icon,
  Box,
  Canvas,
  Glyph,
  accentColor,
  bindWidget,
  computed,
  each,
  effect,
  foregroundColor,
  rgbColor,
  signal,
  untrack,
  type CanvasPixels,
  type ReadSignal,
  type Signal,
  type ThemeColor,
} from "../../sdk/gui/toolkit.ts";
import { prefersReducedMotion } from "../../sdk/gui/motion-preference.ts";
import type { WidgetId } from "../../sdk/gui/widget-kernel.ts";

/** Value-only samples delivered to tray owners; native events never cross the
 * taskbar/app boundary. */
export interface TrayRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}
export interface TrayClickSample extends TrayRect {
  /** The retained tray control that owns the action, independent of its glyph. */
  readonly source: WidgetId;
  readonly x: number;
  readonly y: number;
  readonly button: number;
  readonly clickCount: number;
  readonly pointerType?: "mouse" | "touch" | "pen" | "unknown";
  readonly bounds: TrayRect;
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
}
export interface TrayContextSample {
  readonly x: number;
  readonly y: number;
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly modifiers: {
    readonly shift: boolean;
    readonly alt: boolean;
    readonly ctrl: boolean;
    readonly meta: boolean;
  };
  readonly bounds: TrayRect;
}

export interface TrayIconSpec {
  id: string;
  label?: string;
  /** Pixelarticon class string used as the glyph. */
  icon?: string | null;
  /** A raster glyph instead of a pixelarticon — a guest program's own
   * notification icon (Wine's Shell_NotifyIcon). Drawn at the tray's glyph
   * size; `icon` is ignored while it is set. */
  pixels?: CanvasPixels | null;
  /** Semantic foreground tint for stateful system icons (e.g. YoreNet). */
  color?: ThemeColor;
  attention?: unknown;
  playing?: unknown;
  /** Invoked with a renderer-owned, value-only pointer sample. */
  onClick?: (sample: TrayClickSample) => void;
  onContextMenu?: (sample: TrayContextSample) => void;
  /** Three normalized equalizer levels used by playing tray icons. */
  equalizer?: readonly [number, number, number];
}

type TrayRecord = { readonly id: string; readonly spec: Signal<TrayIconSpec> };
type TrayView = {
  readonly record: TrayRecord;
  readonly root: Box;
  readonly glyph: Box;
  readonly dot: Box;
  readonly eq: Box;
  readonly token: object;
  registered: boolean;
};

const records = new Map<string, TrayRecord>();
const views = new Map<string, TrayView>();
const renderedRecords = signal<TrayRecord[]>([]);
const count = signal(0);
const bootstrapping = signal(true);
let trayHost: Box | null = null;
let trayGeneration = 0;

const snapshot = (record: TrayRecord): TrayIconSpec => untrack(() => record.spec.get());

function glyphWidget(
  source: ReadSignal<string | null | undefined>,
  pixels: ReadSignal<CanvasPixels | null | undefined>,
): Box {
  const size = isMobile() ? 22 : 16;
  const slot = new Box().inlineFlex().items("center").justify("center").w(size).h(size);
  const content = bindWidget(() => {
    const image = pixels.get();
    if (image) {
      // A retained scene, not a blit: this runs before the canvas mounts.
      return new Canvas()
        .backing(image.width, image.height)
        .w(size)
        .h(size)
        .scene([{ type: "pixels", pixels: image, origin: [0, 0] }]);
    }
    const icon = source.get();
    if (typeof icon === "string") return new Icon(icon).w(size).h(size);
    return new Glyph(null, { box: size, icon: size }).w(size).h(size);
  })
    .inlineFlex()
    .items("center")
    .justify("center")
    .w(size)
    .h(size);
  return slot.child(content);
}

function makeView(record: TrayRecord): TrayView {
  const size = isMobile() ? 32 : 18;
  const attention = computed(() => !!record.spec.get().attention);
  const playing = computed(() => !!record.spec.get().playing);
  const glyph = glyphWidget(
    computed(() => record.spec.get().icon),
    computed(() => record.spec.get().pixels),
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
    .bg(rgbColor(255, 68, 68))
    .shadow(rgbColor(255, 80, 80, 0.7), 0, 0, 4)
    .pointerEvents("none")
    .bindVisible(attention)
    .attentionPulse(1400);
  const bars = [1, 2, 3].map((i) => {
    const bar = new Box().w(4).hFull().bg(accentColor(0.95));
    bar.own(
      effect(() => {
        const level = record.spec.get().equalizer?.[i - 1] ?? 0.2;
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
    .controlId(record.id)
    .relative()
    .inlineFlex()
    .items("center")
    .justify("center")
    .flexNone()
    .w(size)
    .h(size)
    .overflow("hidden")
    .cursor("pointer")
    .color(foregroundColor(0.85))
    .bindForeground(computed(() => record.spec.get().color ?? foregroundColor(0.85)))
    .motion(["width", "opacity", "marginRight"], 180, "ease-out")
    .hover((s) => s.color(accentColor(0.95)))
    .pressed(attention, (s) => s.color(accentColor(0.95)))
    .bindTooltip(computed(() => snapshot(record).label || record.id))
    .onClick((sample) => {
      record.spec.get().onClick?.({ ...sample, source: root.id });
    })
    .onRightClick((sample) => {
      const open = record.spec.get().onContextMenu;
      if (!open) return;
      open(sample);
      // The taskbar menu listens on the bar and opens after this handler.
      // A second openMenu() bumps the menu sequence and drops this icon's
      // menu, so a handled right-click has to stop here.
      return { type: "consume" };
    })
    .children([glyph, dot, eq]);
  const view = {
    record,
    root,
    glyph,
    dot,
    eq,
    token: {},
    registered: false,
  };
  return view;
}

function registerView(view: TrayView): void {
  if (view.registered) return;
  registerTrayIcon(view.record.id, view.token, () => dropRecord(view.record));
  view.registered = true;
}

function unregisterView(view: TrayView): void {
  if (!view.registered) return;
  unregisterTrayIcon(view.record.id, view.token);
  view.registered = false;
}

function disposeView(view: TrayView): void {
  unregisterView(view);
  view.root.dispose();
}

function dropRecord(record: TrayRecord): void {
  if (records.get(record.id) !== record) return;
  records.delete(record.id);
  count.set(records.size);
  renderedRecords.set(renderedRecords.get().filter((item) => item !== record));
}

function mount(record: TrayRecord): Box {
  const existing = views.get(record.id);
  if (existing?.record === record) return existing.root;
  if (existing) disposeView(existing);
  const view = makeView(record);
  views.set(record.id, view);
  registerView(view);
  const spec = snapshot(record);
  view.root.ariaLabel(spec.label || record.id);
  if (!bootstrapping.get()) {
    view.root.motion(["width", "opacity"], 180, "ease-out").w(0).opacity(0).mR(-4);
    requestAnimationFrame(() => {
      if (view.root.lifecycle === "disposed") return;
      view.root
        .w(isMobile() ? 32 : 18)
        .opacity(1)
        .mR(0);
    });
  }
  view.root.own(() => {
    unregisterView(view);
    if (views.get(record.id) === view) views.delete(record.id);
  });
  return view.root;
}

function updateRendered(record: TrayRecord): void {
  const view = views.get(record.id);
  if (!view) return;
  const spec = snapshot(record);
  view.root.ariaLabel(spec.label || record.id);
}

export function createTray(): Box {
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
      const present = count.get() > 0;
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
  each(renderedRecords, (record) => mount(record), host);
  host.own(() => {
    if (trayHost === host && trayGeneration === generation) {
      trayHost = null;
      bootstrapping.set(true);
    }
  });
  return host;
}

export function add(spec: TrayIconSpec): void {
  if (!spec || !spec.id) throw new Error("tray.add: id required");
  const record = records.get(spec.id);
  if (record) {
    record.spec.set({ ...spec });
    updateRendered(record);
    return;
  }
  const next = { id: spec.id, spec: signal({ ...spec }) };
  records.set(spec.id, next);
  const rendered = [...renderedRecords.get().filter((record) => record.id !== spec.id), next];
  renderedRecords.set(rendered);
  count.set(records.size);
}

export function has(id: string): boolean {
  return records.has(id);
}

export function flashActivity(id: string): void {
  const glyph = views.get(id)?.glyph;
  if (!glyph) return;
  if (prefersReducedMotion(desktopEnvironment())) return;
  glyph.motion(["brightness"], 220, "ease-out").brightness(1.8).flush();
  requestAnimationFrame(() => {
    if (glyph.lifecycle !== "disposed") glyph.brightness(1);
  });
}

export function update(id: string, patch: Partial<TrayIconSpec>): void {
  const record = records.get(id);
  if (!record) return;
  record.spec.set({ ...snapshot(record), ...patch });
  updateRendered(record);
}

export function remove(id: string): void {
  const record = records.get(id);
  if (!record) return;
  records.delete(id);
  count.set(records.size);
  const removeRenderedRecord = () => {
    const rendered = renderedRecords.get().filter((item) => item !== record);
    renderedRecords.set(rendered);
  };
  const view = views.get(id);
  if (!view || !trayHost) {
    removeRenderedRecord();
    return;
  }
  unregisterView(view);
  view.root.motion(["width", "opacity"], 180, "ease-in").w(0).opacity(0).mR(-4);
  setTimeout(removeRenderedRecord, 180);
}

export function flushPending(): void {
  renderedRecords.set([...records.values()]);
}

export function finishBootstrap(): void {
  const host = trayHost;
  const generation = trayGeneration;
  if (!host) return;
  requestAnimationFrame(() => {
    if (trayHost !== host || trayGeneration !== generation) return;
    requestAnimationFrame(() => {
      if (trayHost !== host || trayGeneration !== generation) return;
      bootstrapping.set(false);
    });
  });
}
