import { expect, test } from "bun:test";
import { parseSdlBuildManifest } from "./sdl-build-manifest.ts";

test("reads the recorded SDL library path and retains build metadata", () => {
  expect(
    parseSdlBuildManifest('{"sdl":{"path":"/tmp/libSDL3.dylib","version":"3"},"schema":1}'),
  ).toEqual({ sdl: { path: "/tmp/libSDL3.dylib", version: "3" }, schema: 1 });
});

test("rejects malformed build records before opening a library", () => {
  for (const record of ["null", "{}", '{"sdl":null}', '{"sdl":{"path":42}}'])
    expect(() => parseSdlBuildManifest(record)).toThrow();
});
