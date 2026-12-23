import { expect, test } from "bun:test";
import { parseDesktopEntry } from "./desktop-entry.ts";
import { flatpakProgram, flatpakRuns, uninstallFlatpak } from "./flatpak.ts";

const DATA = "/home/ada/.local/share";
const entry = (file: string, exec: string, more = "X-Flatpak=org.gimp.GIMP\n") => {
  const read = parseDesktopEntry(
    "org.gimp.GIMP",
    `[Desktop Entry]\nType=Application\nName=GIMP\nExec=${exec}\n${more}`,
  );
  if (!read) throw new Error("no entry");
  return { ...read, file };
};
const RUN = "/usr/bin/flatpak run --branch=stable --arch=aarch64 --command=gimp org.gimp.GIMP";
const SYSTEM = "/var/lib/flatpak/exports/share/applications/org.gimp.GIMP.desktop";

test("a program's file says which it is, and for whom", () => {
  expect(flatpakProgram(entry(SYSTEM, RUN), DATA)).toEqual({
    id: "org.gimp.GIMP",
    ref: "app/org.gimp.GIMP/aarch64/stable",
    scope: "system",
  });
  const own = `${DATA}/flatpak/exports/share/applications/org.gimp.GIMP.desktop`;
  expect(flatpakProgram(entry(own, "flatpak run org.gimp.GIMP"), DATA)).toEqual({
    id: "org.gimp.GIMP",
    ref: "app/org.gimp.GIMP",
    scope: "user",
  });
});

test("a file elsewhere that says it is one is none", () => {
  expect(flatpakProgram(entry(`${DATA}/applications/x.desktop`, RUN), DATA)).toBeNull();
  expect(flatpakProgram(entry(SYSTEM, RUN, ""), DATA)).toBeNull();
  expect(flatpakProgram(entry(SYSTEM, RUN, "X-Flatpak=--all\n"), DATA)).toBeNull();
  const other = "/mnt/big/exports/share/applications/org.gimp.GIMP.desktop";
  expect(flatpakProgram(entry(other, RUN), DATA)).toBeNull();
});

test("exactly that one is uninstalled, and its data only when asked", async () => {
  const asked: (readonly string[])[] = [];
  const run = (args: readonly string[]) => {
    asked.push(args);
    return Promise.resolve("org.gimp.GIMP\n");
  };
  const program = { id: "org.gimp.GIMP", ref: "app/org.gimp.GIMP/aarch64/stable" };
  await uninstallFlatpak(run, { ...program, scope: "user" }, { data: false });
  await uninstallFlatpak(run, { ...program, scope: "system" }, { data: true });
  expect(asked).toEqual([
    ["uninstall", "--user", "--assumeyes", program.ref],
    ["uninstall", "--system", "--assumeyes", "--delete-data", program.ref],
  ]);
  expect(await flatpakRuns(run, "org.gimp.GIMP")).toBe(true);
  expect(await flatpakRuns(run, "org.gimp")).toBe(false);
});
