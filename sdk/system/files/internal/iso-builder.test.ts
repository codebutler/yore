import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { chownSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildIsoFromDir } from "../../../../scripts/lib/iso-builder.ts";

// Rock Ridge records owners: an image must not depend on the group of the
// directory it was laid out in (the national Atlas discs did).
test("the image does not depend on the files' owner", () => {
  const groups = (process.getgroups?.() ?? []).filter((g) => g !== process.getgid?.());
  const work = mkdtempSync(join(tmpdir(), "iso-owner-"));
  try {
    const dir = join(work, "disc");
    mkdirSync(join(dir, "sub"), { recursive: true });
    writeFileSync(join(dir, "a.txt"), "a\n");
    writeFileSync(join(dir, "sub", "b.txt"), "b\n");
    const build = (name: string): Buffer => {
      const out = join(work, name);
      buildIsoFromDir({ volumeLabel: "OWNER", dir, out });
      return readFileSync(out);
    };
    const first = build("1.iso");
    if (groups.length === 0) return; // nothing to change the group to here
    for (const p of [dir, join(dir, "sub"), join(dir, "a.txt"), join(dir, "sub", "b.txt")])
      chownSync(
        p,
        requiredFixtureValue(process.getuid, "expected process.getuid")(),
        requiredFixtureValue(groups[0], "expected groups[0]"),
      );
    expect(build("2.iso").equals(first)).toBe(true);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
