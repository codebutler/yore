import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RealFolders } from "./within.ts";

let root = "";
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "yore-within-")));
  mkdirSync(join(root, "Papers"));
  symlinkSync(join(root, "Papers"), join(root, "way"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

test("a shared folder is known once it is found, by where it really is", async () => {
  let changes = 0;
  const places = new RealFolders(() => changes++);
  const given = [{ path: join(root, "way"), name: "Papers" }, { path: join(root, "gone") }];
  const looked = places.look(given.map(({ path }) => path));
  expect(places.of(given)).toEqual([]);
  expect(places.isAwaited(join(root, "way"))).toBe(true);
  await looked;
  expect(changes).toBe(2);
  expect(places.isAwaited(join(root, "way"))).toBe(false);
  expect(places.isAwaited(join(root, "gone"))).toBe(false);
  expect(places.of(given)).toEqual([{ path: join(root, "Papers"), name: "Papers" }]);

  // One that is gone by the next look is given no more.
  rmSync(join(root, "Papers"), { recursive: true });
  await places.look(given.map(({ path }) => path));
  expect(places.of(given)).toEqual([]);
});

test("a shared folder that leads to a hidden one is as if it were gone", async () => {
  mkdirSync(join(root, ".keys/Papers"), { recursive: true });
  symlinkSync(join(root, ".keys/Papers"), join(root, "taken"));
  const places = new RealFolders(() => {});
  const given = ["way", "taken", ".keys"].map((name) => ({ path: join(root, name) }));
  await places.look(given.map(({ path }) => path));
  expect(places.of(given)).toEqual([{ path: join(root, "Papers") }]);

  // The link leads elsewhere by the next look.
  rmSync(join(root, "way"));
  symlinkSync(join(root, ".keys"), join(root, "way"));
  await places.look(given.map(({ path }) => path));
  expect(places.of(given)).toEqual([]);
});
