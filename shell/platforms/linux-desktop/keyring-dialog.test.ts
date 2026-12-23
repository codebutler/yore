import { expect, test } from "bun:test";
import { askedBy, newPasswordProblem } from "./keyring-dialog.ts";

test("a new password is the same twice, and none is said to be none", () => {
  expect(newPasswordProblem("a", "a", false)).toBe("");
  expect(newPasswordProblem("a", "b", true)).toContain("not the same");
  expect(newPasswordProblem("", "", false)).toContain("Without a password");
  expect(newPasswordProblem("", "", true)).toBe("");
});

test("who asks is said as far as it is known", () => {
  expect(askedBy({ keyring: true, program: "oo7-daemon" })).toBe(
    "The password keyring asks (oo7-daemon)",
  );
  for (const program of ["pinentry-gnome3", ""])
    expect(askedBy({ keyring: false, program })).toContain("not the password keyring");
});
