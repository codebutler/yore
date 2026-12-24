import { expect, test } from "bun:test";
import { closeSync, mkdtempSync, realpathSync } from "node:fs";
import { mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bindVfsFolders } from "../../../../sdk/system/testing/internal/folders.ts";
import {
  holdAnyFolder,
  holdFile,
  holdFolder,
  isItself,
  moveInto,
  putInto,
  removeHeld,
  replaceHeld,
} from "./held.ts";

// An open folder is asked where it is through /proc.
const linux = test.if(process.platform === "linux");

async function places(work: (it: { guest: string; ours: string }) => Promise<void>) {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "yore-held-")));
  const [guest, ours] = [join(folder, "guest"), join(folder, "ours")];
  await mkdir(guest);
  await mkdir(ours);
  await writeFile(join(ours, "secret"), "secret");
  try {
    await work({ guest, ours });
  } finally {
    await rm(folder, { recursive: true });
  }
}

linux("a folder that became a link is not given to a sandbox", () =>
  places(async ({ guest, ours }) => {
    await mkdir(join(guest, "real/deep"), { recursive: true });
    closeSync(holdFolder(join(guest, "real/deep"), ours));
    await symlink(ours, join(guest, "game"));
    await mkdir(join(ours, "deep"));
    expect(() => holdFolder(join(guest, "game"), ours)).toThrow("link");
    expect(() => holdFolder(join(guest, "game/deep"), ours)).toThrow("link");
  }),
);

linux("a program is not given a folder that came to hold other things", () =>
  places(async ({ guest, ours }) => {
    const [game, kept] = [join(guest, "game"), join(ours, "kept")];
    for (const path of [game, kept]) await mkdir(path);
    const release = bindVfsFolders({
      folderKind: (path) => (path === guest || path.startsWith(ours) ? "wide" : null),
    });
    try {
      closeSync(holdFolder(game, ours));
      expect(() => holdFolder(guest, ours)).toThrow("a folder of its own");
      // The app's own is in a private place, and a document's folder is wide.
      closeSync(holdFolder(kept, ours));
      closeSync(holdAnyFolder(guest));
    } finally {
      release();
    }
  }),
);

linux("a link in a guest's folder is not read", () =>
  places(async ({ guest, ours }) => {
    await symlink(join(ours, "secret"), join(guest, "file"));
    await symlink(ours, join(guest, "folder"));
    await writeFile(join(guest, "own"), "own");
    for (const name of ["file", "folder/secret"]) {
      expect(await isItself(join(guest, name))).toBe(false);
      expect(holdFile(join(guest, name))).rejects.toThrow();
    }
    const own = await holdFile(join(guest, "own"));
    expect(await own.readFile("utf8")).toBe("own");
    await own.close();
  }),
);

linux("a file is replaced, and what a link of its name leads to is not", () =>
  places(async ({ guest, ours }) => {
    const file = join(guest, "settings");
    for (const name of ["settings", "settings.new"])
      await symlink(join(ours, "secret"), join(guest, name));
    await replaceHeld(guest, file, "new");
    expect(await readFile(file, "utf8")).toBe("new");
    expect(await readFile(join(ours, "secret"), "utf8")).toBe("secret");
    expect(await readdir(guest)).toEqual(["settings"]);
  }),
);

linux("what comes takes a free name, and leaves the folder through no link", () =>
  places(async ({ guest, ours }) => {
    const come = async (folder: string) => {
      await writeFile(join(ours, "new"), "new");
      return moveInto(guest, folder, "Lode.bin", [
        { path: join(ours, "new"), called: (name) => name },
      ]);
    };
    // One that leads nowhere is in the way too.
    await symlink(join(ours, "not there"), join(guest, "Lode.bin"));
    expect(await come(guest)).toBe("Lode 2.bin");
    expect(await readFile(join(guest, "Lode 2.bin"), "utf8")).toBe("new");
    await symlink(ours, join(guest, "Disks"));
    expect(come(join(guest, "Disks"))).rejects.toThrow("link");
    expect((await readdir(ours)).sort()).toEqual(["new", "secret"]);
  }),
);

linux("a copy takes the place of a link, and not of what it leads to", () =>
  places(async ({ guest, ours }) => {
    const help = join(ours, "readme.hlp");
    await writeFile(help, "help");
    const put = () => putInto(guest, "readme.hlp", help, join(ours, "aside"));
    await symlink("../ours/secret", join(guest, "readme.hlp"));
    await put();
    expect(await readFile(join(ours, "secret"), "utf8")).toBe("secret");
    expect(await isItself(join(guest, "readme.hlp"))).toBe(true);
    // The next one of that name replaces it.
    await writeFile(help, "more");
    await put();
    expect(await readFile(join(guest, "readme.hlp"), "utf8")).toBe("more");
    await rm(guest, { recursive: true });
    await symlink(ours, guest);
    await put().then(
      () => expect.unreachable(),
      () => undefined,
    );
    expect((await readdir(ours)).sort()).toEqual(["readme.hlp", "secret"]);
  }),
);

linux("what a guest made of a file goes, and not what a link in it leads to", () =>
  places(async ({ guest, ours }) => {
    await mkdir(join(guest, "list/deep"), { recursive: true });
    await symlink(ours, join(guest, "list/deep/link"));
    await removeHeld(join(guest, "list"));
    await symlink(ours, join(guest, "list"));
    // Nothing is reached through it, and it goes itself.
    const said = await removeHeld(join(guest, "list/secret")).catch(String);
    expect(said).toContain("link");
    await removeHeld(join(guest, "list"));
    await removeHeld(join(guest, "list"));
    expect(await readdir(guest)).toEqual([]);
    expect(await readFile(join(ours, "secret"), "utf8")).toBe("secret");
  }),
);
