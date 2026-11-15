import { expect, test } from "bun:test";
import {
  parseFactbookProfile,
  countryName,
  internetCountryCode,
  flattenField,
} from "./factbook-profile.js";

test("reads named country fields while rejecting missing or malformed paths", () => {
  const profile = parseFactbookProfile(
    JSON.stringify({
      Government: {
        "Country name": {
          "conventional short form": { text: "Example" },
          "conventional long form": { text: "Example Republic" },
        },
      },
      Communications: { "Internet country code": { text: ".ex" } },
    }),
  );
  expect(countryName(profile)).toBe("Example");
  expect(internetCountryCode(profile)).toBe(".ex");
  expect(
    countryName({
      Government: { "Country name": { "conventional long form": { text: "Long name" } } },
    }),
  ).toBe("Long name");
  for (const value of [
    null,
    {},
    { Government: 4 },
    { Government: { "Country name": { "conventional short form": { text: 4 } } } },
  ])
    expect(countryName(value)).toBeNull();
  expect(() => parseFactbookProfile("[]")).toThrow("profile object");
  expect(() => parseFactbookProfile("null")).toThrow("profile object");
});

test("flattens leaf text and nested values with the original section formatting", () => {
  expect(flattenField({ text: "Leaf", note: "Ignored" })).toBe("Leaf");
  expect(
    flattenField({ one: { text: "First" }, two: { nested: "Second" }, empty: null, count: 3 }),
  ).toBe("one: First; two: nested: Second");
  expect(flattenField(["First", { text: "Second" }])).toBe("0: First; 1: Second");
  expect(flattenField(false)).toBe("");
});
