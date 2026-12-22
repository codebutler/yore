import { expect, test } from "bun:test";
import { urlsIn } from "./module-urls.ts";

const others = (source: string) => urlsIn("apps/a/view.ts", source, "/repo").others;

test("a name made at run time counts as its whole folder", () => {
  expect(others("new URL(`./icons/${id}.png`, import.meta.url)")).toEqual(["apps/a/icons"]);
  expect(others("new URL(`../../vendor/x/apps/${app.bin}`, import.meta.url).href")).toEqual([
    "vendor/x/apps",
  ]);
  // Part of a file's name before the hole is no folder.
  expect(others("new URL(`./icons/big-${id}.png`, import.meta.url)")).toEqual(["apps/a/icons"]);
});

test("a template that names no folder below a relative one is left alone", () => {
  expect(others("new URL(`https://yore.computer/${id}`, import.meta.url)")).toEqual([]);
  expect(others("new URL(`./icons/${id}.png`, base)")).toEqual([]);
  expect(others("new URL(`${dir}/a.png`, import.meta.url)")).toEqual([]);
});
