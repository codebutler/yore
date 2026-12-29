import { expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { shareAssets } from "./share-assets.ts";

test("assets are put in place whole, and the same ones left alone", () => {
  const root = mkdtempSync(join(tmpdir(), "yore-assets-"));
  try {
    const [from, to] = [join(root, "from"), join(root, "to")];
    mkdirSync(join(from, "img"), { recursive: true });
    writeFileSync(join(from, "img/a.svg"), "one");
    writeFileSync(join(from, "b.txt"), "b");
    shareAssets(from, to);
    const { ino } = statSync(join(to, "b.txt"));
    writeFileSync(join(from, "img/a.svg"), "two");
    shareAssets(from, to);
    expect(readFileSync(join(to, "img/a.svg"), "utf8")).toBe("two");
    expect(statSync(join(to, "b.txt")).ino).toBe(ino);
    expect(readdirSync(join(to, "img"))).toEqual(["a.svg"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
