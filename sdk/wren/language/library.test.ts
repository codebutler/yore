// The library's carry list (`LIBRARY_CONTENT`) names everything it reads by
// path (`librarySourcePaths`), so a packaged app that reaches it carries
// what it reads (#2929).
import { expect, test } from "bun:test";
import { LIBRARY_CONTENT, librarySourcePaths } from "./library.ts";

const SITE = new URL("../../../", import.meta.url).href;
const named = LIBRARY_CONTENT.map((url) => url.href.slice(SITE.length));

test("every file the library reads is named by its carry list", () => {
  const paths = librarySourcePaths();
  const read = [
    paths.core.c,
    paths.core.wren,
    ...paths.core.optional,
    paths.coreTypes,
    ...paths.stdlib,
    ...paths.docs.values(),
  ];
  const covered = (path: string) =>
    named.some((entry) => (entry.endsWith("/") ? path.startsWith(entry) : path === entry));
  expect(read.filter((path) => !covered(path))).toEqual([]);
});
