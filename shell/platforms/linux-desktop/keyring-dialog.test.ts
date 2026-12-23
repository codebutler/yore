import { expect, test } from "bun:test";
import { askedBy, newPasswordProblem } from "./keyring-dialog.ts";

test("a new password is the same twice, and none is said to be none", () => {
  expect(newPasswordProblem("a", "a", false)).toBe("");
  expect(newPasswordProblem("a", "b", true)).toContain("not the same");
  expect(newPasswordProblem("", "", false)).toContain("Without a password");
  expect(newPasswordProblem("", "", true)).toBe("");
});

test("who asks is said as far as it is known", () => {
  const process = "7@1";
  expect(askedBy({ keyring: true, program: "/usr/lib/oo7-daemon", process })).toBe(
    "The password keyring asks.",
  );
  const other = askedBy({ keyring: false, program: "/home/ada/oo7-daemon\n\n\u202egnp", process });
  expect(other).toBe("/home/ada/oo7-daemon gnp asks. It is not known to be the password keyring.");
  const updated = askedBy({ keyring: false, program: "/usr/lib/oo7-daemon (deleted)", process });
  expect(updated).toContain("oo7-daemon asks. It is not known");
  expect(updated).toContain("updated or removed. Log in again");
  const long = `/tmp/${"folder/".repeat(100)}oo7-daemon`;
  const cut = askedBy({ keyring: false, program: long, process });
  expect(cut).toMatch(/^\/tmp\/folder.*….*\/oo7-daemon asks\. It is not/u);
  expect(cut.length).toBeLessThan(190);
  expect(askedBy({ keyring: false, program: "", process: "" })).toContain("not known");
});
