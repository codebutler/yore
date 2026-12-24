import { expect, test } from "bun:test";
import { intlLocale } from "../../format-locale.ts";
import { timeLocale } from "./formats.ts";

test("the C library's locales by the names Intl has", () => {
  expect(intlLocale("de_DE.UTF-8")).toBe("de-DE");
  expect(intlLocale("eo")).toBe("eo");
  expect(intlLocale("sr_RS.UTF-8@latin")).toBe("sr-Latn-RS");
  expect(intlLocale("de_DE@euro")).toBe("de-DE");
  for (const none of ["C", "C.UTF-8", "POSIX", ""]) expect(intlLocale(none)).toBeUndefined();
});

test("dates may be written in another language than the words", () => {
  expect(timeLocale({ LANG: "en_US.UTF-8", LC_TIME: "de_DE.UTF-8" })).toBe("de-DE");
  expect(timeLocale({ LANG: "en_US.UTF-8", LC_TIME: "" })).toBe("en-US");
  expect(timeLocale({ LANG: "en_US.UTF-8", LC_ALL: "C" })).toBeUndefined();
});
