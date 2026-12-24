import { expect, test } from "bun:test";
import { askedBy, newPasswordProblem } from "./keyring-dialog.ts";

test("a new password is the same twice, and none is said to be none", () => {
  const problem = (first: string, second: string, warned: boolean) =>
    newPasswordProblem(first, second, warned, "Create");
  expect(problem("a", "a", false)).toBe("");
  expect(problem("a", "b", true)).toBe("The passwords don’t match.");
  expect(problem("", "", false)).toContain("unprotected? Press Create again");
  expect(problem("", "", true)).toBe("");
});

test("who asks is said as far as it is known", () => {
  const process = "7@1";
  const asked = (program: string, kind: "password" | "confirm" = "password") =>
    askedBy({ keyring: false, program, process }, kind);
  expect(
    askedBy({ keyring: true, program: "/usr/lib/oo7-daemon", process }, "password"),
  ).toBeNull();
  const other = asked("/home/ada/oo7-daemon\n\n\u202egnp");
  expect(other?.asks).toBe(
    "“oo7-daemon gnp” wants a password.\n\nIt is not your password keyring. Don’t enter your login password.",
  );
  expect(other?.path).toBe("/home/ada/oo7-daemon gnp");
  expect(asked("/home/ada/ask", "confirm")?.asks).toContain("not your password keyring");
  const updated = asked("/usr/lib/oo7-daemon (deleted)");
  expect(updated?.asks).toContain("“oo7-daemon”");
  expect(updated?.asks).toContain("updated or removed. Log out and in again");
  const cut = asked(`/tmp/${"folder/".repeat(100)}oo7-daemon`);
  expect(cut?.path).toMatch(/^\/tmp\/folder.*….*\/oo7-daemon$/u);
  expect(cut?.path.length).toBeLessThan(130);
  expect(asked("")?.asks).toContain("An unknown program");
});
