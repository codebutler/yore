import { expect, test } from "bun:test";
import { scopeName } from "../scopes.ts";
import { guestPrefix, guestUnit } from "./guest-program.ts";

test("a guest is told from the app that starts it, under the same entry of the Start menu", () => {
  const id = "executor.browser";
  // The desktop starts the entry's command, which is the app.
  expect(scopeName(id, "53fa6867").startsWith(guestPrefix(id))).toBe(false);
  expect(guestUnit(id).startsWith(guestPrefix(id))).toBe(true);
  // Its id stays where systemd and the portals read it.
  expect(guestUnit(id)).toMatch(/^app-[^-]+-executor\.browser-[0-9a-f]+\.scope$/);
  expect(guestUnit("executor.browser2").startsWith(guestPrefix(id))).toBe(false);
});
