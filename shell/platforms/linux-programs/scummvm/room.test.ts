import { expect, test } from "bun:test";
import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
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
      join(home, "Pictures"),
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

/** What is shown of a home folder with these files and links, by path in there. */
async function shownOf(
  files: readonly string[],
  links: Readonly<Record<string, string>>,
  pictures = "Pictures",
) {
  const home = join(realpathSync(await mkdtemp(join(tmpdir(), "scummvm-"))), "ann");
  try {
    for (const path of files) {
      await mkdir(dirname(join(home, path)), { recursive: true });
      await writeFile(join(home, path), "x");
    }
    for (const [name, to] of Object.entries(links)) await symlink(join(home, to), join(home, name));
    const { shown, besides } = await roomIn(home, [], join(home, pictures), []);
    for (const { from, to } of shown)
      expect([to, from]).toEqual([to, from === "/dev/null" ? from : to]);
    for (const [at, { from, to }] of shown.entries())
      // It comes after the folder it is in, or that would lie over it.
      if (from === "/dev/null")
        expect(shown.slice(0, at).some((it) => to.startsWith(`${it.to}/`))).toBe(true);
    for (const to of Object.values(links)) {
      const folder = await besides(join(home, dirname(to)));
      const isShown = shown.some((it) => join(home, to).startsWith(`${it.to}/`));
      expect([to, folder]).toEqual([to, isShown ? [] : null]);
    }
    return shown
      .map(({ from, to }) => relative(home, to) + (from === "/dev/null" ? " (empty)" : ""))
      .sort();
  } finally {
    await rm(dirname(home), { recursive: true });
  }
}

test("a portrait among the pictures is empty, and the pictures are shown", async () => {
  const files = ["Games/sky", "Pictures/faces/me.png", "Pictures/sea.png"];
  const portrait = "Pictures/faces/me.png";
  expect(await shownOf(files, { ".face": portrait, ".face.icon": portrait })).toEqual([
    "Games",
    "Pictures",
    "Pictures/faces/me.png (empty)",
  ]);
});

test("every other hidden link to a file hides the folder it leads into", async () => {
  const files = ["Games/sky", "Pictures/me.png", "Pictures/notes", "dotfiles/bashrc", "art/me.png"];
  const hidden = (links: Readonly<Record<string, string>>, pictures?: string) =>
    shownOf(files, links, pictures).then((shown) =>
      ["Games", "Pictures", "art", "dotfiles"].filter((it) => !shown.includes(it)),
    );
  expect(await hidden({})).toEqual([]);
  expect(await hidden({ ".bashrc": "dotfiles/bashrc" })).toEqual(["dotfiles"]);
  expect(await hidden({ ".other": "Pictures/me.png" })).toEqual(["Pictures"]);
  expect(await hidden({ ".face": "Pictures/me.png", ".other": "Pictures/me.png" })).toEqual([
    "Pictures",
  ]);
  // No picture, not among the pictures, or no folder for them.
  expect(await hidden({ ".face": "Pictures/notes" })).toEqual(["Pictures"]);
  expect(await hidden({ ".face": "art/me.png" })).toEqual(["art"]);
  expect(await hidden({ ".face": "art/me.png" }, ".")).toEqual(["art"]);
});

test("a disk with the home folder in it is not shown whole", async () => {
  const folder = realpathSync(await mkdtemp(join(tmpdir(), "scummvm-")));
  const home = join(folder, "disk/ann");
  try {
    await mkdir(join(home, "Library"), { recursive: true });
    await mkdir(join(home, ".ssh"));
    await symlink(join(folder, "disk"), join(home, "disk"));
    const { shown, besides } = await roomIn(home, [join(home, "Library")], home, [folder]);
    expect(shown).toEqual([]);
    for (const place of [join(folder, "disk"), join(home, ".ssh"), join(home, "Library")])
      expect(await besides(place)).toBeNull();
  } finally {
    await rm(folder, { recursive: true });
  }
});
