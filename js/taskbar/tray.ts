// System tray API. Persistent app registrations are kept separately from
// the taskbar-owned Widget views so the taskbar can be rebuilt safely.

import { registerTrayIcon, unregisterTrayIcon } from "../app-registry.ts";
import { refreshIfShowing, tooltip } from "../tooltip.ts";
import { isMobile } from "../mobile.ts";
import { isVertical, taskbarEdge } from "./edge.ts";
import {
  Box,
  Icon,
  Span,
  accent,
  bindWidget,
  computed,
  each,
  fg,
  keyframes,
  signal,
  untrack,
  type Signal,
} from "../../sdk/gui/toolkit.ts";
import { prefersReducedMotion } from "../../sdk/gui/motion-preference.ts";

export interface TrayIconSpec {
  id: string;
  label?: string;
  /** Pixelarticon class string OR a DOM node used as the glyph. */
  icon?: string | Node | null;
  attention?: unknown;
  playing?: unknown;
  onClick?: (e: MouseEvent) => void;
  onContextMenu?: (e: MouseEvent) => void;
}

type TrayRecord = { readonly id: string; readonly spec: Signal<TrayIconSpec> };
type TrayView = {
  readonly record: TrayRecord;
  readonly root: Box;
  readonly glyph: Box;
  readonly dot: Span;
  readonly eq: Box;
  registered: boolean;
  clickOff: (() => void) | null;
  contextOff: (() => void) | null;
};

const records = new Map<string, TrayRecord>();
const views = new Map<string, TrayView>();
const renderedRecords = signal<TrayRecord[]>([]);
const count = signal(0);
const bootstrapping = signal(true);
let trayHost: Box | null = null;
let trayGeneration = 0;

const activityFlash = keyframes("yore-network-activity", {
  from: { filter: "brightness(1.8)" },
  to: { filter: "brightness(1)" },
});
const attentionPulse = keyframes("yore-tray-pulse", {
  "0%, 100%": { transform: "scale(1)", opacity: "1" },
  "50%": { transform: "scale(1.3)", opacity: "0.6" },
});

const snapshot = (record: TrayRecord): TrayIconSpec => untrack(() => record.spec.get());

// The classic tray always painted the permanent volume control first and the
// network status last, with app registrations between them. Retained app
// startup is concurrent, so preserve that visible order explicitly instead
// of letting module timing reshuffle the taskbar.
function orderedRecords(records: readonly TrayRecord[]): TrayRecord[] {
  const rank = (record: TrayRecord) =>
    record.id === "volume" ? -1 : record.id === "network" ? 1 : 0;
  return [...records].sort((left, right) => rank(left) - rank(right));
}

