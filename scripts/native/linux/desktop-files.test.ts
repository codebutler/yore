import { expect, test } from "bun:test";
import {
  menuCategories,
  parseDesktopEntry,
} from "../../../sdk/platform/native/linux/desktop-entry.ts";
import { appFolder } from "../../../sdk/system/apps/internal/app-categories.ts";
import { linuxManifest, NOT_CLAIMED, NOT_ON_LINUX, packagedAppIds } from "./build-apps.ts";
import { APP_TABLE } from "../../../shell/app-table.ts";
import {
  appDesktopFile,
  defaultApps,
  mimePackage,
  openedTypes,
  parseGlobs,
} from "./desktop-files.ts";

const SYSTEM = parseGlobs(
  [
    "# comment",
    "80:application/yaml:*.yaml",
    "50:text/x-c++src:*.C:cs",
    "50:text/plain:*.txt",
    "50:application/xml:*.xml",
    "50:text/x-readme:readme*",
    "10:text/plain:*.yaml",
  ].join("\n"),
);

test("the system's types are its plain extension patterns, the heaviest first", () => {
  expect([...SYSTEM]).toEqual([
    ["yaml", "application/yaml"],
    ["c", "text/x-c++src"],
    ["txt", "text/plain"],
    ["xml", "application/xml"],
  ]);
});

test("Text claims the system's types, and defines only those it does not know", () => {
  const text = linuxManifest("text");
  const types = openedTypes(text, SYSTEM);
  expect(types).toContain("application/yaml");
  expect(types).toContain("text/plain");
  expect(types).not.toContain("application/x-yore-yaml");
  const defined = mimePackage([text], SYSTEM);
  expect(defined).not.toContain('"*.yaml"');
  expect(defined).toContain('"*.toml"');
});

test("a document opens in the app it is meant for, not in one that merely can", () => {
  const system = new Map([...SYSTEM, ["md", "text/markdown"], ["html", "text/html"]]);
  const text = defaultApps(packagedAppIds().map(linuxManifest), system);
  const [chosen = "", removed = ""] = text.split("[Removed Associations]\n");
  // Wine by itself would start a program that Yore asks about.
  expect(removed.split("\n")).toContain("application/x-msi=wine.desktop;");
  const lines = chosen.split("\n");
  expect(lines[0]).toBe("[Default Applications]");
  // Stickies and Retro name these too, and come first by name.
  expect(lines).toContain("text/plain=computer.yore.text.desktop");
  expect(lines).toContain("text/markdown=computer.yore.text.desktop");
  expect(lines).toContain("application/pdf=computer.yore.viewer.desktop");
  expect(lines).toContain("audio/mpeg=computer.yore.amp.desktop");
  // It only can: a browser is not to lose its pages to it.
  const champagne = linuxManifest("champagne");
  expect(openedTypes(champagne, system)).toEqual(["x-scheme-handler/champagne"]);
  const entry = parseDesktopEntry("champagne", appDesktopFile(champagne, system));
  expect(entry?.extra["X-Yore-MimeType"]?.split(",")).toContain("text/html");
  expect(new Set(lines.map((line) => line.split("=")[0])).size).toBe(lines.length);
});

test("every packaged app's entry is one the menu can read and run", () => {
  const ids = packagedAppIds();
  for (const id of ["calc", "text", "brush", "glyphs", "wrench", "filer"])
    expect(ids).toContain(id);
  for (const id of ids) {
    const entry = parseDesktopEntry(id, appDesktopFile(linuxManifest(id), SYSTEM));
    expect(entry?.exec).toBe(`yore-${id} %U`);
    expect(entry?.extra["X-Yore-Icon"]).toMatch(/^px-/);
    expect(entry?.mimeTypes).toContain(`x-scheme-handler/${id}`);
  }
});

test("an app's entry names the packages it declares, so Packages lists them there too", () => {
  const named = (id: string) =>
    parseDesktopEntry(id, appDesktopFile(linuxManifest(id), SYSTEM))?.extra[
      "X-Yore-Packages"
    ]?.split(",");
  expect(named("machines")).toEqual([
    "system75",
    "virtio-win",
    "spice-guest-tools",
    "vmware-tools",
  ]);
  expect(named("atlas")).toContain("atlas-japan-boundaries");
});

test("what an app is called here can be its own", () => {
  expect(APP_TABLE["settings-network"]?.label).toBe("TCP/IP");
  expect(linuxManifest("settings-network").label).toBe("Network");
  expect(linuxManifest("settings-network").keywords).toContain("address");
  expect(linuxManifest("settings-display").label).toBe("Appearance");
});

test("wallpapers and savers are not packaged as apps", () => {
  const ids = packagedAppIds();
  expect(ids).not.toContain("matrix");
  expect(ids).not.toContain("starfield");
});

test("what is left out of Linux names an app there is, and says why", () => {
  const ids = packagedAppIds();
  for (const [id, reason] of Object.entries(NOT_ON_LINUX)) {
    expect(ids).not.toContain(id);
    expect(APP_TABLE[id]?.label).toBeString();
    expect(reason.length).toBeGreaterThan(20);
  }
});

test("a scheme an app cannot open yet is not offered to it", () => {
  for (const [id, { schemes, reason }] of Object.entries(NOT_CLAIMED)) {
    expect(reason.length).toBeGreaterThan(20);
    const types = openedTypes(linuxManifest(id), SYSTEM);
    for (const scheme of schemes) {
      expect(APP_TABLE[id]?.schemes).toContain(scheme);
      expect(types).not.toContain(`x-scheme-handler/${scheme}`);
    }
  }
  expect(openedTypes(linuxManifest("surf"), SYSTEM)).toContain("x-scheme-handler/yore");
});

test("every packaged app has a folder of its own on the Start menu", () => {
  const strays = packagedAppIds().filter(
    (id) => appFolder(linuxManifest(id).category ?? "") === "/Apps",
  );
  expect(strays).toEqual([]);
  expect(linuxManifest("tetris").category).toBe("game");
  expect(linuxManifest("tasks").category).toBe("personal");
});

test("the office apps say so to other desktops", () => {
  expect(menuCategories("desk")).toEqual(["Office"]);
});
