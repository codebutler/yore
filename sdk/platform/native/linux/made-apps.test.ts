import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MadeApp } from "../../app-installer.ts";
import { linuxAppInstaller, programName } from "./made-apps.ts";
import { xdgFolders } from "./xdg.ts";

let home = "";
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "yore-made-"));
  mkdirSync(join(home, "Desktop"));
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});
const installer = (taken: readonly string[] = []) =>
  linuxAppInstaller({
    folders: xdgFolders({}, home),
    picture: () => Promise.resolve("<svg/>"),
    categories: () => ["Utility"],
    taken: (name) => taken.includes(name),
  });
const app: MadeApp = {
  id: "my-app",
  label: "My App",
  icon: "px-star",
  category: "app",
  startMenu: true,
  onDesktop: true,
  body: "version: 1\n",
  libraries: { "/l/Card.wrench": "x" },
  source: "/home/me/My App.wrench",
};

test("a made app is a program of the user's, with a launcher", async () => {
  const made = await installer().install(app);
  expect(made).toMatchObject({ id: "my-app", label: "My App", onDesktop: true });
  expect(readFileSync(made.path, "utf8")).toBe("#!/usr/bin/env yore-wap\nversion: 1\n");
  expect(statSync(made.path).mode & 0o777).toBe(0o755);
  const entry = readFileSync(
    join(home, ".local/share/applications/computer.yore.wap.my-app.desktop"),
    "utf8",
  );
  expect(entry).toContain(`Exec=yore-wap ${home}/.local/bin/my-app %U`);
  expect(readdirSync(join(home, "Desktop"))).toEqual(["My App.desktop"]);
  const dictionary = join(home, ".local/share/yore/wap/my-app.scripting.json");
  expect(entry).not.toContain("X-Yore-Dictionary");
  await installer().install({ ...app, dictionary: { verbs: { add: {} } } });
  expect(readFileSync(dictionary, "utf8")).toBe('{"verbs":{"add":{}}}');
  expect(
    readFileSync(join(home, ".local/share/applications/computer.yore.wap.my-app.desktop"), "utf8"),
  ).toContain(`X-Yore-Dictionary=${dictionary}`);
  // Made again under another name, off the desktop.
  await installer(["my-app"]).install({ ...app, label: "Mine", onDesktop: false });
  expect(readdirSync(join(home, "Desktop"))).toEqual([]);
  expect((await installer().list()).map(({ label }) => label)).toEqual(["Mine"]);
  await installer().uninstall("my-app");
  expect(existsSync(made.path)).toBe(false);
  expect(existsSync(dictionary)).toBe(false);
  expect(await installer().list()).toEqual([]);
});

test("another program's name is refused, and a name is one word", async () => {
  expect(await installer(["my-app"]).install(app).catch(String)).toContain(
    "The name my-app is taken by another program.",
  );
  expect(programName("Très “Bon”!")).toBe("tr-s-bon");
  expect(programName("../x")).toBe("x");
  expect(() => programName("“”")).toThrow();
});
