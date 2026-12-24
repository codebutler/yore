// Publishing a site whose folder holds items that answer late, or cannot be
// looked at.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bunRealFileOperations } from "../../sdk/platform/native/real-files.ts";
import { brokenLinks } from "../../sdk/platform/native/broken-links.fixture.ts";
import { isWaiting, sleepingFiles } from "../../sdk/platform/sleeping-files.fixture.ts";
import { bindFileSystem } from "../../sdk/system/files/internal/files-binding.ts";
import { createRealFileSystem } from "../../sdk/system/files/internal/real-file-system.ts";
import { mirrorTree } from "./store.ts";

let root = "";
let site = "";
let live = "";
let files: ReturnType<typeof sleepingFiles>;
let release = () => {};
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "yore-publish-")));
  site = join(root, "site");
  live = join(root, "live");
  await mkdir(join(site, "blog"), { recursive: true });
  await mkdir(join(live, "blog"), { recursive: true });
  for (const at of [site, live]) {
    await writeFile(join(at, "index.md"), "# Home");
    await writeFile(join(at, "blog/one.md"), "# One");
  }
  await writeFile(join(live, "old.md"), "# Old");
  await mkdir(join(root, "private"));
  await writeFile(join(root, "private/key.md"), "secret");
  await symlink(join(root, "private"), join(site, "far"));
  files = sleepingFiles({
    ...bunRealFileOperations(() => Promise.resolve(null)),
    homeDirectory: () => root,
  });
  release = bindFileSystem(
    createRealFileSystem({
      ops: files.ops,
      appDataRoot: join(root, "app-data"),
      closed: { yore: [] },
    }),
  );
});
afterEach(async () => {
  release();
  await rm(root, { recursive: true, force: true });
});
const published = async () => (await readdir(live, { recursive: true })).sort();

test("a link that answers late is waited for, and what it leads to is not published", async () => {
  files.sleep(join(site, "far"));
  const publishing = mirrorTree(site, live);
  expect(await isWaiting(publishing)).toBe(true);
  files.wake(join(site, "far"));
  expect((await publishing).removed).toBe(1);
  expect(await published()).toEqual(["blog", "blog/one.md", "index.md"]);
});

test("links that cannot be followed are not published, and hold up nothing", async () => {
  files.cut(join(site, "far"));
  const links = await brokenLinks(site, root);
  try {
    expect((await mirrorTree(site, live)).removed).toBe(1);
    expect(await published()).toEqual(["blog", "blog/one.md", "index.md"]);
  } finally {
    await links.open();
  }
});

test("a page or folder that cannot be looked at is not taken off the site", async () => {
  const before = await published();
  files.break(join(site, "blog"));
  const failed = await mirrorTree(site, live).then(() => "", String);
  expect(failed).toContain("EIO");
  expect(await published()).toEqual(before);
});
