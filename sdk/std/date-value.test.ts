import { required as requiredFixtureValue } from "./testing/required.ts";
import { expect, test } from "bun:test";
import {
  committedDateInputValue,
  dateString,
  dateValueError,
  parseDateValue,
} from "./date-value.ts";

test("date and time fields commit only native-shaped values", () => {
  expect(committedDateInputValue("date", "2024-02-29")).toBe("2024-02-29");
  expect(committedDateInputValue("date", "2025-02-29")).toBe("");
  expect(committedDateInputValue("time", "09:30")).toBe("09:30");
  expect(committedDateInputValue("time", "24:30")).toBe("");
  expect(committedDateInputValue("time", "09:")).toBe("");
});

test("HTML dates reject rollover and retain years before 100", () => {
  expect(parseDateValue("date", "2025-02-29")).toBeNull();
  expect(parseDateValue("date", "2024-02-29")).not.toBeNull();
  expect(parseDateValue("date", "0000-01-01")).toBeNull();
  expect(parseDateValue("date", "2026-13-01")).toBeNull();
  expect(
    dateString(
      new Date(
        requiredFixtureValue(
          parseDateValue("date", "0099-02-28"),
          'HTML dates reject rollover and retain years before 100 requires parseDateValue("date", "0099-02-28")',
        ),
      ),
    ),
  ).toBe("0099-02-28");
});
test("local date-time parsing does not pass through the host DST timezone", () => {
  const before = requiredFixtureValue(
    parseDateValue("datetime-local", "2026-03-08T01:30"),
    'local date-time parsing does not pass through the host DST timezone requires parseDateValue("datetime-local", "2026-03-08T01:30")',
  );
  const after = requiredFixtureValue(
    parseDateValue("datetime-local", "2026-03-08T02:30"),
    'local date-time parsing does not pass through the host DST timezone requires parseDateValue("datetime-local", "2026-03-08T02:30")',
  );
  expect(after - before).toBe(3600000);
  expect(parseDateValue("time", "23:59:59.125")).toBe(86399125);
  expect(parseDateValue("time", "24:00")).toBeNull();
});
test("min, max and step use the HTML step base, including negative dates", () => {
  const options = { type: "date" as const, min: "1969-12-25", max: "1970-01-03", step: "2" };
  expect(dateValueError("1969-12-27", options)).toBeNull();
  expect(dateValueError("1969-12-28", options)).toContain("steps");
  expect(dateValueError("1970-01-04", options)).toContain("through");
  expect(
    dateValueError("1970-01-02", { type: "date", step: "2", stepBase: "1970-01-02" }),
  ).toBeNull();
  expect(dateValueError("", options)).toBeNull();
  expect(dateValueError("1970-01-02", { type: "date", step: "0x2" })).toBeNull();
});
test("time ranges may wrap midnight and fractional steps retain milliseconds", () => {
  const options = { type: "time" as const, min: "22:00", max: "02:00" };
  expect(dateValueError("23:00", options)).toBeNull();
  expect(dateValueError("01:00", options)).toBeNull();
  expect(dateValueError("12:00", options)).not.toBeNull();
  expect(dateValueError("00:00:00.125", { type: "time", step: "0.125" })).toBeNull();
  expect(dateValueError("00:00:00.126", { type: "time", step: "0.125" })).toContain("steps");
  expect(dateValueError("00:00:00.126", { type: "time", step: "any" })).toBeNull();
});
