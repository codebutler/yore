import { expect, test } from "bun:test";
import { formatsSample, localeName } from "./names.ts";

test("a language is named in English and by itself", () => {
  expect(localeName("de_DE.UTF-8")).toEqual({ label: "German (Germany)", own: "Deutsch" });
  expect(localeName("en_US.UTF-8")).toEqual({ label: "English (United States)", own: "" });
  expect(localeName("ca_ES.UTF-8@valencia").label).toContain("valencia");
  expect(localeName("C.UTF-8").label).toBe("None");
});

test("the example is what the formats write", () => {
  const at = new Date(2026, 11, 23, 14, 5);
  expect(formatsSample("de_DE.UTF-8", at)).toBe("Mittwoch, 23. Dezember 2026\n14:05\n1.234.567,80");
  expect(formatsSample("en_US.UTF-8", at)).toBe(
    "Wednesday, December 23, 2026\n2:05 PM\n1,234,567.80",
  );
});
