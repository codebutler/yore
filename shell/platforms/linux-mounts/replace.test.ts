import { expect, spyOn, test } from "bun:test";
import { asideOf } from "../../../sdk/platform/native/aside-name.ts";
import type { FileFacts } from "../../../sdk/platform/native/linux/fuse/files.ts";
import { YoreError } from "../../../sdk/std/errors.ts";
import { replaceInSteps, type Steps } from "./replace.ts";

spyOn(console, "warn").mockImplementation(() => {});

/** Files by their paths; `before` runs before each step, and can throw. */
function setup(before: (step: string, files: Map<string, string>) => void = () => {}) {
  const files = new Map([
    ["/f/.part", "newer"],
    ["/f/a.txt", "old"],
  ]);
  const steps: Steps = {
    move(from, to) {
      return Promise.resolve().then(() => {
        before(`move ${from}`, files);
        const held = files.get(from);
        if (held === undefined) throw new YoreError(from, "ENOENT");
        if (files.has(to)) throw new YoreError(to, "EEXIST");
        files.delete(from);
        files.set(to, held);
      });
    },
    look(path) {
      return Promise.resolve().then((): FileFacts | null => {
        before(`look ${path}`, files);
        const held = files.get(path);
        return held === undefined ? null : { kind: "file", size: held.length, modifiedAt: 0 };
      });
    },
    remove(path) {
      return Promise.resolve().then(() => {
        before(`remove ${path}`, files);
        files.delete(path);
      });
    },
  };
  const told: string[] = [];
  const replace = () =>
    replaceInSteps(steps, "/f/.part", "/f/a.txt", (_path, aside) => told.push(aside)).then(
      () => null,
      (error: unknown) => (error as { code?: unknown }).code,
    );
  return { files, told, replace };
}
const ASIDE = /^\/f\/a\.[0-9a-f]{8}\.txt$/;

test("wherever the connection is lost, both files are still there, under names that are seen", async () => {
  const count = { steps: 0 };
  await setup(() => {
    count.steps++;
  }).replace();
  for (let last = 0; last < count.steps; last++) {
    let nth = 0;
    const { files, told, replace } = setup(() => {
      if (nth++ >= last) throw new YoreError("The connection was lost", "ENOTCONN");
    });
    await replace();
    expect([...files.values()].sort()).toEqual(["newer", "old"]);
    const old = [...files].find(([, held]) => held === "old")?.[0] ?? "";
    // Its own name, or the one the user is told.
    if (old !== "/f/a.txt") {
      expect(old).toMatch(ASIDE);
      expect(told).toEqual([old]);
    }
  }
});

test("a file that came to the name meanwhile stays, and the user hears the other name", async () => {
  const { files, told, replace } = setup((step, all) => {
    if (step === "move /f/.part") all.set("/f/a.txt", "somebody's");
  });
  expect(await replace()).toBe("EEXIST");
  expect([...files.values()].sort()).toEqual(["newer", "old", "somebody's"]);
  expect(told).toHaveLength(1);
  expect(files.get(told[0] ?? "")).toBe("old");
});

test("what is not seen to be as it was is not deleted", async () => {
  const { files, told, replace } = setup((step, all) => {
    // Somebody writes into it under its other name.
    if (step === "look /f/a.txt" && all.get("/f/a.txt") === "newer")
      for (const [path, held] of all) if (held === "old") all.set(path, "changed");
  });
  expect(await replace()).toBeNull();
  expect(files.get("/f/a.txt")).toBe("newer");
  expect(told).toHaveLength(1);
  expect(files.get(told[0] ?? "")).toBe("changed");
});

test("one that is deleted, though the answer was lost, is not told", async () => {
  const { files, told, replace } = setup((step, all) => {
    if (!step.startsWith("remove")) return;
    all.delete(step.slice("remove ".length));
    throw new YoreError("The server isn’t responding", "ETIMEDOUT");
  });
  expect(await replace()).toBeNull();
  expect([...files]).toEqual([["/f/a.txt", "newer"]]);
  expect(told).toEqual([]);
});

test("the other name shows the first one, and fits", () => {
  expect(asideOf("Letter.txt")).toMatch(/^Letter\.[0-9a-f]{8}\.txt$/);
  expect(asideOf("Notes")).toMatch(/^Notes\.[0-9a-f]{8}$/);
  const long = asideOf(`${"é".repeat(125)}.txt`);
  expect(Buffer.byteLength(long)).toBeLessThanOrEqual(240);
  expect(long).toMatch(/^é+\.[0-9a-f]{8}\.txt$/);
});
