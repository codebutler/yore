import { describe, expect, test } from "bun:test";

import {
  nativeDesktopManualFixture,
  parseNativeDesktopManualArguments,
} from "./native-desktop-manual-launch.mjs";

describe("native desktop manual launcher values", () => {
  test("selects the durable named Brush test profile", () => {
    const values = parseNativeDesktopManualArguments(["--app", "brush"], "/Users/tester");
    expect(values.profile).toBe(
      "/Users/tester/Library/Application Support/Yore Native Test/brush-profile",
    );
    expect(nativeDesktopManualFixture(values.appId, values.profile)).toEqual({
      schema: 1,
      kind: "manual",
      appId: "brush",
      vfsRoot: values.profile,
    });
  });

  test("rejects profiles outside the named test directory", () => {
    expect(() =>
      parseNativeDesktopManualArguments(
        ["--profile", "/private/tmp/not-a-yore-profile"],
        "/Users/tester",
      ),
    ).toThrow(/named child/);
  });

  test("accepts an explicit named child and rejects ambiguous app ids", () => {
    expect(
      parseNativeDesktopManualArguments(
        [
          "--app",
          "brush",
          "--profile",
          "/Users/tester/Library/Application Support/Yore Native Test/Paint Work",
        ],
        "/Users/tester",
      ).profile,
    ).toEndWith("/Yore Native Test/Paint Work");
    expect(() => parseNativeDesktopManualArguments(["--app", "../brush"], "/Users/tester")).toThrow(
      /App id/,
    );
  });
});

test("desktop mode opens the shell with its own persistent profile and no startup app", () => {
  const values = parseNativeDesktopManualArguments(["--desktop"], "/Users/tester");
  expect(values.desktop).toBe(true);
  expect(values.profile).toEndWith("/desktop-profile");
  expect(nativeDesktopManualFixture(values.appId, values.profile, values.desktop)).toEqual({
    schema: 1,
    kind: "desktop",
    vfsRoot: values.profile,
  });
});
