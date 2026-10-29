// Calendar main-window view — the toolkit window for the singleton calendar:
// the toolbar slot (view Tabs Month/Week/Day/Agenda + a period title as items,
// Today/New as commands), a resizable SplitView of the left rail and the active calendar
// view. All content is composed directly from toolkit widgets.
// All store/navigation/editor logic lives in index.ts. Zero app CSS.

import {
  Box,
  Command,
  ToolbarItem,
  computed,
  Segmented,
  Checkbox,
  SplitView,
  signal,
  accentColor as accent,
  foregroundColor as fg,
  hexColor as hex,
  windowColor as bgWindow,
  type Window,
  type Widget,
  Text,
} from "../../sdk/gui/toolkit.ts";
import { mountView } from "../../sdk/gui/view.ts";
import { CATEGORIES } from "./categories.ts";
import { VIEW_NAMES, VIEW_LABELS, type ViewName } from "./calendar-model.ts";
import { bindWidget } from "../../sdk/gui/reactive.ts";
import { getAudience, setAudience } from "./free-busy.ts";
import type { Audience } from "./free-busy-protocol.ts";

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
  // ── commands ─────────────────────────────────────────────────────────────
  const selectView = (name: ViewName) => {
    viewSig.set(name);
    opts.onSelectView(name);
  };
  window.addCommand(
    new Command("calendar.today", "Jump to Today")
      .icon("calendar-2")
      .group("Calendar")
      .shortcut("t")
      .onRun(() => opts.onToday()),
  );
  window.addCommand(
    new Command("calendar.new-event", "New Event…")
      .icon("plus")
      .group("Calendar")
      .shortcut("mod+n")
      .onRun(() => opts.onNewEvent()),
  );
  VIEW_NAMES.forEach((name, index) => {
    window.addCommand(
      new Command(`calendar.view-${name}`, `${VIEW_LABELS[name]} View`)
        .group("View")
        .indicator("radio")
        .shortcut(String(index + 1))
        .bindChecked(computed(() => viewSig.get() === name))
        .onRun(() => selectView(name)),
    );
  });
  const audience = signal<Audience>(getAudience());
  const audienceChoices: Array<[Audience, string]> = [
    ["nobody", "Nobody"],
    ["met", "My Buddies and People I've Met"],
    ["anyone", "Anyone"],
  ];
  window.addCommand(
    new Command("calendar.availability", "Share My Availability").group("Calendar").submenu(
      audienceChoices.map(([value, label]) =>
        new Command(`calendar.availability-${value}`, label)
          .indicator("radio")
          .bindChecked(computed(() => audience.get() === value))
          .onRun(() => {
            setAudience(value);
            audience.set(value);
          }),
      ),
    ),
  );
  window.titleCommands(["calendar.availability"]);
  window.addToolbarItem(new ToolbarItem("calendar.view", "View").icon("calendar").content(tabs));
  window.addToolbarItem(new ToolbarItem("calendar.title", "Period").content(title));
  window.toolbar(
    [
      "calendar.view",
      "flexible-space",
      "calendar.title",
      "flexible-space",
      "calendar.today",
      "calendar.new-event",
    ],
    { id: "main" },
  );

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
  root.flexCol().fill().background(bgWindow()).foreground(fg()).child(split);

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
