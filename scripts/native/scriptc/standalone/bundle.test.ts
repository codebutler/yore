import { expect, test } from "bun:test";
import { bundleVersion } from "./bundle.ts";

test("a bundle's version is the one given, else package.json's", () => {
  expect(bundleVersion("2.3.4", { version: "0.1.0" })).toBe("2.3.4");
  expect(bundleVersion(undefined, { name: "yore", version: "0.1.0" })).toBe("0.1.0");
});

test("a bundle with no version anywhere is refused, never given an invented one", () => {
  expect(() => bundleVersion(undefined, { name: "yore" })).toThrow(/--version/);
  expect(() => bundleVersion(undefined, { version: "" })).toThrow(/--version/);
  expect(() => bundleVersion("", { version: "1.0.0" })).toThrow(/version/);
});
