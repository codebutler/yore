import { expect, test } from "bun:test";
import { guestReason, machinePaths } from "./build-paths.ts";

const build = (text: string) => machinePaths(text).filter((path) => !guestReason(path));

test("paths where a file was built are found in binary text", () => {
  expect(build("\0/Users/someone/x\0")).toEqual(["/Users/someone/x"]);
  expect(build("--sysroot=/home/runner/sdk -L/private/tmp/w")).toEqual([
    "/home/runner/sdk",
    "/private/tmp/w",
  ]);
  expect(build("src/a.rs/Users/someone/b.rs")).toEqual(["/Users/someone/b.rs"]);
  expect(build('dir = "/var/folders/ab/T/x.c"')).toEqual(["/var/folders/ab/T/x.c"]);
});

test("a declared guest home is matched as a whole path component", () => {
  expect(build("/Users/alpine\0Mac/Users/alpine/Documents\0(/Users/alpine)")).toEqual([]);
  expect(build("/Users/alpine2 /Users/alpine-x/y /Users/alpine.old")).toEqual([
    "/Users/alpine2",
    "/Users/alpine-x/y",
    "/Users/alpine.old",
  ]);
});

test("text that names no machine is not a path", () => {
  expect(machinePaths("`/Users/` strings, /Users/…/pc, /Home/Documents")).toEqual([]);
});
