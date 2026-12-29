import { expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dutyOf, keepIn } from "./daemon.ts";

const fileOf = (said: string) => {
  const bytes = new TextEncoder().encode(said);
  return {
    length: bytes.length,
    read: (at: number, count: number) => Promise.resolve(bytes.slice(at, at + count)),
  };
};

test("a file handed back is kept beside one of the same name, never over it", async () => {
  const folder = mkdtempSync(join(tmpdir(), "yore-kept-"));
  try {
    const at = join(folder, "Downloads");
    expect(await keepIn(at, ".env", fileOf("1"))).toBe(join(at, ".env"));
    const second = await keepIn(at, ".env", fileOf("2"));
    expect(second).toBe(join(at, ".env 2"));
    expect(readFileSync(join(at, ".env"), "utf8")).toBe("1");
    expect(readFileSync(second, "utf8")).toBe("2");
    // One that cannot be read to its end leaves no part of it.
    const broken = { ...fileOf("3"), length: 9 };
    expect(await keepIn(at, "cut", broken).then(() => "kept", String)).toContain("ended early");
    expect(readdirSync(at).sort()).toEqual([".env", ".env 2"]);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("nothing of the user's is given to others unless logind has them logged in", () => {
  const duty = (presence: "here" | "gone" | "unknown", goesOn = true) =>
    dutyOf({ away: false, presence, goesOn });
  expect(duty("here")).toBe("whole");
  // The bus started it, or the desktop was killed, and only the services stay.
  expect(duty("gone")).toBe("away");
  expect(duty("gone", false)).toBe("nothing");
  expect(duty("unknown")).toBe("unshared");
  expect(dutyOf({ away: true, presence: "here", goesOn: true })).toBe("away");
});
