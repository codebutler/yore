import { expect, test } from "bun:test";
import { fieldsOf, momentOf, zoneOffset, zonePlace } from "./zones.ts";

test("a zone is a place somewhere", () => {
  expect(zonePlace("Europe/Berlin")).toEqual({ place: "Berlin", region: "Europe" });
  expect(zonePlace("America/Argentina/Buenos_Aires")).toEqual({
    place: "Buenos Aires",
    region: "Argentina, America",
  });
  expect(zonePlace("UTC")).toEqual({ place: "UTC", region: "" });
});

test("its distance from Greenwich goes by the season", () => {
  expect(zoneOffset("Europe/Berlin", Date.UTC(2026, 0, 10))).toBe("UTC+1");
  expect(zoneOffset("Europe/Berlin", Date.UTC(2026, 6, 10))).toBe("UTC+2");
  expect(zoneOffset("Asia/Kolkata", 0)).toBe("UTC+5:30");
  expect(zoneOffset("Moon/Base", 0)).toBe("");
});

test("the fields say a moment, or none", () => {
  const at = new Date(2027, 1, 3, 4, 5);
  expect(fieldsOf(at)).toEqual({ date: "2027-02-03", time: "04:05" });
  expect(momentOf("2027-02-03", "04:05")).toEqual(at);
  expect(momentOf("2027-02-30", "04:05")).toBeNull();
  expect(momentOf("2027-02-03", "25:00")).toBeNull();
  expect(momentOf("", "")).toBeNull();
});
