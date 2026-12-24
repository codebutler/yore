import { expect, test } from "bun:test";
import { runTimeImportsIn, urlsIn } from "./module-urls.ts";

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

test("a module imported by a URL made at run time is found, from the site's root or beside it", () => {
  const source = `
    ready ??= import(new URL("sdk/platform/host.ts", base).href).then(use);
    import(new URL("./main.ts", here).href);
    import("./lazy.ts");
    fetch(new URL("sdk/other.ts", base));`;
  expect(runTimeImportsIn("apps/a/worker.ts", source, "/repo")).toEqual([
    "sdk/platform/host.ts",
    "apps/a/main.ts",
  ]);
});
