import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { readWapPackage } from "./wap-package.ts";

const CALC = fileURLToPath(new URL("../../../apps/calc/calc.wap", import.meta.url));

test("yore-wap runs the app its file holds", () => {
  const pkg = readWapPackage({ YORE_WAP: CALC, YORE_APP: "wap.calc", XDG_DATA_HOME: "/no/such" });
  expect(pkg.initialApp).toBe("calc");
  expect(Object.keys(pkg.catalog)).toEqual(["calc"]);
  expect(pkg.catalog["calc"]?.label).toBe("Calc");
  expect(readFileSync(CALC, "utf8").length).toBeGreaterThan(0);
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
