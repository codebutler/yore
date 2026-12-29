import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bunRealFileOperations } from "../../platform/native/real-files.ts";
import { bindFileSystem } from "./internal/files-binding.ts";
import { createRealFileSystem } from "./internal/real-file-system.ts";
import { throughLink } from "./links.ts";

let home = "";
let unbind = () => {};
beforeAll(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), "yore-links-")));
  await mkdir(join(home, "Public/Sub"), { recursive: true });
  await writeFile(join(home, "Public/a"), "");
  await symlink(home, join(home, "Public/up"));
  await symlink(join(home, "not-there"), join(home, "Public/dangling"));
  const ops = { ...bunRealFileOperations(), homeDirectory: () => home };
  unbind = bindFileSystem(
    createRealFileSystem({ ops, appDataRoot: join(home, ".data"), closed: { yore: [] } }),
  );
});
afterAll(async () => {
  unbind();
  await rm(home, { recursive: true, force: true });
});

test("a way through a link is told, whatever the link leads to", async () => {
  const through = (path: string, root = "Public") =>
    throughLink(join(home, path), `${home}/${root}`);
  expect(await through("Public")).toBe(false);
  expect(await through("Public/a")).toBe(false);
  expect(await through("Public/new")).toBe(false);
  expect(await through("Public/Sub/new/deeper")).toBe(false);
  expect(await through("Public/up")).toBe(true);
  expect(await through("Public/up/Public/a")).toBe(true);
  // To write there would make the file it names.
  expect(await through("Public/dangling")).toBe(true);
  expect(await through("Public/dangling/new")).toBe(true);
  expect(await through("Public/a", "Public/")).toBe(false);
  expect(await through("Public/up", "Public/")).toBe(true);
  expect(await through("elsewhere")).toBe(true);
});
