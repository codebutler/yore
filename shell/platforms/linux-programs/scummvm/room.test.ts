import { expect, test } from "bun:test";
import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { roomIn } from "./room.ts";

test("the user's folders are shown, and nothing hidden, whatever leads to it", async () => {
  const folder = realpathSync(await mkdtemp(join(tmpdir(), "scummvm-")));
  const home = join(folder, "ann");
  const disk = join(folder, "media");
  try {
    for (const path of ["Games/sky", ".ssh", ".local/share/yore", "Library/mail", "setup/config"])
      await mkdir(join(home, path), { recursive: true });
    for (const path of ["games/queen", "x/.ssh", "x/bob/.config/keys"])
      await mkdir(join(disk, path), { recursive: true });
    for (const [name, to] of [
      ["keys", join(home, ".ssh")],
      ["mail", join(home, "Library/mail")],
      ["all", home],
      [".all", home],
      [".config", join(home, "setup/config")],
      ["up", folder],
      ["gone", join(home, "nowhere")],
      ["computer", "/"],
      ["settings", "/etc"],
      ["processes", "/proc"],
      ["session", "/run"],
      ["bobs", join(disk, "x/bob/.config/keys")],
      ["Disk", join(disk, "games")],
    ] as const)
      await symlink(to, join(home, name));

    const { shown, besides } = await roomIn(
      home,
      [join(home, "Library"), join(home, ".local/share/yore")],
      [disk],
    );
    expect([...shown].sort((a, b) => (a.to < b.to ? -1 : 1))).toEqual([
      { from: join(disk, "games"), to: join(home, "Disk") },
      { from: join(home, "Games"), to: join(home, "Games") },
    ]);
    expect(shown.some(({ writable }) => writable)).toBe(false);

    expect(await besides(join(home, "Games/sky"))).toEqual([]);
    const queen = join(disk, "games/queen");
    expect(await besides(queen)).toEqual([{ from: queen, to: queen }]);
    expect(await besides(`${queen}/`)).toEqual([{ from: queen, to: queen }]);
    // What ScummVM may have been made to write down.
    await symlink(join(home, ".ssh"), join(disk, "keys"));
    for (const place of [
      join(home, ".ssh"),
      `${home}/Games/../.ssh`,
      join(home, "setup/config"),
      join(disk, "keys"),
      home,
      join(disk, "x/.ssh"),
      join(disk, "x/bob/.config/keys"),
      disk,
      folder,
      "/",
      "/etc",
      "gone",
      ".",
    ])
      expect(await besides(place)).toBeNull();
  } finally {
    await rm(folder, { recursive: true });
  }
});

test("a disk with the home folder in it is not shown whole", async () => {
  const folder = realpathSync(await mkdtemp(join(tmpdir(), "scummvm-")));
  const home = join(folder, "disk/ann");
  try {
    await mkdir(join(home, "Library"), { recursive: true });
    await mkdir(join(home, ".ssh"));
    await symlink(join(folder, "disk"), join(home, "disk"));
    const { shown, besides } = await roomIn(home, [join(home, "Library")], [folder]);
    expect(shown).toEqual([]);
    for (const place of [join(folder, "disk"), join(home, ".ssh"), join(home, "Library")])
      expect(await besides(place)).toBeNull();
  } finally {
    await rm(folder, { recursive: true });
  }
});
