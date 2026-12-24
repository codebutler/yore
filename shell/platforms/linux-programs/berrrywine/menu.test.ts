import { expect, test } from "bun:test";
import { menuName } from "./menu.ts";

test("an installer's names fit the Start menu", () => {
  expect(menuName("Paint Shop Pro 5.LNK")).toBe("Paint Shop Pro 5");
  expect(menuName(`${"a".repeat(60)}.lnk`)).toBe("a".repeat(60));
  expect(menuName(`${"a".repeat(200)}.lnk`)).toBe(`${"a".repeat(60)}…`);
  // Neither lines of its own nor letters that turn the others around.
  expect(menuName("Settings\n\u202Eexe.lnk")).toBe("Settings exe");
  expect(menuName("a\u200Fb.lnk")).toBe("ab");
  expect(menuName(" \t\u200B.lnk")).toBe("Program");
});
