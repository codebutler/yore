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
  Button,
  Icon,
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
import { mountView, type MountedView } from "../../sdk/gui/view.ts";
import { isMobile } from "../../sdk/system/environment.ts";
import { CATEGORIES } from "./categories.ts";
import { VIEW_NAMES, VIEW_LABELS, type ViewName } from "./calendar-model.ts";
import { bindWidget } from "../../sdk/gui/reactive.ts";
import { Color } from "../../sdk/std/color.ts";
import type { CalendarFolder } from "./store.ts";
import { getAudience, setAudience } from "./free-busy.ts";
import type { Audience } from "./free-busy-protocol.ts";

export interface CalendarViewOpts {
  miniMonth: Widget;
  onSelectView: (name: ViewName) => void;
  onToday: () => unknown;
  onNewEvent: () => unknown;
  onPrev?: () => unknown;
  onNext?: () => unknown;
  onFilterChange: (active: Set<string>) => void;
  onNewCalendar: () => unknown;
  onShareCalendar: (id: string) => unknown;
  onCalendarMenu: (id: string, x: number, y: number) => void;
  onCalendarVisibility: (id: string, visible: boolean) => void;
}

export type CalendarViewHandle = MountedView<CalendarViewControls>;

interface CalendarViewControls {
  root: Window;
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
  setCalendars: (
    calendars: CalendarFolder[],
    hidden: ReadonlySet<string>,
    syncing: ReadonlySet<string>,
  ) => void;
}

