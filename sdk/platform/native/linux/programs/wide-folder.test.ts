import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { folderKind, privatePlaces, type UserPlaces } from "./wide-folder.ts";

const at = realpathSync(mkdtempSync(join(tmpdir(), "yore-wide-")));
afterAll(() => {
  rmSync(at, { recursive: true });
});
const make = (...paths: string[]) => {
  for (const path of paths) mkdirSync(join(at, path), { recursive: true });
};
make("home/Documentos/Letters", "home/Game/data", "home/.ssh", "home/.themes/old");
make("home/setup/config", "home/setup/other", "home/links", "usr/run", "data/yore/apps/x");
const home = join(at, "home");
const link = (from: string, to: string) => {
  symlinkSync(to, join(home, from));
};
link(".config", "setup/config");
link(".gone", "nowhere");
link(".all", ".");
link(".usr", "/usr");
link(".run", join(at, "usr/run"));
make("disk/play/Keen", "disk/play/.keys/x", "disk/moved/app");
link(".games", join(at, "disk/play"));
link(".local", join(at, "disk/moved"));
link("links/papers", join(home, "Documentos"));
link("links/apps", join(at, "data/yore/apps/x"));
const places: UserPlaces = {
  home,
  named: [join(home, "Documentos"), join(home, "Downloads")],
  library: [join(at, "data/yore")],
  runtime: join(at, "usr/run"),
};

test("hidden files, and what they are links to, are private", () => {
  expect(privatePlaces(places).sort()).toEqual(
    [
      join(at, "data/yore"),
      join(at, "disk/play"),
      join(at, "disk/moved"),
      join(home, ".ssh"),
      join(home, ".themes"),
      join(home, "setup/config"),
    ].sort(),
  );
});

test("a folder with one program in it is that program's", () => {
  expect(folderKind(join(home, "Game"), places)).toBeNull();
  expect(folderKind(join(home, "Documentos/Letters"), places)).toBeNull();
  // Beside the settings, not around them.
  expect(folderKind(join(home, "setup/other"), places)).toBeNull();
  // One of many on the disk that `.games` leads to.
  expect(folderKind(join(at, "disk/play/Keen"), places)).toBeNull();
  expect(folderKind(join(home, ".games/Keen"), places)).toBeNull();
});

test("a folder with other things in it is nobody's, whatever it is called", () => {
  make("everybodys");
  chmodSync(join(at, "everybodys"), 0o1777);
  for (const path of [
    home,
    at,
    join(home, "Documentos"),
    join(home, "links/papers"),
    join(home, ".themes/old"),
    // The settings are kept in there, with links to them from the home folder.
    join(home, "setup"),
    join(home, "setup/config"),
    join(at, "data/yore/apps/x"),
    join(home, "links/apps"),
    join(at, "disk"),
    join(at, "disk/play"),
    join(at, "disk/play/.keys/x"),
    // Where any other hidden link leads.
    join(at, "disk/moved/app"),
    join(at, "usr"),
    join(at, "usr/run"),
    join(at, "everybodys"),
    join(home, "not there"),
    "/",
  ])
    expect([path, folderKind(path, places)]).toEqual([path, "wide"]);
});

test.if(process.platform === "linux")("the top of a drive is one, with no list of them", () => {
  // Nothing but a program was put there; it is on another device all the same.
  expect(folderKind("/dev", places)).toBe("wide");
  expect(folderKind("/proc", places)).toBe("wide");
});

// Every folder of `/proc` is on a mount of its own, below what is said to hold
// the session's sockets.
test.if(process.platform === "linux")("what another computer shares is not one program's", () => {
  const session = { ...places, runtime: "/" };
  expect(folderKind("/proc/sys", session)).toBe("wide");
  expect(folderKind("/proc/sys/net", session)).toBe("wide");
  expect(folderKind("/proc/sys/net/ipv4", session)).toBeNull();
});
