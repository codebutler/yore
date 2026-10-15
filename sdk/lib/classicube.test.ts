import { expect, test } from "bun:test";
import { classicubeSavePath } from "./classicube.ts";

test("ClassiCube's saves map into /Home/Library/ClassiCube and nowhere else", () => {
  expect(classicubeSavePath("/classicube/maps/probe.cw")).toBe(
    "/Home/Library/ClassiCube/maps/probe.cw",
  );
  expect(classicubeSavePath("/classicube/options.txt")).toBe(
    "/Home/Library/ClassiCube/options.txt",
  );
  expect(classicubeSavePath("/classicube/../escape")).toBeNull();
  expect(classicubeSavePath("/elsewhere/file")).toBeNull();
  expect(classicubeSavePath("/classicube/")).toBeNull();
});
