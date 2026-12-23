import { expect, test } from "bun:test";
import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { besides, shownOf } from "./room.ts";

test("the user's folders are shown, and nothing hidden, whatever leads to it", async () => {
  const folder = realpathSync(await mkdtemp(join(tmpdir(), "scummvm-")));
  const home = join(folder, "ann");
  try {
    for (const path of ["Games/sky", ".ssh", ".local/share/yore", "Library/mail"])
      await mkdir(join(home, path), { recursive: true });
    await mkdir(join(folder, "disk/queen"), { recursive: true });
    for (const [name, to] of [
      ["keys", ".ssh"],
      ["mail", "Library/mail"],
      ["all", "."],
      ["up", ".."],
      ["gone", "nowhere"],
    ] as const)
      await symlink(join(home, to), join(home, name));
    await symlink(join(folder, "disk"), join(home, "Disk"));

    const shown = await shownOf(home, [join(home, "Library"), join(home, ".local/share/yore")]);
    expect(shown.toSorted((a, b) => (a.to < b.to ? -1 : 1))).toEqual([
      { from: join(folder, "disk"), to: join(home, "Disk") },
      { from: join(home, "Games"), to: join(home, "Games") },
    ]);
    expect(shown.some(({ writable }) => writable)).toBe(false);

    const disks = [join(folder, "disk")];
    expect(await besides(join(home, "Games/sky"), shown, disks)).toEqual([]);
    const queen = join(folder, "disk/queen");
    expect(await besides(queen, shown, disks)).toEqual([{ from: queen, to: queen }]);
    // What ScummVM may have been made to write down.
    await symlink(join(home, ".ssh"), join(folder, "disk/keys"));
    for (const place of [join(home, ".ssh"), join(folder, "disk/keys"), home, "/", folder, "gone"])
      expect(await besides(place, shown, disks)).toBeNull();
  } finally {
    await rm(folder, { recursive: true });
  }
});
