// A program cannot have Mail put another app's kind on a letter by calling
// its compose verb: a `mailKind` argument must be a kind the CALLER's app
// declares, whatever the app answering the verb may send itself.

import { expect, test } from "bun:test";
import { makeProgram, programSpec } from "../../program/internal/program.ts";
import { checkVerbMailKinds } from "./verb-kinds.ts";

const compose = {
  args: { to: { type: "string", optional: true }, kind: { type: "mailKind", optional: true } },
};
const kindsOf = (app: string) =>
  app === "calendar" ? ["calendar-invite"] : app === "planner" ? ["planner-plan"] : [];
const caller = (spec: { app?: string; shipped?: boolean; trusted?: boolean }) =>
  programSpec(makeProgram({ title: "X", path: "/Home/Documents/X", end: () => {}, ...spec }));

function allowed(who: ReturnType<typeof caller> | null, args: Record<string, string>): boolean {
  try {
    checkVerbMailKinds(compose, args, who, kindsOf);
    return true;
  } catch (error) {
    expect((error as { code?: string }).code).toBe("PERMISSION_DENIED");
    return false;
  }
}

test("program X without the kind cannot pass Calendar's kind to compose", () => {
  expect(allowed(caller({ app: "notes" }), { kind: "calendar-invite" })).toBe(false);
  expect(allowed(caller({}), { kind: "calendar-invite" })).toBe(false);
  // Shipped is not enough: a shipped app passes only its own kinds.
  expect(allowed(caller({ app: "cards", shipped: true }), { kind: "calendar-invite" })).toBe(false);
});

test("Calendar's own code, and a program whose app declares the kind, still can", () => {
  // The desktop's own code (Calendar and Atlas are TypeScript apps).
  expect(allowed(null, { kind: "calendar-invite" })).toBe(true);
  expect(allowed(caller({ app: "planner" }), { kind: "planner-plan" })).toBe(true);
  expect(allowed(caller({ trusted: true }), { kind: "calendar-invite" })).toBe(true);
});

test("a plain letter, and arguments that are not mail kinds, are untouched", () => {
  expect(allowed(caller({ app: "notes" }), { to: "a".repeat(64) })).toBe(true);
  expect(allowed(caller({ app: "notes" }), { kind: "" })).toBe(true);
  // A verb whose `kind` argument is an ordinary string.
  expect(() => {
    checkVerbMailKinds(
      { args: { kind: "string" } },
      { kind: "calendar-invite" },
      caller({}),
      kindsOf,
    );
  }).not.toThrow();
});
