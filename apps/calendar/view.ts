// Calendar main-window view — the toolkit window for the singleton calendar:
// the toolbar (view Tabs Month/Week/Day/Agenda + a period title + Today/New
// buttons), a resizable SplitView of the left rail and the active calendar
// view. All content is composed directly from toolkit widgets.
// All store/navigation/editor logic lives in index.ts. Zero app CSS.

import {
  Box,
  Toolbar,
  Segmented,
  Checkbox,
  SplitView,
  Spacer,
  signal,
  accentColor as accent,
  foregroundColor as fg,
  hexColor as hex,
  windowColor as bgWindow,
  type Window,
  type Widget,
  Text,
  Button,
} from "../../sdk/gui/toolkit.ts";
import { mountView } from "../../sdk/gui/view.ts";
import { CATEGORIES } from "./categories.ts";
import { VIEW_NAMES, VIEW_LABELS, type ViewName } from "./calendar-model.ts";
import { bindWidget } from "../../sdk/gui/reactive.ts";

export interface CalendarViewOpts {
  miniMonth: Widget;
  onSelectView: (name: ViewName) => void;
  onToday: () => void;
  onNewEvent: () => void;
  onFilterChange: (active: Set<string>) => void;
}

export interface CalendarViewHandle {
  root: Window;
  dispose(): void;
  /** Sync the toolbar period label (headerFor). */
  setTitle: (text: string) => void;
  /** Reflect the active view in the tab strip. */
  setActiveView: (name: ViewName) => void;
  /** Swap the rendered grid/list content for the active view — a fresh
   *  widget tree per render (see views/index.ts); the previous one disposes
   *  automatically via the reactive slot underneath. */
  setViewContent: (widget: Widget) => void;
  /** A fresh copy of the currently-active category keys. */
  getActiveCategories: () => Set<string>;
}

function calendarView(window: Window, opts: CalendarViewOpts): Omit<CalendarViewHandle, "dispose"> {
  const viewSig = signal<string>("month");

  // ── toolbar ──────────────────────────────────────────────────────────────
  // A segmented control (joined pill group) for the four views — sets the
  // signal on click and mirrors that into the app action via onChange.
  const tabs = new Segmented<string>(
    VIEW_NAMES.map((v) => ({ value: v, label: VIEW_LABELS[v] })),
    { variant: "pill" },
  )
    .bindValue(viewSig)
    .onChange((value) => viewSig.set(value))
    .onChange((value) => opts.onSelectView(value as ViewName))
    // Fixed width so the four pill segments render equal (they `.grow()`),
    // and a hair of left margin so the strip isn't flush against the frame.
    .w(300)
    .flexNone()
    .mL(2);
  const title = new Text().style("inline").weight(700).size(16).foreground(fg(0.9)).align("center");
  const todayBtn = new Button()
    .look("tool")
    .icon("calendar-2")
    .tooltip("Jump to today")
    .onClick(() => opts.onToday());
  const newBtn = new Button()
    .look("tool")
    .icon("plus")
    .tooltip("New event")
    .onClick(() => opts.onNewEvent());
  const toolbar = new Toolbar();
  toolbar.child(tabs);
  toolbar.children([new Spacer(), title, new Spacer(), todayBtn, newBtn]);

  // ── left rail: mini-month host + category checklist ──────────────────────
  const activeCategories = new Set<string>(CATEGORIES.map((c) => c.key));
  const catRows = CATEGORIES.map((cat) => {
    const box = new Checkbox().checked(true).onChange((on) => {
      if (on) activeCategories.add(cat.key);
      else activeCategories.delete(cat.key);
      opts.onFilterChange(new Set(activeCategories));
    });
    const swatch = new Box().w(10).h(10).rounded(2).flexNone().background(hex(cat.color));
    const name = new Text().style("inline").text(cat.label);
    return new Box().flexRow().items("center").gap(6).padY(2).children([box, swatch, name]);
  });
  const catHeading = new Text("Categories").style("section");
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
    .thinScrollbar()
    .background(accent(0.03))
    .children([opts.miniMonth, catSection]);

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
  });

  const root = window;
  root.flexCol().fill().background(bgWindow()).foreground(fg()).children([toolbar, split]);

  return {
    root,
    setTitle: (text) => void title.text(text),
    setActiveView: (name) => viewSig.set(name),
    setViewContent: (widget) => viewWidgetSig.set(widget),
    getActiveCategories: () => new Set(activeCategories),
  };
}

export function buildCalendarView(window: Window, opts: CalendarViewOpts): CalendarViewHandle {
  return mountView(window, () => calendarView(window, opts));
}
