import { expect, test } from "bun:test";
import { mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { leaveLoginLook, readLoginLook } from "./login-look.ts";

test("a session's look is the login screen's, and nothing but its owner's word counts", () => {
  const shared = mkdtempSync(join(tmpdir(), "yore-looks-"));
  const { uid } = userInfo();
  const mine = join(shared, String(uid));
  const look = () => readLoginLook(uid, shared);
  try {
    expect([look(), readLoginLook(null, shared)]).toEqual(["light", "light"]);
    leaveLoginLook("dark", shared);
    expect(look()).toBe("dark");
    // Another user's name on it.
    renameSync(mine, join(shared, String(uid + 1)));
    expect(readLoginLook(uid + 1, shared)).toBe("light");
    // Somewhere else, too long, another word.
    symlinkSync(join(shared, String(uid + 1)), mine);
    expect(look()).toBe("light");
    rmSync(mine);
    for (const text of [`dark${" ".repeat(20)}`, "darker", ""]) {
      writeFileSync(mine, text);
      expect(look()).toBe("light");
    }
    leaveLoginLook("dark", shared);
    leaveLoginLook("light", shared);
    expect(look()).toBe("light");
    // No folder for it.
    leaveLoginLook("dark", join(shared, "none"));
  } finally {
    rmSync(shared, { recursive: true, force: true });
  }
});
