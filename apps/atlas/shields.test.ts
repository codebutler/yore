import { expect, test } from "bun:test";
import { plainText, Run } from "../../sdk/gui/styled-text.ts";
import { roadLabel, shieldRun, shieldSpec } from "./shields.ts";

test("an Interstate is the blue shield, spoken in full", () => {
  const road = { kind: "I" as const, number: "80", name: "80" };
  expect(shieldSpec(road)).toEqual({
    icon: "shield-interstate",
    label: "80",
    spoken: "Interstate 80",
  });
  const value = shieldRun(road);
  expect(value).toBeInstanceOf(Run);
  expect(plainText(value)).toBe("80");
});

test("a US route is the US badge", () => {
  const road = { kind: "US" as const, number: "30", name: "30" };
  expect(shieldSpec(road)).toEqual({ icon: "shield-us", label: "30", spoken: "US Route 30" });
});

test("a state route is the oval", () => {
  const road = { kind: "S" as const, number: "1", name: "1" };
  expect(shieldSpec(road)).toEqual({ icon: "shield-state", label: "1", spoken: "State Route 1" });
});

test("a road with only a name is its name", () => {
  expect(shieldSpec({ kind: "O", name: "Lincoln Hwy" })).toBeNull();
  expect(shieldRun({ kind: "O", name: "Lincoln Hwy" })).toBe("Lincoln Hwy");
  // A numbered kind with no number is its name too.
  expect(shieldRun({ kind: "US", name: "Main St" })).toBe("Main St");
  // A ferry is never a shield.
  expect(shieldRun({ kind: "F", number: "5", name: "5" })).toBe("5");
});

test("a road as sign text", () => {
  expect(roadLabel({ kind: "I", number: "25", name: "25" })).toBe("I-25");
  expect(roadLabel({ kind: "US", number: "6", name: "6" })).toBe("US 6");
  expect(roadLabel({ kind: "S", number: "1", name: "1" })).toBe("SR 1");
  expect(roadLabel({ kind: "O", name: "Ocean Hwy" })).toBe("Ocean Hwy");
});
