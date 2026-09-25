import { test, expect } from "bun:test";
import {
  headerFor,
  filterByCategories,
  parseWhen,
  isViewName,
  VIEW_NAMES,
} from "./calendar-model.ts";

test("headerFor month is 'Month Year'", () => {
  expect(headerFor("month", new Date(2003, 4, 17))).toBe("May 2003");
});

test("headerFor day is a long date", () => {
  expect(headerFor("day", new Date(2003, 4, 17))).toBe("Sat, May 17, 2003");
});

test("headerFor week spans Sunday..Saturday of the focus week", () => {
  // May 17 2003 is a Saturday; its week runs Sun May 11 .. Sat May 17.
  expect(headerFor("week", new Date(2003, 4, 17))).toBe("Sun, May 11, 2003 – Sat, May 17, 2003");
});

test("headerFor agenda is constant", () => {
  expect(headerFor("agenda", new Date(2003, 4, 17))).toBe("Agenda");
});

test("filterByCategories with null passes everything through", () => {
  const events = [{ category: "work" }, { category: "personal" }];
  expect(filterByCategories(events, null)).toBe(events);
});

test("filterByCategories keeps only active categories, defaulting to 'other'", () => {
  const events = [{ category: "work" }, { category: "personal" }, {}];
  const kept = filterByCategories(events, new Set(["personal", "other"]));
  expect(kept).toEqual([{ category: "personal" }, {}]);
});

test("parseWhen accepts ISO strings and numbers, rejects garbage", () => {
  expect(parseWhen("2003-05-17", "start")).toBe(Date.parse("2003-05-17"));
  expect(parseWhen(1234, "start")).toBe(1234);
  expect(() => parseWhen("not-a-date", "start")).toThrow(/ISO date/);
});

test("isViewName / VIEW_NAMES", () => {
  expect(VIEW_NAMES).toEqual(["month", "week", "day", "agenda"]);
  expect(isViewName("month")).toBe(true);
  expect(isViewName("nope")).toBe(false);
});
