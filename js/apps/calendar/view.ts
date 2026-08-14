// Calendar main-window view — the toolkit chrome for the singleton calendar:
// the toolbar (view Tabs Month/Week/Day/Agenda + a period title + Today/New
// buttons), a resizable SplitView of the left rail (a driver-owned mini-month
// host + a category-filter checklist built as widgets) against the view host,
// where the classic views/*.js grids render. The two irreducibly-DOM regions —
// the mini-month picker and the grid host — are `.hostEl()` handoffs the
// calendar-window.ts driver fills; everything else here is toolkit widgets.
// All store/navigation/editor logic lives in index.ts. Zero app CSS.

import {
  Window,
  Box,
  Span,
  Toolbar,
  ToolButton,
  Segmented,
  Checkbox,
  SplitView,
  SectionHeader,
  Spacer,
  signal,
  bindWidget,
  accent,
  fg,
  type WindowChrome,
  type Widget,
} from "../../../sdk/gui/toolkit.ts";
import { CATEGORIES } from "./categories.ts";
import { VIEW_NAMES, VIEW_LABELS, type ViewName } from "./calendar-model.ts";
import type { Host } from "../../../sdk/platform/dom.ts";

export interface CalendarViewOpts {
  onSelectView: (name: ViewName) => void;
  onToday: () => void;
  onNewEvent: () => void;
  onFilterChange: (active: Set<string>) => void;
}

export interface CalendarViewHandle {
  root: Window;
  /** Sync the toolbar period label (headerFor). */
  setTitle: (text: string) => void;
  /** Reflect the active view in the tab strip. */
  setActiveView: (name: ViewName) => void;
  /** Hand the mini-month host to the driver. */
  withMiniMonthHost: (fn: (el: Host) => void) => void;
  /** Swap the rendered grid/list content for the active view — a fresh
   *  widget tree per render (see views/index.ts); the previous one disposes
   *  automatically via the reactive slot underneath. */
  setViewContent: (widget: Widget) => void;
  /** A fresh copy of the currently-active category keys. */
  getActiveCategories: () => Set<string>;
}

export function buildCalendarView(
  chrome: WindowChrome,
  opts: CalendarViewOpts,
): CalendarViewHandle {
  const viewSig = signal<string>("month");

  // ── toolbar ──────────────────────────────────────────────────────────────
  // A segmented control (joined pill group) for the four views — sets the
  // signal on click and mirrors that into the app action via onChange.
  const tabs = new Segmented<string>(
    VIEW_NAMES.map((v) => ({ value: v, label: VIEW_LABELS[v] })),
    viewSig,
    { variant: "pill", onChange: (value) => opts.onSelectView(value as ViewName) },
  )
    // Fixed width so the four pill segments render equal (they `.grow()`),
    // and a hair of left margin so the strip isn't flush against the frame.
    .w(300)
    .flexNone()
    .mL(2);
  const title = new Span().weight(700).size(16).color(fg(0.9)).align("center");
  const todayBtn = new ToolButton()
    .icon("calendar-2")
    .tooltip("Jump to today")
    .onClick(() => opts.onToday());
  const newBtn = new ToolButton()
    .icon("plus")
    .tooltip("New event")
    .onClick(() => opts.onNewEvent());
  const toolbar = new Toolbar().children([
    tabs,
    new Spacer(),
    title,
    new Spacer(),
    todayBtn,
    newBtn,
  ]);

  // ── left rail: mini-month host + category checklist ──────────────────────
  const miniMonthHost = new Box();
  const activeCategories = new Set<string>(CATEGORIES.map((c) => c.key));
  const catRows = CATEGORIES.map((cat) => {
    const box = new Checkbox().checked(true).onChange((on) => {
      if (on) activeCategories.add(cat.key);
      else activeCategories.delete(cat.key);
      opts.onFilterChange(new Set(activeCategories));
    });
    const swatch = new Box().w(10).h(10).rounded(2).flexNone().bg(cat.color);
    const name = new Span().text(cat.label);
    return new Box().flexRow().items("center").gap(6).padY(2).children([box, swatch, name]);
  });
  const catHeading = new SectionHeader("Categories");
  const catSection = new Box()
    .flexCol()
    .gap(4)
    .children([catHeading, ...catRows]);
  const leftRail = new Box()
    .flexCol()
    .gap(14)
    .p(8)
    .minH(0)
    .scroll()
    .cls("yore-scroll-thin")
    .bg(accent(0.03))
    .children([miniMonthHost, catSection]);

  // ── view host (the grid) ─────────────────────────────────────────────────
  // A reactive single-child slot (bindWidget): setViewContent below writes a
  // fresh widget into viewWidgetSig on every render, and the slot disposes
  // the previous view's widget tree and appends the new one — the toolkit
  // equivalent of the classic view module's render()/unmount() pair.
  const viewWidgetSig = signal<Widget | null>(null);
  const viewHost = bindWidget(() => viewWidgetSig.get() ?? new Box())
    .flexRow()
    .items("stretch")
    .grow()
    .minW(0)
    .minH(0)
    .scroll();

  const split = new SplitView(leftRail, viewHost, {
    mode: "px",
    axis: "x",
    persistKey: "calendar.rail.w",
    defaultPx: 200,
    min: 150,
    max: 360,
  })
    .grow()
    .minW(0)
    .minH(0);

  const root = new Window(chrome)
    .flexCol()
    .fill()
    .bg("var(--bg-window)")
    .color(fg())
    .children([toolbar, split]);

  return {
    root,
    setTitle: (text) => void title.text(text),
    setActiveView: (name) => viewSig.set(name),
    withMiniMonthHost: (fn) => miniMonthHost.hostEl(fn),
    setViewContent: (widget) => viewWidgetSig.set(widget),
    getActiveCategories: () => new Set(activeCategories),
  };
}