function glyphWidget(source: { get(): TrayIconSpec }): Box {
  const size = isMobile() ? 22 : 16;
  const slot = new Box().inlineFlex().items("center").justify("center").w(size).h(size);
  const content = bindWidget(() => {
    const icon = source.get().icon;
    if (typeof icon === "string") return new Icon(icon.replace(/^px-/, "")).w(size).h(size);
    const host = new Span().inlineFlex().items("center").justify("center").w(size).h(size);
    if (icon instanceof Node) {
      host.attachPlatform((el) => el.appendChild(icon));
    }
    return host;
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
  const glyph = glyphWidget(record.spec)
    .transition("opacity", 120, "ease-out")
    .bindStyle(
      "opacity",
      computed(() => (playing.get() ? "0" : "1")),
    );
  const dot = new Span()
    .absolute()
    .top(1)
    .right(1)
    .w(6)
    .h(6)
    .rounded("50%")
    .bg("rgb(255 68 68)")
    .shadow("0 0 4px rgb(255 80 80 / 0.7)")
    .pointerEvents("none")
    .bindVisible(attention)
    .bindStyle(
      "animation",
      computed(() =>
        attention.get() ? `${attentionPulse.name} 1.4s ease-in-out infinite` : "none",
      ),
    );
  const bars = [1, 2, 3].map((i) =>
    new Span()
      .w(4)
      .h("100%")
      .bg(accent(0.95))
      .bindStyle(
        "transform",
        signal(
          prefersReducedMotion()
            ? "scaleY(0.6)"
            : `scaleY(calc(var(--eq-${i}, 0.2) * 0.85 + 0.15))`,
        ),
      ),
  );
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
    .transition("opacity", 120, "ease-out")
    .bindStyle(
      "opacity",
      computed(() => (playing.get() ? "1" : "0")),
    )
    .children(bars);
  const root = new Box()
    .id(record.id)
    .relative()
    .inlineFlex()
    .items("center")
    .justify("center")
    .flexNone()
    .w(size)
    .h(size)
    .overflow("hidden")
    .cursor("pointer")
    .color(fg(0.85))
    .transition("width, opacity, margin-right", 180, "ease-out")
    .hover((s) => s.color(accent(0.95)))
    .bindPressed(attention)
    .selected(attention, (s) => s.color(accent(0.95)))
    .children([glyph, dot, eq]);
  const view = {
    record,
    root,
    glyph,
    dot,
    eq,
    registered: false,
    clickOff: null,
    contextOff: null,
  };
  return view;
}

function syncHandlers(view: TrayView): void {
  view.clickOff?.();
  view.contextOff?.();
  view.clickOff = null;
  view.contextOff = null;
  view.root.attachPlatform((el) => {
    const spec = snapshot(view.record);
    if (spec.onClick) {
      const onClick = (event: Event) => {
        const callback = view.record.spec.get().onClick;
        if (!callback) return;
        event.preventDefault();
        callback(event as MouseEvent);
      };
      el.addEventListener("click", onClick);
      view.clickOff = () => el.removeEventListener("click", onClick);
    }
    const onContextMenu = (event: Event) => {
      event.preventDefault();
      event.stopPropagation();
      view.record.spec.get().onContextMenu?.(event as MouseEvent);
    };
    el.addEventListener("contextmenu", onContextMenu);
    view.contextOff = () => el.removeEventListener("contextmenu", onContextMenu);
  });
}

function registerView(view: TrayView): void {
  if (view.registered) return;
  view.root.attachPlatform((el) => {
    registerTrayIcon(view.record.id, el, () => dropRecord(view.record));
    tooltip(el, snapshot(view.record).label || view.record.id);
    refreshIfShowing(el);
  });
  view.registered = true;
  syncHandlers(view);
}

function unregisterView(view: TrayView): void {
  if (!view.registered) return;
  view.root.attachPlatform((el) => {
    unregisterTrayIcon(view.record.id, el);
    tooltip(el, null);
  });
  view.registered = false;
  view.clickOff?.();
  view.contextOff?.();
  view.clickOff = null;
  view.contextOff = null;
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
    view.root.enter({ width: "0px", opacity: "0", marginRight: "-4px" }, 180);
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
  if (view.registered) {
    view.root.attachPlatform((el) => tooltip(el, spec.label || record.id));
    view.root.attachPlatform((el) => refreshIfShowing(el));
  }
  if (view.registered) syncHandlers(view);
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
    .borderLeft(accent(0.35))
    .borderTop(accent(0.35))
    .overflow("hidden")
    .bindStyle(
      "flex-wrap",
      computed(() => (isVertical(taskbarEdge.get()) ? "wrap" : "nowrap")),
    )
    .bindStyle(
      "justify-content",
      computed(() => (isVertical(taskbarEdge.get()) ? "center" : "start")),
    )
    .bindStyle(
      "padding-top",
      computed(() => (isVertical(taskbarEdge.get()) ? "6px" : "0px")),
    )
    .bindStyle(
      "padding-bottom",
      computed(() => (isVertical(taskbarEdge.get()) ? "6px" : "0px")),
    )
    .bindStyle(
      "border-top-width",
      computed(() => (isVertical(taskbarEdge.get()) && count.get() ? "1px" : "0px")),
    )
    .transition(
      "padding-left, padding-right, border-left-width, border-top-width, opacity",
      180,
      "ease-out",
    )
    .bindStyle(
      "padding-left",
      computed(() => (count.get() ? (isVertical(taskbarEdge.get()) ? "6px" : "8px") : "0px")),
    )
    .bindStyle(
      "padding-right",
      computed(() => (count.get() ? (isVertical(taskbarEdge.get()) ? "6px" : "8px") : "0px")),
    )
    .bindStyle(
      "border-left-width",
      computed(() => (count.get() && !isVertical(taskbarEdge.get()) ? "1px" : "0px")),
    )
    .bindStyle(
      "opacity",
      computed(() => (count.get() ? "1" : "0")),
    )
    .bindStyle(
      "transition",
      computed(() =>
        bootstrapping.get()
          ? "none"
          : "padding-left 180ms ease-out, padding-right 180ms ease-out, border-left-width 180ms ease-out, border-top-width 180ms ease-out, opacity 180ms ease-out",
      ),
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
  const rendered = orderedRecords([
    ...renderedRecords.get().filter((record) => record.id !== spec.id),
    next,
  ]);
  renderedRecords.set(rendered);
  count.set(records.size);
}

export function has(id: string): boolean {
  return records.has(id);
}

export function flashActivity(id: string): void {
  views.get(id)?.glyph.play(activityFlash, { ms: 220, ease: "ease-out" });
}

export function setStyleVars(id: string, vars: Record<string, string>): void {
  const view = views.get(id);
  if (!view?.registered) return;
  view.root.attachPlatform((el) => {
    for (const [name, value] of Object.entries(vars)) el.style.setProperty(name, value);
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
  void view.root
    .exit({ width: "0px", opacity: "0", "margin-right": "-4px" }, 180)
    .then(removeRenderedRecord);
}

export function flushPending(): void {
  renderedRecords.set(orderedRecords([...records.values()]));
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
