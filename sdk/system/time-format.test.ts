import { afterEach, beforeEach, expect, test } from "bun:test";
import { useFormatLocale } from "../platform/format-locale.ts";
import { bindTestStorage } from "../platform/storage-test-fixture.ts";
import {
  dateTimeText,
  hourChoice,
  onHoursChange,
  setHourChoice,
  timeText,
  usesTwelveHours,
} from "./time-format.ts";

const tea = new Date(2026, 8, 23, 14, 5, 7).getTime();
const midnight = new Date(2026, 8, 23, 0, 5).getTime();
let releaseStorage = () => {};
beforeEach(() => {
  releaseStorage = bindTestStorage(new Map());
});
afterEach(() => {
  setHourChoice("auto");
  releaseStorage();
});

test("the language decides until the user does", () => {
  const release = useFormatLocale("en-US");
  expect(hourChoice()).toBe("auto");
  expect(usesTwelveHours()).toBe(true);
  expect(timeText(tea)).toBe("2:05 PM");
  setHourChoice("24");
  expect(usesTwelveHours()).toBe(false);
  expect(timeText(tea, { seconds: true })).toBe("14:05:07");
  // Never 24:05.
  expect(timeText(midnight)).toMatch(/^0?0:05$/);
  expect(dateTimeText(tea)).toBe("9/23/2026, 14:05:07");
  release();
});

test("another language's dates, with the hours the user chose", () => {
  const release = useFormatLocale("de-DE");
  expect(timeText(tea)).toBe("14:05");
  expect(dateTimeText(tea)).toBe("23.9.2026, 14:05:07");
  setHourChoice("12");
  expect(usesTwelveHours()).toBe(true);
  expect(timeText(tea)).toMatch(/^2:05 /);
  release();
});

test("a choice is heard until the listener ends", () => {
  const ended = new AbortController();
  let heard = 0;
  onHoursChange(() => heard++, { signal: ended.signal });
  setHourChoice("24");
  ended.abort();
  setHourChoice("12");
  expect(heard).toBe(1);
});
