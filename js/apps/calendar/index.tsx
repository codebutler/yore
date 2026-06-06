// Calendar — month view + month navigation, VFS-backed event store. Slice C of
// the v1 port (docs/superpowers/calendar-parity-spec.md): the toolbar (title +
// Today/Prev/Next, faithful to v1 index.js's navigate()/headerFor) drives a
// `focusDate` signal; the month-view host re-renders reactively from the store's
// events. DEFERRED to later slices (tracked, #79): the view-switcher tabs +
// week/day/agenda (E), the New button + event editor + cell/chip create-edit (D),
// the sidebar mini-month + category filter (C2). Events are created externally
// (e.g. seeded) until the editor lands.
import { Window, Box, HStack, VStack, Button, Text } from "pc-ui";
import type { StyleObject } from "pc-ui";
import { createSignal, onCleanup } from "solid";
import { now } from "pc-os/time";
import * as store from "./store.ts";
import { renderMonth } from "./month-view.tsx";
import { openEditor } from "./editor.tsx";
import { startOfMonth, addMonths, formatMonthYear } from "./date-util.ts";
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

export function App() {
  const [focusDate, setFocusDate] = createSignal(startOfMonth(new Date(now())));
  const [events, setEvents] = createSignal<CalendarEvent[]>([]);
  // The "today" highlight — the pinned clock barely moves within a session, so
  // capture it once at mount (v1 reads now() per render; the visible difference is nil).
  const today = new Date(now());

  void (async () => { setEvents(await store.loadAll()); })();
  const offChange = store.onChange(() => setEvents(store.getAllSync()));
  store.watchVfs();
  onCleanup(offChange);

  const goPrev = (): void => { setFocusDate(addMonths(focusDate(), -1)); };
  const goNext = (): void => { setFocusDate(addMonths(focusDate(), +1)); };
  const goToday = (): void => { setFocusDate(startOfMonth(new Date(now()))); };

  // Create on a clicked day / edit a clicked chip (Slice D editor; expanded
  // instances resolve to their parent series inside openEditor).
  const onCreate = (day: Date): void => { void openEditor({ defaultDate: day }); };
  const onEdit = (event: EventInstance): void => { void openEditor({ event }); };
  const onNew = (): void => { void openEditor({ defaultDate: focusDate() }); };

  return (
    <Window title="Calendar" width={820} height={540} minWidth={640} minHeight={420} singleton>
      <VStack style={BODY}>
        <HStack style={TOOLBAR}>
          <Text style={TITLE} data-cal-title="">{() => formatMonthYear(focusDate())}</Text>
          <Box style={SPACER} />
          <Button icon="px-plus" iconOnly data-cal-new="" onClick={onNew} />
          <Button icon="px-calendar-2" iconOnly data-cal-today-btn="" onClick={goToday} />
          <Button icon="px-chevron-left" iconOnly data-cal-prev="" onClick={goPrev} />
          <Button icon="px-chevron-right" iconOnly data-cal-next="" onClick={goNext} />
        </HStack>
        <Box style={VIEW_HOST}>
          {() => renderMonth({ focusDate: focusDate(), events: events(), today, onCreate, onEdit })}
        </Box>
      </VStack>
    </Window>
  );
}
