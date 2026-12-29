import { expect, test } from "bun:test";
import {
  isLoginName,
  loginName,
  whyNotDemoted,
  whyNotRemoved,
  type ComputerUser,
} from "./computer-users.ts";

const user = (name: string, more: Partial<ComputerUser> = {}): ComputerUser => ({
  name,
  label: name,
  isYou: false,
  isLoggedIn: false,
  isAdministrator: false,
  picture: null,
  ...more,
});

test("neither you, nor who is logged in, nor the last administrator is removed", () => {
  const you = user("ada", { isYou: true, isLoggedIn: true, isAdministrator: true });
  const other = user("grace", { isAdministrator: true });
  const here = user("alan", { isLoggedIn: true });
  const plain = user("edsger");
  expect(whyNotRemoved(you, [you, other])).toContain("you");
  expect(whyNotRemoved(here, [you, here])).toContain("logged in");
  expect(whyNotRemoved(plain, [you, plain])).toBeNull();
  expect(whyNotRemoved(other, [you, other])).toBeNull();
  // Whoever looks is no administrator.
  const guest = user("alan", { isYou: true, isLoggedIn: true });
  expect(whyNotRemoved(other, [guest, other])).toContain("only administrator");
  expect(whyNotDemoted(you, [you, plain])).toContain("only administrator");
  expect(whyNotDemoted(you, [you, other])).toBeNull();
});

test("a name to log in with is made of what somebody is called", () => {
  expect(loginName("Ada Lövelace", [])).toBe("ada");
  expect(loginName("  Žofie", ["zofie", "zofie2"])).toBe("zofie3");
  expect(loginName("3 Wise Men", [])).toBe("wise");
  expect(loginName("李", [])).toBe("");
  for (const name of ["", "3pio", "Ada", "a b", "-x", "a".repeat(33), "root:x"])
    expect(isLoginName(name)).toBe(false);
  expect(isLoginName("ada_2-b")).toBe(true);
});
