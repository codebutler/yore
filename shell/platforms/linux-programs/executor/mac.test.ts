import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { engineFolders, folderOnDisk, inHome, macCommand, privatePlaces } from "./mac.ts";

const at = realpathSync(mkdtempSync(join(tmpdir(), "yore-mac-")));
afterAll(() => {
  rmSync(at, { recursive: true });
});

test("hidden files, and what they are links to, are private", async () => {
  const home = join(at, "home");
  for (const it of ["home/.ssh", "home/Games", "home/setup/config", "data/yore", "run/user"])
    mkdirSync(join(at, it), { recursive: true });
  symlinkSync("setup/config", join(home, ".config"));
  symlinkSync("nowhere", join(home, ".gone"));
  symlinkSync(".", join(home, ".all"));
  symlinkSync("/usr", join(home, ".usr"));
  symlinkSync(join(at, "run/user"), join(home, ".run"));
  expect((await privatePlaces(home, [join(at, "data/yore")], join(at, "run/user"))).sort()).toEqual(
    [join(at, "data/yore"), join(home, ".ssh"), join(home, "setup/config")],
  );
});

// The program is told "saved", and it would be gone with the program. The folder
// it is in is opened through /proc.
test.if(process.platform === "linux")(
  "a program with the user's files can save nothing where it would be lost",
  async () => {
    const [user, secret] = [join(at, "user"), join(at, "user/setup")];
    for (const it of ["user/setup", "user/Lode"]) mkdirSync(join(at, it), { recursive: true });
    const mac = await macCommand({
      start: {
        access: "files",
        path: join(user, "Lode/Lode Runner"),
        guestPath: null,
        folder: join(user, "Lode"),
        profile: "lode",
        mounts: () => [],
        unchanged: () => Promise.resolve(true),
        ended: () => Promise.resolve(),
      },
      id: "yore.lode",
      name: "Lode Runner",
      args: [],
      sound: false,
      at: join(at, "Systems/lode"),
      disk: join(at, "Mac"),
      home: user,
      hidden: [secret],
      looks: "/looks",
      runtime: join(at, "run"),
      mark: "1",
      token: "",
    });
    try {
      const { command } = mac;
      const text = command.join(" ");
      const disk = "/mnt/Macintosh HD";
      for (const place of [secret, `${disk}/Home/setup`]) {
        const cover = ` --tmpfs ${place} --remount-ro ${place} `;
        expect(text).toContain(cover);
        // Else it would be put over the cover.
        expect(text.indexOf(cover)).toBeGreaterThan(text.indexOf(`${disk}/Home `));
      }
      // The top of the disk, once all that is on it is there.
      const mounts = command.slice(0, command.indexOf("--"));
      const last = mounts.lastIndexOf("--remount-ro");
      expect(mounts[last + 1]).toBe("/mnt");
      expect(mounts.slice(last + 2)).toEqual(["--chdir", "/"]);
    } finally {
      mac.close();
    }
  },
);

test("the home folder is on the disk, but for what is hidden", () => {
  const hidden = ["/home/ann/.local/share/yore"];
  expect(inHome("/home/ann/Games/Lode", "/home/ann", hidden)).toBe("Home/Games/Lode");
  expect(inHome("/home/ann", "/home/ann", hidden)).toBe("Home");
  expect(inHome("/home/ann/.local/share/yore/executor/Mac", "/home/ann", hidden)).toBeNull();
  expect(inHome("/home/anna/Lode", "/home/ann", hidden)).toBeNull();
  expect(inHome("/run/media/ann/STICK", "/home/ann", hidden)).toBeNull();
});

test("a program's folder takes the place of nothing else on the disk", () => {
  expect(folderOnDisk("/home/ann/Lode Runner", false)).toBe("Lode Runner");
  expect(folderOnDisk("/home/ann/System Folder", false)).toBe("Program");
  expect(folderOnDisk("/home/ann/.local/share/yore/executor/Kept/Lode (ab12)", true)).toBe(
    "Program",
  );
});

test("the engine's own files are apart from the disk", () => {
  const folders = engineFolders("/Macintosh HD", "/settings", "");
  expect(folders.LocalVolume).toBe("/Macintosh HD");
  expect(folders.SystemFolder).toBe("/Macintosh HD/System Folder");
  const others = Object.entries(folders).filter(([key]) => !/^(Local|System|MacV)/.test(key));
  expect(others.every(([, path]) => path.startsWith("/settings/"))).toBe(true);
});
