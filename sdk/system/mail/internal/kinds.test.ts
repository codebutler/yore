import { expect, test } from "bun:test";
import { makeProgram, type Program } from "../../program/internal/program.ts";
import { checkLetterKind } from "./kinds.ts";

const kindsOf = (app: string) => (app === "calendar" ? ["calendar-invite"] : []);
const program = (spec: { app?: string; shipped?: boolean; trusted?: boolean }) =>
  makeProgram({ title: "Test", path: "/Home/Documents/Test", end: () => {}, ...spec });

/** Whether `who` may send a letter of `kind`. */
function may(who: Program | undefined, kind: string | null): boolean {
  try {
    checkLetterKind(who, kind, kindsOf);
    return true;
  } catch (error) {
    expect(String(error)).toContain("kinds its own app declares");
    return false;
  }
}

test("a program cannot send another app's kind", () => {
  expect(may(program({ app: "notes" }), "calendar-invite")).toBe(false);
  expect(may(program({}), "calendar-invite")).toBe(false);
});

test("a program sends its own app's kinds, and plain letters", () => {
  expect(may(program({ app: "calendar" }), "calendar-invite")).toBe(true);
  expect(may(program({ app: "notes" }), null)).toBe(true);
});

test("the desktop's own code and shipped apps are trusted like native apps", () => {
  expect(may(undefined, "calendar-invite")).toBe(true);
  expect(may(program({ shipped: true, app: "mail" }), "calendar-invite")).toBe(true);
  expect(may(program({ trusted: true }), "calendar-invite")).toBe(true);
});
