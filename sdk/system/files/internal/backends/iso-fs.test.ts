import { test, expect } from "bun:test";
import { buildIso } from "../../../../../scripts/lib/iso-builder.ts";
import { parseIso } from "../iso9660.ts";
import { createIsoFs } from "./iso-fs.ts";

async function makeFs() {
  const image = buildIso({
    volumeLabel: "TEST",
    files: { "/readme.txt": "hello", "/docs/a.md": "# a" },
  });
  const blob = new Blob([image]);
  const parsed = await parseIso(blob);
  return createIsoFs({ blob, parsed, key: "1", rootName: "Test Disc" });
}

test("list / stat / readBlob", async () => {
  const fs = await makeFs();
  const root = await fs.list("/");
  expect(root.map((e) => e.name).sort()).toEqual(["docs", "readme.txt"]);
  const readme = await fs.stat("/readme.txt");
  expect(readme).toMatchObject({ type: "file", size: 5, mime: "text/plain" });
  expect(readme._lba).toBeUndefined();
  expect(await (await fs.readBlob("/readme.txt")).text()).toBe("hello");
  expect(await (await fs.readBlob("/docs/a.md")).text()).toBe("# a");
  const rootStat = await fs.stat("/");
  expect(rootStat).toMatchObject({ type: "folder", name: "Test Disc", icon: "px-cd" });
});

test("read-only + ids + errors", async () => {
  const fs = await makeFs();
  expect(fs.isWritablePath("/anything")).toBe(false);
  const rec = await fs.stat("/docs/a.md");
  expect(fs.ownsId(rec.id)).toBe(true);
  expect(await fs.statById(rec.id)).toMatchObject({ name: "a.md" });
  expect(await fs.pathFor(rec.id)).toBe("/docs/a.md");
  {
    expect(fs.list("/missing")).rejects.toMatchObject({ code: "ENOENT" });
    await Promise.resolve();
  }
  {
    expect(fs.readBlob("/docs")).rejects.toMatchObject({ code: "EISDIR" });
    await Promise.resolve();
  }
});
