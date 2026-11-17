import { fixturePromise } from "../../sdk/std/testing/promise.ts";
import { expect, test } from "bun:test";
import { createHelpReference, loadMarkdown, loadSearchText } from "./store.ts";

test("Help resolves ordinary app and developer pages through the supplied text reader", async () => {
  const paths: string[] = [];
  const readText = (path: string) => {
    return fixturePromise(() => {
      paths.push(path);
      return `# ${path}`;
    });
  };
  const apps = { calc: { label: "Calc", help: "docs/calc.md" } };
  expect(await loadMarkdown("app:calc", apps, null, "ts", undefined, readText)).toContain(
    "# docs/calc.md",
  );
  expect(await loadMarkdown("doc:docs/intro.md", apps, null, "ts", undefined, readText)).toBe(
    "# docs/intro.md",
  );
  expect(await loadSearchText("doc:docs/intro.md", apps, null, undefined, readText)).toBe(
    "# docs/intro.md",
  );
  expect(paths).toEqual(["docs/calc.md", "docs/intro.md", "docs/intro.md"]);
});

test("Help loads the generated reference through its separate JSON reader", async () => {
  const paths: string[] = [];
  const reference = createHelpReference((path) => {
    return fixturePromise(() => {
      paths.push(path);
      return { version: 2, areas: [] };
    });
  });
  await reference.ensureLoaded();
  expect(paths).toEqual(["apps/help/sdk-index.json"]);
  expect(reference.catalog()).toEqual({ version: 2, areas: [] });
});
