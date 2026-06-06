// Calendar — month view + a mini-month/category-filter sidebar over a VFS-backed
// event store (docs/superpowers/calendar-parity-spec.md, Slices C + C2 + D). The
// toolbar (title + Today/Prev/Next, faithful to v1 index.js navigate()/headerFor)
// + the sidebar mini-month drive a `focusDate` signal; the category filter drives
// which events the month grid shows; the editor (New / cell / chip) creates,
// edits, deletes. A tray icon (tray.ts) badges today's event count + raises the
// window on click. DEFERRED (tracked, #79): invites (#35); boot-minimized (#33);
// mobile.
import { Window, Box, HStack, VStack, Button, Text, Checkbox, Tabs, Tab, Icon } from "pc-ui";
import type { ElementSpec, StyleObject } from "pc-ui";
import { createSignal, createEffect, onCleanup } from "solid";
import { now } from "pc-os/time";
import { openMenu } from "pc-os/menu";
import type { MenuEntry } from "pc-os/menu";
import * as store from "./store.ts";
import { renderMonth } from "./month-view.tsx";
import { renderAgenda } from "./agenda-view.tsx";
import { renderTimeline } from "./timeline-view.tsx";
import { renderMiniMonth } from "./mini-month.tsx";
import { openEditor } from "./editor.tsx";
import { installCalendarTray } from "./tray.ts";
import { startOfMonth, startOfWeek, addMonths, addWeeks, addDays, formatMonthYear, formatDateLong, formatTime } from "./date-util.ts";
import { CATEGORIES } from "./categories.ts";
import type { CalendarEvent, EventInstance } from "./recurrence.ts";

const BODY: StyleObject = {
  width: "100%",
  height: "100%",
  minWidth: "0",
  minHeight: "0",
  boxSizing: "border-box",
  background: "var(--bg-window)",
  color: "rgb(var(--c-fg))",
};
const TOOLBAR: StyleObject = {
  padding: "4px 8px",
  alignItems: "center",
  borderBottom: "1px solid rgb(var(--c-accent) / 0.3)",
  fontSize: "13px",
};
const TITLE: StyleObject = { minWidth: "12ch", fontSize: "16px", fontWeight: "bold", padding: "0 8px" };
const SPACER: StyleObject = { flex: "1 1 auto" };
const VIEW_HOST: StyleObject = { flex: "1 1 auto", display: "flex", minHeight: "0", overflow: "auto" };
const SPLIT: StyleObject = { flex: "1 1 auto", minHeight: "0", minWidth: "0" };
const SIDEBAR: StyleObject = {
  flex: "0 0 200px",
  borderRight: "1px solid rgb(var(--c-accent) / 0.3)",
  padding: "8px",
  overflowY: "auto",
  background: "rgb(var(--c-accent) / 0.03)",
  gap: "14px",
};
const MAIN: StyleObject = { flex: "1 1 auto", minWidth: "0", minHeight: "0", overflow: "hidden" };
const CAT_HEADING: StyleObject = { fontSize: "12px", textTransform: "uppercase", letterSpacing: "0.05em", color: "rgb(var(--c-fg) / 0.6)", marginBottom: "4px" };
const CAT_ROW: StyleObject = { gap: "6px", alignItems: "center", padding: "2px 0", cursor: "var(--cursor-pointer)" };
const SWATCH: StyleObject = { width: "10px", height: "10px", borderRadius: "2px", flex: "0 0 auto" };

