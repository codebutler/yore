import { expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { linuxAppInstaller, SHEBANG } from "../../../sdk/platform/native/linux/made-apps.ts";
import { xdgFolders } from "../../../sdk/platform/native/linux/xdg.ts";
import { bindStorageHost, type KeyValueStorage } from "../../../sdk/platform/storage-host.ts";
import * as permissions from "../../../sdk/system/scripting/internal/permissions.ts";
import {
  noteAppMade,
  noteScriptEdited,
  type FileProgram,
} from "../../../sdk/system/scripting/internal/script-run.ts";
import * as apps from "../../../sdk/system/apps.ts";
import * as madeApp from "../../../sdk/wren/runtime/made-app.ts";
import { readWapPackage } from "./wap-package.ts";

const CALC = fileURLToPath(new URL("../../../apps/calc/calc.wap", import.meta.url));

test("yore-wap runs the app its file holds", () => {
  const pkg = readWapPackage({ YORE_WAP: CALC, YORE_APP: "wap.calc", XDG_DATA_HOME: "/no/such" });
  expect(pkg.initialApp).toBe("calc");
  expect(Object.keys(pkg.catalog)).toEqual(["calc"]);
  expect(pkg.catalog["calc"]?.label).toBe("Calc");
  // What it carries beside it (Setup) runs in the same program.
  const setup = { label: "Setup" } as never;
  const beside = readWapPackage({ YORE_WAP: CALC }, { installer: setup });
  expect(Object.keys(beside.catalog)).toEqual(["calc", "installer"]);
  expect(readFileSync(CALC, "utf8").length).toBeGreaterThan(0);
});

test("an app made here starts with no question, and a stranger's is asked about", async () => {
  const home = mkdtempSync(join(tmpdir(), "yore-wap-"));
  mkdirSync(join(home, "Desktop"));
  const kept = new Map<string, string>();
  const local: KeyValueStorage = {
    get: (key) => kept.get(key) ?? null,
    set: (key, value) => void kept.set(key, value),
    delete: (key) => void kept.delete(key),
    clear: () => {
      kept.clear();
    },
    entries: () => [...kept],
  };
  const release = bindStorageHost({ local, session: local, onLocalChange: () => () => {} });
  const load = spyOn(madeApp, "installedAppProgram");
  const at = spyOn(apps, "appPath").mockReturnValue("/Apps/Accessories/Calc.wap");
  const asked: string[] = [];
  const ask = spyOn(permissions, "askPermission").mockImplementation((_title, _lead, subject) => {
    asked.push(subject);
    return Promise.resolve("once");
  });
  const answers = spyOn(permissions, "loadPermissions").mockResolvedValue([]);
  const start = async (path: string) => {
    load.mockClear();
    const pkg = readWapPackage({
      YORE_WAP: path,
      YORE_APP: "wap.my-calc",
      XDG_DATA_HOME: join(home, ".local/share"),
    });
    await pkg.catalog["calc"]?.module();
    const program = load.mock.results[0]?.value as (() => Promise<unknown>) | undefined;
    await program?.();
  };
  try {
    const body = readFileSync(CALC, "utf8");
    const libraries = { "@libraries/a": "class A {}" };
    const installer = linuxAppInstaller({
      folders: xdgFolders({}, home),
      picture: () => Promise.resolve(null),
      categories: () => [],
      taken: () => false,
    });
    const install = (text: string) =>
      installer.install({
        id: "my-calc",
        label: "My Calc",
        icon: "px-calculator",
        category: "accessories",
        startMenu: true,
        onDesktop: false,
        body: text,
        libraries,
        source: "",
      });
    await noteScriptEdited("project", "", body);
    await noteAppMade("my-calc", body, libraries, { text: body });
    const { path } = await install(body);
    await start(path);
    expect(asked).toEqual([]);
    // The line is taken off as it was written, and no other one.
    writeFileSync(path, SHEBANG + SHEBANG + body);
    await start(path);
    // Installed, it is known by its name; any other file by its file's.
    writeFileSync(path, `${SHEBANG}${body}\n# changed\n`);
    await start(path);
    const other = join(home, "Free Games.wap");
    writeFileSync(other, `${body}\n# another\n`);
    await start(other);
    expect(asked).toEqual(["My Calc", "My Calc", "Free Games"]);
  } finally {
    ask.mockRestore();
    answers.mockRestore();
    load.mockRestore();
    at.mockRestore();
    release();
    rmSync(home, { recursive: true });
  }
});

test("a file's app is not read further than its text before it may start", async () => {
  const asked: FileProgram[] = [];
  const text = readFileSync(CALC, "utf8");
  const libraries = { "@libraries/a": "class A {}" };
  const program = (admit: madeApp.AdmitProgram) =>
    madeApp.installedAppProgram(
      "/home/u/Downloads/Calc.wap",
      "Calc",
      "/home/u/Downloads",
      "calc",
      { text: () => Promise.resolve(text), libraries },
      false,
      admit,
    )();
  const refused = program((what) => {
    asked.push(what);
    return Promise.reject(new Error("no"));
  });
  expect(await refused.catch(String)).toBe("Error: no");
  // Its file's name, not the one it gives itself.
  expect(asked).toEqual([
    { kind: "app", name: "Calc", path: "/home/u/Downloads/Calc.wap", text, libraries },
  ]);
  expect((await program(() => Promise.resolve())).title).toBe("Calc");
});

test("without a file it says how it is used", () => {
  expect(() => readWapPackage({})).toThrow("usage: yore-wap");
});

test("a Wren script is an app of its own", () => {
  const pkg = readWapPackage({
    YORE_WAP: "/home/u/Hello You.wren",
    YORE_APP: "wap.hello-you.wren",
  });
  expect(pkg.initialApp).toBe("wap.hello-you.wren");
  expect(pkg.catalog["wap.hello-you.wren"]).toMatchObject({ label: "Hello You", kind: "app" });
});
