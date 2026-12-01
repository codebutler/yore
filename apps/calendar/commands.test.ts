import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../sdk/gui/widget-kernel.ts";
import { Box, Window } from "../../sdk/gui/toolkit.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import { buildCalendarView } from "./view.ts";

function recordingWindow(): Window {
  const root = new Window({
    frame: { name: "calendar-commands", noTitlebar: true, noResize: true },
  });
  const mounted = root.mount(new RecordingRenderer(), "calendar-commands");
  root.own(() => {
    mounted.unmount();
  });
  windowSystem(root).reveal(false);
  return root;
}

function build(calls: string[]) {
  return buildCalendarView(recordingWindow(), {
    miniMonth: new Box(),
    onSelectView: (name) => calls.push(`view:${name}`),
    onToday: () => calls.push("today"),
    onNewEvent: () => calls.push("new"),
    onNewCalendar: () => calls.push("new-calendar"),
    onShareCalendar: (id) => calls.push(`share:${id}`),
    onCalendarMenu: () => {},
    onCalendarVisibility: () => {},
    onFilterChange: () => {},
  });
}

test("Calendar declares its commands, availability and shared-calendar title menu", () => {
  const view = build([]);
  const win = view.handle.root;
  const spec: Array<[string, string, string | null, string]> = [
    ["calendar.today", "Jump to Today", "calendar-2", "t"],
    ["calendar.new-event", "New Event…", "plus", "mod+n"],
    ["calendar.view-month", "Month View", null, "1"],
    ["calendar.view-week", "Week View", null, "2"],
    ["calendar.view-day", "Day View", null, "3"],
    ["calendar.view-agenda", "Agenda View", null, "4"],
  ];
  for (const [id, label, icon, chord] of spec) {
    const command = requiredFixtureValue(
      win.command(id),
      "Calendar declares its commands, availability and shared-calendar title menu requires win.command(id)",
    );
    expect([command.getLabel(), command.getIcon(), command.getShortcuts()]).toEqual([
      label,
      icon,
      [chord],
    ]);
  }
  expect(win.command("calendar.new-calendar")?.getLabel()).toBe("New Calendar…");
  expect(win.command("calendar.share-calendar")?.getLabel()).toBe("Share Calendar…");
  expect(win.command("calendar.availability")?.getLabel()).toBe("Share My Availability");
  expect(win.getTitleCommands()).toEqual([
    "calendar.new-calendar",
    "calendar.share-calendar",
    "calendar.availability",
  ]);
  expect(win.toolbarEntries()).toEqual([
    "calendar.view",
    "flexible-space",
    "calendar.title",
    "flexible-space",
    "calendar.today",
    "calendar.new-event",
  ]);
  expect(win.toolbarItems().map((i) => i.id)).toEqual(["calendar.view", "calendar.title"]);
  view.dispose();
});

test("the commands drive the app and the view toggles follow the active view", () => {
  const calls: string[] = [];
  const view = build(calls);
  const win = view.handle.root;
  requiredFixtureValue(
    win.command("calendar.today"),
    'the commands drive the app and the view toggles follow the active view requires win.command("calendar.today")',
  ).run();
  requiredFixtureValue(
    win.command("calendar.new-event"),
    'the commands drive the app and the view toggles follow the active view requires win.command("calendar.new-event")',
  ).run();
  requiredFixtureValue(
    win.command("calendar.new-calendar"),
    'the commands drive the app and the view toggles follow the active view requires win.command("calendar.new-calendar")',
  ).run();
  requiredFixtureValue(
    win.command("calendar.view-week"),
    'the commands drive the app and the view toggles follow the active view requires win.command("calendar.view-week")',
  ).run();
  expect(calls).toEqual(["today", "new", "new-calendar", "view:week"]);
  expect(
    requiredFixtureValue(
      win.command("calendar.view-day"),
      'the commands drive the app and the view toggles follow the active view requires win.command("calendar.view-day")',
    ).getIndicator(),
  ).toBe("radio");
  const checked = () =>
    ["month", "week", "day", "agenda"].map(
      (n) =>
        requiredFixtureValue(
          win.command(`calendar.view-${n}`),
          "the commands drive the app and the view toggles follow the active view requires win.command(`calendar.view-${n}`)",
        ).isChecked() === true,
    );
  expect(checked()).toEqual([false, true, false, false]);
  view.handle.setActiveView("agenda");
  expect(checked()).toEqual([false, false, false, true]);
  view.dispose();
});

test("no two commands share a chord", () => {
  const view = build([]);
  const seen = new Map<string, string>();
  for (const command of view.handle.root.commands())
    for (const chord of command.getShortcuts()) {
      expect([chord, seen.get(chord)]).toEqual([chord, undefined]);
      seen.set(chord, command.id);
    }
  view.dispose();
});
