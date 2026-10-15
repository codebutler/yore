import { expect, test } from "bun:test";
import { classicubeSavePath, isWebLink } from "./classicube.ts";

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

test("the client may open web links only", () => {
  expect(isWebLink("https://www.classicube.net/")).toBe(true);
  expect(isWebLink("http://example.com/x")).toBe(true);
  expect(isWebLink("mail:compose?to=a")).toBe(false);
  expect(isWebLink("javascript:alert(1)")).toBe(false);
  expect(isWebLink("not a url")).toBe(false);
});
