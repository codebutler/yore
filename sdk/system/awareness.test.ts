import { expect, test, beforeEach, afterEach } from "bun:test";
import {
  DOC_TEXT_CAP,
  minutesUntil,
  truncateDocText,
} from "./awareness/internal/awareness-model.ts";
import {
  awarenessProp,
  clearDocumentContext,
  emptySnapshot,
  getAwareness,
  setCalendarAwareness,
  setDocumentContext,
  setMailUnread,
  setTasksDueToday,
} from "./awareness/internal/awareness-state.ts";
import { activityProp, setMeeting, clearMeeting } from "./awareness/internal/activity.ts";

beforeEach(() => {
  awarenessProp.set(emptySnapshot());
});

afterEach(() => {
  clearDocumentContext();
});

test("truncateDocText leaves short text alone", () => {
  expect(truncateDocText("hello")).toBe("hello");
});

test("meeting activity validates, trims and clears without duplicate writes", () => {
  clearMeeting();
  expect(() => {
    setMeeting({ until: Infinity, label: null });
  }).toThrow();
  setMeeting({ until: 1000, label: " x ".repeat(100) });
  expect(activityProp.get().meeting?.label?.length).toBe(80);
  clearMeeting();
  const cleared = activityProp.get();
  clearMeeting();
  expect(activityProp.get()).toBe(cleared);
});

test("truncateDocText caps long text", () => {
  const long = "x".repeat(DOC_TEXT_CAP + 50);
  const out = truncateDocText(long);
  expect(out.length).toBeLessThan(long.length);
  expect(out.endsWith("…[truncated]")).toBe(true);
  expect(out.startsWith("x".repeat(100))).toBe(true);
});

test("minutesUntil rounds to nearest minute", () => {
  const from = 1_000_000;
  expect(minutesUntil(from + 90_000, from)).toBe(2);
  expect(minutesUntil(from - 45_000, from)).toBe(-1);
});

test("setMailUnread patches the snapshot", () => {
  setMailUnread(3);
  expect(getAwareness().mail.unread).toBe(3);
  setMailUnread(3);
  expect(getAwareness().mail.unread).toBe(3);
});

test("setTasksDueToday patches the snapshot", () => {
  setTasksDueToday(2);
  expect(getAwareness().tasks.dueToday).toBe(2);
});

test("setCalendarAwareness stores next event", () => {
  setCalendarAwareness({
    eventsToday: 1,
    nextEvent: { title: "Standup", dtStart: 1_700_000_000_000 },
  });
  const cal = getAwareness().calendar;
  expect(cal.eventsToday).toBe(1);
  expect(cal.nextEvent).toEqual({ title: "Standup", dtStart: 1_700_000_000_000 });
});

test("setDocumentContext truncates and clearDocumentContext wipes", () => {
  setDocumentContext({
    appId: "text",
    path: "/Home/Documents/a.txt",
    title: "a.txt",
    dirty: true,
    text: "y".repeat(DOC_TEXT_CAP + 10),
    selection: null,
  });
  const doc = getAwareness().document;
  expect(doc?.appId).toBe("text");
  expect(doc?.dirty).toBe(true);
  expect(doc?.text.endsWith("…[truncated]")).toBe(true);

  clearDocumentContext("page");
  expect(getAwareness().document).not.toBeNull();

  clearDocumentContext("text");
  expect(getAwareness().document).toBeNull();
});