export function App() {
  const [focusDate, setFocusDate] = createSignal(startOfMonth(new Date(now())));
  const [events, setEvents] = createSignal<CalendarEvent[]>([]);
  const [viewName, setViewName] = createSignal<string>("month");
  // The "today" highlight — the pinned clock barely moves within a session, so
  // capture it once at mount (v1 reads now() per render; the visible difference is nil).
  const today = new Date(now());

  void (async () => { setEvents(await store.loadAll()); })();
  const offChange = store.onChange(() => setEvents(store.getAllSync()));
  store.watchVfs();
  onCleanup(offChange);

  // Tray icon — badges today's event count, raises the window on click (v1 parity).
  onCleanup(installCalendarTray());

  // Sidebar state: the mini-month's browsed month follows focusDate on toolbar/
  // today nav (an effect), but its own prev/next browse independently (they set
  // browsing without moving focusDate). The category filter is all-on by default.
  const [browsing, setBrowsing] = createSignal(startOfMonth(new Date(now())));
  const [activeCategories, setActiveCategories] = createSignal<Set<string>>(new Set(CATEGORIES.map((c) => c.key)));
  createEffect(() => { setBrowsing(startOfMonth(focusDate())); });

  const filteredEvents = (): CalendarEvent[] => {
    const active = activeCategories();
    return events().filter((e) => active.has(typeof e.category === "string" ? e.category : "other"));
  };

  // Prev/Next step by the active view's unit (week → weeks, day → days, else months).
  const step = (dir: number): void => {
    const v = viewName();
    if (v === "week") setFocusDate(addWeeks(focusDate(), dir));
    else if (v === "day") setFocusDate(addDays(focusDate(), dir));
    else setFocusDate(addMonths(focusDate(), dir));
  };
  const goPrev = (): void => { step(-1); };
  const goNext = (): void => { step(+1); };
  const goToday = (): void => { setFocusDate(startOfMonth(new Date(now()))); };
  const miniPrev = (): void => { setBrowsing(addMonths(browsing(), -1)); };
  const miniNext = (): void => { setBrowsing(addMonths(browsing(), +1)); };
  const pickDay = (day: Date): void => { setFocusDate(day); };
  const toggleCategory = (key: string, on: boolean): void => {
    setActiveCategories((prev) => {
      const next = new Set(prev);
      if (on) next.add(key); else next.delete(key);
      return next;
    });
  };

  // View-switcher tabs (reactive slot so the active tab follows viewName). Week +
  // Day land with the timeline (Slice E2); the strip grows as views land.
  const tabsSlot = (): ElementSpec => (
    <Tabs value={viewName()} onChange={(v: string) => setViewName(v)}>
      <Tab value="month"><Icon name="px-grid-2x2" /></Tab>
      <Tab value="week"><Icon name="px-calendar-weeks" /></Tab>
      <Tab value="day"><Icon name="px-calendar" /></Tab>
      <Tab value="agenda"><Icon name="px-bulletlist" /></Tab>
    </Tabs>
  );
  const headerTitle = (): string => {
    const v = viewName();
    if (v === "agenda") return "Agenda";
    if (v === "day") return formatDateLong(focusDate());
    if (v === "week") {
      const s = startOfWeek(focusDate());
      return formatDateLong(s) + " – " + formatDateLong(addDays(s, 6));
    }
    return formatMonthYear(focusDate());
  };
  const renderView = (): ElementSpec => {
    const v = viewName();
    const evs = filteredEvents();
    if (v === "agenda") return renderAgenda({ focusDate: focusDate(), events: evs, today, onEdit });
    if (v === "week") return renderTimeline({ focusDate: focusDate(), events: evs, today, cols: 7, onCreate, onEdit, onContextMenu: timelineContextMenu });
    if (v === "day") return renderTimeline({ focusDate: focusDate(), events: evs, today, cols: 1, onCreate, onEdit, onContextMenu: timelineContextMenu });
    return renderMonth({ focusDate: focusDate(), events: evs, today, onCreate, onEdit, onContextMenu: monthContextMenu });
  };

  // Create on a clicked day / edit a clicked chip (Slice D editor; expanded
  // instances resolve to their parent series inside openEditor).
  const onCreate = (day: Date): void => { void openEditor({ defaultDate: day }); };
  const onEdit = (event: EventInstance): void => { void openEditor({ event }); };
  const onNew = (): void => { void openEditor({ defaultDate: focusDate() }); };
  // Right-click "New Event" menus (v1 month.js / week.js context menus).
  const monthContextMenu = (day: Date, x: number, y: number): void => {
    const items: MenuEntry[] = [{ header: formatDateLong(day) }, { label: "New Event", onSelect: () => onCreate(day) }];
    openMenu({ x, y, items });
  };
  const timelineContextMenu = (day: Date, hour: number, x: number, y: number): void => {
    const atHour = new Date(day); atHour.setHours(hour, 0, 0, 0);
    const at9 = new Date(day); at9.setHours(9, 0, 0, 0);
    const items: MenuEntry[] = [
      { header: formatDateLong(day) },
      { label: "New Event at " + formatTime(atHour), onSelect: () => onCreate(atHour) },
      { label: "New Event at 9:00 AM", onSelect: () => onCreate(at9) },
    ];
    openMenu({ x, y, items });
  };

  // Category filter (v1 cal-cat-list) — a reactive slot so the whole row toggles
  // (v1 wraps each in a <label>): the row's onClick flips the category, the
  // checkbox is a display-only mirror of the activeCategories signal.
  const catFilter = (): ElementSpec => {
    const active = activeCategories();
    return (
      <VStack style={{ gap: "0" }} data-cal-catfilter="">
        <Text style={CAT_HEADING}>Categories</Text>
        {CATEGORIES.map((c) => (
          <HStack style={CAT_ROW} data-cal-cat={c.key} onClick={() => toggleCategory(c.key, !active.has(c.key))}>
            <Checkbox checked={active.has(c.key)} />
            <Box style={{ ...SWATCH, background: c.color }} />
            <Text style={{ fontSize: "13px" }}>{c.label}</Text>
          </HStack>
        ))}
      </VStack>
    );
  };

  return (
    <Window title="Calendar" width={820} height={540} minWidth={640} minHeight={420} singleton>
      <VStack style={BODY}>
        <HStack style={TOOLBAR}>
          {tabsSlot}
          <Text style={TITLE} data-cal-title="">{() => headerTitle()}</Text>
          <Box style={SPACER} />
          <Button icon="px-plus" iconOnly data-cal-new="" onClick={onNew} />
          <Button icon="px-calendar-2" iconOnly data-cal-today-btn="" onClick={goToday} />
          <Button icon="px-chevron-left" iconOnly data-cal-prev="" onClick={goPrev} />
          <Button icon="px-chevron-right" iconOnly data-cal-next="" onClick={goNext} />
        </HStack>
        <HStack style={SPLIT}>
          <VStack style={SIDEBAR} data-cal-sidebar="">
            {() => renderMiniMonth({ browsing: browsing(), focusDate: focusDate(), today, onPrev: miniPrev, onNext: miniNext, onPickDay: pickDay })}
            {catFilter}
          </VStack>
          <VStack style={MAIN}>
            <Box style={VIEW_HOST} data-cal-view-host="">
              {() => renderView()}
            </Box>
          </VStack>
        </HStack>
      </VStack>
    </Window>
  );
}
