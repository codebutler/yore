import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { formatRecordCondition, parseRecordCondition } from "./record-conditions.ts";

test("common validation rules round-trip through visual conditions", () => {
  const types = new Map([
    ["text", "String"],
    ["email", "String"],
  ]);
  for (const when of [
    'text.value.trim() != ""',
    'email.value == "" || email.value.contains("@")',
  ]) {
    const visual = parseRecordCondition(when);
    expect(visual).not.toBeNull();
    expect(
      formatRecordCondition(
        requiredFixtureValue(
          visual,
          "common validation rules round-trip through visual conditions requires visual",
        ),
        types,
      ),
    ).toBe(when);
  }
});

test("complex conditions remain custom instead of being rewritten", () => {
  expect(parseRecordCondition('text.value.startsWith("a")')).toBeNull();
});

test("a condition's text is written for Wren and read back", () => {
  const types = new Map([["text", "String"]]);
  for (const value of ["50% off", '%(System.print("ran"))', 'a "quoted" \\ slash', "\\%"]) {
    for (const check of ["contains", "equals"] as const) {
      const group = { join: "any" as const, conditions: [{ field: "text", check, value }] };
      const when = formatRecordCondition(group, types);
      expect(when).not.toMatch(/(?<!\\)%/);
      expect(parseRecordCondition(when)).toEqual(group);
    }
  }
});
