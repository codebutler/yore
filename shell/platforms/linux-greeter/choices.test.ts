import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listDesktops, sessionStart, YORE } from "./desktops.ts";
import { parseLayouts } from "../../../sdk/platform/native/linux/keyboard-layouts.ts";
import { parseUsers, uidRange } from "../../../sdk/platform/native/linux/passwd.ts";

let folder = "";
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "yore-greeter-"));
  mkdirSync(join(folder, "bin"));
});
afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

test("the people are offered, not the system's own users", () => {
  const passwd = [
    "root:x:0:0:root:/root:/bin/bash",
    "greeter:x:963:963:greetd:/:/usr/bin/nologin",
    "ada:x:1000:1000:Ada Lovelace,Room 2:/home/ada:/bin/bash",
    "eve:x:1001:1001::/home/eve:/usr/bin/fish",
    "bob:x:1002:1002:& Smith:/home/bob:/bin/sh",
    "backup:x:1003:1003::/srv:/usr/bin/nologin",
    "nobody:x:65534:65534:Nobody:/:/bin/sh",
    "",
  ].join("\n");
  expect(parseUsers(passwd, uidRange("# UID_MIN 5\nUID_MIN\t\t 1000\nSYS_UID_MIN 500\n"))).toEqual([
    { name: "ada", label: "Ada Lovelace", uid: 1000 },
    { name: "bob", label: "Bob Smith", uid: 1002 },
    { name: "eve", label: "eve", uid: 1001 },
  ]);
  expect(uidRange("")).toEqual([1000, 60000]);
});

const session = (share: string, id: string, ...lines: readonly string[]) => {
  mkdirSync(join(folder, share, "wayland-sessions"), { recursive: true });
  writeFileSync(
    join(folder, share, "wayland-sessions", `${id}.desktop`),
    ["[Desktop Entry]", "Type=Application", ...lines, ""].join("\n"),
  );
};
const program = (name: string) => {
  writeFileSync(join(folder, "bin", name), "");
  chmodSync(join(folder, "bin", name), 0o755);
};

test("the desktops are those that can be started, Yore first", () => {
  for (const each of ["yore-session", "startplasma-wayland", "sway"]) program(each);
  session("a", "yore", "Name=Yore", "Exec=yore-session", "DesktopNames=Yore");
  session("a", "sway", "Name=Sway", "Exec=sway", "Hidden=true");
  session("b", "sway", "Name=Sway", "Exec=sway");
  session("b", "plasma", "Name=Plasma", "Exec=dbus-run-session x", "TryExec=startplasma-wayland");
  session("b", "gone", "Name=Gone", "Exec=gone-session");
  const desktops = listDesktops([join(folder, "a"), join(folder, "b"), "/nowhere"], {
    path: join(folder, "bin"),
  });
  expect(desktops.map((each) => [each.id, each.name, each.names])).toEqual([
    ["yore", "Yore", ["Yore"]],
    ["plasma", "Plasma", []],
  ]);
  // With no file at all a login still leads somewhere.
  expect(listDesktops([], { path: "" })).toEqual([YORE]);
});

test("a session starts as the desktop's file says, with the keyboard of the login", () => {
  expect(
    sessionStart(
      {
        id: "g",
        name: "G",
        command: ["/opt/my desktop/run", "--it's"],
        names: ["ubuntu", "GNOME"],
      },
      { layout: "de", variant: "" },
    ),
  ).toEqual({
    command: ["'/opt/my desktop/run'", "'--it'\\''s'"],
    environment: [
      "XDG_SESSION_TYPE=wayland",
      "XDG_SESSION_DESKTOP=ubuntu",
      "XDG_CURRENT_DESKTOP=ubuntu:GNOME",
      "XKB_DEFAULT_LAYOUT=de",
      "XKB_DEFAULT_VARIANT=",
    ],
  });
  expect(sessionStart(YORE, null).command).toEqual(["yore-session"]);
});

test("the layouts and their variants are read from xkb's list", () => {
  const rules = `! model
  pc105           Generic 105-key PC

! layout
  us              English (US)
  de              German
  custom          A user-defined custom Layout

! variant
  dvorak          us: English (Dvorak)
  nodeadkeys      de: German (no dead keys)

! option
  grp             Switching to another layout
`;
  expect(parseLayouts(rules)).toEqual([
    { layout: "us", variant: "dvorak", name: "English (Dvorak)" },
    { layout: "us", variant: "", name: "English (US)" },
    { layout: "de", variant: "", name: "German" },
    { layout: "de", variant: "nodeadkeys", name: "German (no dead keys)" },
  ]);
});