function calendarView(window: Window, opts: CalendarViewOpts): CalendarViewControls {
  const mobile = isMobile();
  const viewSig = signal<ViewName>(mobile ? "day" : "month");
  const railOpen = signal(false);
  const calendarSig = signal<CalendarFolder[]>([]);
  const hiddenSig = signal<ReadonlySet<string>>(new Set());
  const syncingSig = signal<ReadonlySet<string>>(new Set());
  const selectedCalendar = signal("mine");

  // ── toolbar ──────────────────────────────────────────────────────────────
  // A segmented control (joined pill group) for the four views — sets the
  // signal on click and mirrors that into the app action via onChange.
  const tabs = new Segmented<ViewName>(
    VIEW_NAMES.map((v) => ({ value: v, label: VIEW_LABELS[v] })),
    { variant: "pill" },
  )
    .bindValue(viewSig)
    .onChange((value) => {
      viewSig.set(value);
    })
    .onChange((value) => {
      if (mobile) railOpen.set(false);
      opts.onSelectView(value);
    })
    .minW(236)
    .mL(2);
  if (!mobile) tabs.flexNone();
  const title = new Text()
    .style("inline")
    .weight(700)
    .size(mobile ? 15 : 16)
    .foreground(fg(0.9))
    .align("center")
    .nowrap()
    .ellipsis();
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
      .onRun(() => {
        return opts.onToday();
      }),
  );
  window.addCommand(
    new Command("calendar.new-event", "New Event…")
      .icon("plus")
      .group("Calendar")
      .shortcut("mod+n")
      .onRun(() => {
        return opts.onNewEvent();
      }),
  );
  window.addCommand(
    new Command("calendar.new-calendar", "New Calendar…")
      .icon("plus")
      .group("Calendar")
      .onRun(() => {
        opts.onNewCalendar();
      }),
  );
  window.addCommand(
    new Command("calendar.share-calendar", "Share Calendar…")
      .icon("share")
      .group("Calendar")
      .onRun(() => {
        return opts.onShareCalendar(selectedCalendar.get());
      }),
  );
  VIEW_NAMES.forEach((name, index) => {
    window.addCommand(
      new Command(`calendar.view-${name}`, `${VIEW_LABELS[name]} View`)
        .group("View")
        .indicator("radio")
        .shortcut(String(index + 1))
        .bindChecked(computed(() => viewSig.get() === name))
        .onRun(() => {
          selectView(name);
        }),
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
  window.titleCommands([
    "calendar.new-calendar",
    "calendar.share-calendar",
    "calendar.availability",
  ]);
  window.addToolbarItem(new ToolbarItem("calendar.view", "View").icon("calendar").content(tabs));
  if (!mobile) {
    window.addToolbarItem(new ToolbarItem("calendar.title", "Period").content(title));
  }
  window.toolbar(
    mobile
      ? ["calendar.view", "flexible-space", "calendar.today", "calendar.new-event"]
      : [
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
  const calendarSection = bindWidget(() => {
    const rows = calendarSig.get().map((calendar) => {
      const selected = selectedCalendar.get() === calendar.id;
      const checked = !hiddenSig.get().has(calendar.id);
      const box = new Checkbox().checked(checked).onChange((on) => {
        opts.onCalendarVisibility(calendar.id, on);
      });
      const swatch = new Box()
        .w(10)
        .h(10)
        .rounded(2)
        .flexNone()
        .background(Color.parse(calendar.color) ?? Color.share)
        .noPointer();
      const label = new Box()
        .flexCol()
        .grow()
        .minW(0)
        .noPointer()
        .children([
          new Text(calendar.name)
            .style("inline")
            .foreground(fg(calendar.subscription?.error ? 0.55 : 1)),
          ...(calendar.subscription?.error
            ? [
                new Text(
                  `Can't reach ${calendar.subscription.host} · as of ${new Date(calendar.subscription.fetchedAt).toLocaleDateString()}`,
                )
                  .size(10)
                  .foreground(fg(0.45))
                  .ellipsis()
                  .tooltip(
                    `${calendar.subscription.error} · as of ${new Date(calendar.subscription.fetchedAt).toLocaleString()}`,
                  ),
              ]
            : []),
        ]);
      const row = new Box()
        .flexRow()
        .items("center")
        .gap(6)
        .padY(2)
        .padX(4)
        .rounded(3)
        .background(selected ? accent(0.18) : accent(0))
        .cursor("pointer")
        .children([box, swatch, label]);
      if (calendar.pending) row.child(new Text("Joining…").size(11).foreground(fg(0.5)));
      if (syncingSig.get().has(calendar.path))
        row.child(new Icon("sync").size(12).tooltip("Syncing"));
      if (calendar.publishedPath)
        row.child(
          new Icon("share")
            .size(12)
            .tooltip(
              `Published to Neighbors (${calendar.publishedPath})${calendar.publishedShared ? "" : " (not shared)"}`,
            ),
        );
      if (calendar.publishedPath && !calendar.publishedShared)
        row.child(new Text("(not shared)").size(11).foreground(fg(0.45)));
      if (calendar.subscription)
        row.child(
          new Icon("calendar-2")
            .size(12)
            .tooltip(
              calendar.subscription.error
                ? `${calendar.subscription.error} · as of ${new Date(calendar.subscription.fetchedAt).toLocaleString()}`
                : `Subscribed from ${calendar.subscription.host} · as of ${new Date(calendar.subscription.fetchedAt).toLocaleString()}`,
            )
            .foreground(fg(calendar.subscription.error ? 0.45 : 0.8)),
        );
      row
        .onClick(() => {
          selectedCalendar.set(calendar.id);
        })
        .onRightClick((event) => {
          selectedCalendar.set(calendar.id);
          opts.onCalendarMenu(calendar.id, event.x, event.y);
        });
      return row;
    });
    return new Box()
      .flexCol()
      .gap(4)
      .children([
        new Box()
          .flexRow()
          .items("center")
          .children([
            new Text("Calendars").style("section").grow(),
            new Button()
              .look("ghost")
              .tooltip("New Calendar…")
              .child(new Icon("plus"))
              .onClick(() => opts.onNewCalendar()),
          ]),
        ...rows,
      ]);
  });
  const leftRail = new Box()
    .flexCol()
    .gap(14)
    .p(8)
    .minH(0)
    .scroll()
    .thinScrollbar()
    .background(accent(0.03))
    .children([opts.miniMonth, calendarSection, catSection]);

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

  const root = window;
  if (mobile) {
    const railToggle = new Button()
      .look("ghost")
      .minW(36)
      .h(36)
      .padX(6)
      .flexNone()
      .ariaLabel("Toggle calendars sidebar")
      .tooltip("Calendars")
      .child(new Icon("menu"))
      .onClick(() => {
        railOpen.set(!railOpen.get());
      });
    const prevBtn = new Button()
      .look("ghost")
      .minW(36)
      .h(36)
      .padX(6)
      .flexNone()
      .ariaLabel("Previous period")
      .tooltip("Previous")
      .child(new Icon("chevron-left"))
      .onClick(() => opts.onPrev?.());
    const nextBtn = new Button()
      .look("ghost")
      .minW(36)
      .h(36)
      .padX(6)
      .flexNone()
      .ariaLabel("Next period")
      .tooltip("Next")
      .child(new Icon("chevron-right"))
      .onClick(() => opts.onNext?.());
    const periodBar = new Box()
      .flexRow()
      .items("center")
      .gap(4)
      .padX(6)
      .padY(4)
      .flexNone()
      .background(accent(0.05))
      .borderBottom(accent(0.2))
      .children([railToggle, prevBtn, title.grow().minW(0), nextBtn]);
    const mobileRail = leftRail.grow().minW(0).bindVisible(railOpen);
    const mobileGrid = viewHost.bindVisible(computed(() => !railOpen.get()));
    root
      .flexCol()
      .fill()
      .background(bgWindow())
      .foreground(fg())
      .children([periodBar, mobileRail, mobileGrid]);
  } else {
    const split = new SplitView(leftRail, viewHost, {
      mode: "px",
      axis: "x",
      persistKey: "calendar.rail.w",
      defaultPx: 200,
      min: 150,
      max: 360,
    });
    root.flexCol().fill().background(bgWindow()).foreground(fg()).child(split);
  }

  return {
    root,
    setTitle: (text) => void title.text(text),
    setActiveView: (name) => {
      viewSig.set(name);
    },
    setViewContent: (widget) => {
      viewWidgetSig.set(widget);
    },
    getActiveCategories: () => new Set(activeCategories),
    setCalendars: (folders, hidden, syncing) => {
      const previous = calendarSig.get().find((folder) => folder.id === selectedCalendar.get());
      const replacement = previous && folders.find((folder) => folder.path === previous.path);
      if (replacement && replacement.id !== previous.id) selectedCalendar.set(replacement.id);
      calendarSig.set(folders);
      hiddenSig.set(new Set(hidden));
      syncingSig.set(new Set(syncing));
    },
  };
}

export function buildCalendarView(window: Window, opts: CalendarViewOpts): CalendarViewHandle {
  return mountView(window, () => calendarView(window, opts));
}
