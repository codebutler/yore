import { expect, test } from "bun:test";
import { parseNativeDesktopManualArguments } from "./native-desktop-manual-launch.mjs";

test("native launcher defaults to shared desktop with a separate durable profile", () => {
  const values = parseNativeDesktopManualArguments([], "/Users/tester");
  expect(values.appId).toBeUndefined();
  expect(values.profile).toBe(
    "/Users/tester/Library/Application Support/Yore Native Test/desktop-profile",
  );
  expect(values.cache).toBe("/Users/tester/Library/Caches/Yore Native/skia");
  expect(parseNativeDesktopManualArguments(["--desktop"], "/Users/tester")).toEqual(values);
});

test("optional app selection keeps explicit build inputs and durable profile separate", () => {
  const values = parseNativeDesktopManualArguments(
    [
      "--app",
      "brush",
      "--skia-cache",
      "/private/tmp/skia",
      "--sdl",
      "/private/tmp/sdl/install",
      "--trace",
      "/private/tmp/trace.json",
    ],
    "/Users/tester",
  );
  expect(values.appId).toBe("brush");
  expect(values.profile).toEndWith("/brush-profile");
  expect(values.cache).toBe("/private/tmp/skia");
  expect(values.sdl).toBe("/private/tmp/sdl/install");
  expect(values.trace).toBe("/private/tmp/trace.json");
});

test("rejects profile escapes, incomplete inputs and ambiguous app identifiers", () => {
  for (const profile of [
    "/private/tmp/not-a-yore-profile",
    "/Users/tester/Library/Application Support/Yore Native Test",
    "/Users/tester/Library/Application Support/Yore Native Test/../real-data",
  ])
    expect(() =>
      parseNativeDesktopManualArguments(["--profile", profile], "/Users/tester"),
    ).toThrow(/named child/);
  expect(() => parseNativeDesktopManualArguments(["--app", "../brush"], "/Users/tester")).toThrow(
    /App id/,
  );
  expect(() => parseNativeDesktopManualArguments(["--sdl"], "/Users/tester")).toThrow(/incomplete/);
  expect(() => parseNativeDesktopManualArguments(["--old-cpu-mode"], "/Users/tester")).toThrow(
    /Unknown/,
  );
  expect(
    parseNativeDesktopManualArguments(
      ["--profile", "/Users/tester/Library/Application Support/Yore Native Test/Paint Work"],
      "/Users/tester",
    ).profile,
  ).toEndWith("/Paint Work");
});
