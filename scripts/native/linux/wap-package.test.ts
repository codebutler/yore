import { expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as apps from "../../../sdk/system/apps.ts";
import * as madeApp from "../../../sdk/wren/runtime/made-app.ts";
import {
  checkMayStart,
  type FileProgram,
} from "../../../sdk/system/scripting/internal/script-run.ts";
import { readWapPackage } from "./wap-package.ts";

const CALC = fileURLToPath(new URL("../../../apps/calc/calc.wap", import.meta.url));

test("yore-wap runs the app its file holds", () => {
  const pkg = readWapPackage({ YORE_WAP: CALC, YORE_APP: "wap.calc", XDG_DATA_HOME: "/no/such" });
  expect(pkg.initialApp).toBe("calc");
  expect(Object.keys(pkg.catalog)).toEqual(["calc"]);
  expect(pkg.catalog["calc"]?.label).toBe("Calc");
  expect(readFileSync(CALC, "utf8").length).toBeGreaterThan(0);
});

test("a file yore-wap opens is asked before it acts as the user, a shipped app's own included", async () => {
  const load = spyOn(madeApp, "installedAppProgram");
  const at = spyOn(apps, "appPath").mockReturnValue("/Apps/Accessories/Calc.wap");
  try {
    const pkg = readWapPackage({ YORE_WAP: CALC, YORE_APP: "wap.calc", XDG_DATA_HOME: "/no/such" });
    await pkg.catalog["calc"]?.module();
    expect(load).toHaveBeenCalledTimes(1);
    expect(load.mock.calls[0]?.[5]).toBe(false);
    expect(load.mock.calls[0]?.[6]).toBe(checkMayStart);
  } finally {
    load.mockRestore();
    at.mockRestore();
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
