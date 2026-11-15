import { fixturePromise } from "../../sdk/std/testing/promise.ts";
import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
// Help's Wren section end to end, headless: the catalog loads the real
// sources (read off disk in place of fetch), every Contents leaf renders, the
// Index carries keywords and members, and full-text search finds them.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { TEST_APP_TABLE as APP_TABLE } from "../../test-fixtures/test-app-table.ts";
import {
  buildIndexEntries,
  buildOutline,
  createHelpSearch,
  filterIndexEntries,
  loadMarkdown,
} from "./store.ts";
import type { AppsMap } from "./store.ts";
import { WREN_GUIDE, createWrenCatalog } from "./wren-store.ts";

const ROOT = join(import.meta.dir, "../..");
const fetchText = (path: string) => fixturePromise(() => readFileSync(join(ROOT, path), "utf8"));

// The Reference (and its catalog) is not part of this section: with no
// catalog the outline is Applications + Wren + a Reference stub + Developer.
// reference.test.ts covers the Reference, and the links into it.

const apps = APP_TABLE as unknown as AppsMap;
const wren = createWrenCatalog(APP_TABLE, fetchText);
await wren.ensureLoaded();
const outline = buildOutline(apps, null, "wren", wren);
const load = (value: string) => loadMarkdown(value, apps, null, "wren", wren);
const wrenLeaves = outline.leaves.filter((l) => l.id.startsWith("wren"));

describe("Wren section", () => {
  test("classTopic: the page another app asks for by class name", () => {
    // The library's classes are the Reference's to place.
    const reference = (n: string) => (n === "Files" ? "ref:system/files" : null);
    expect(wren.classTopic("Files", reference)).toBe("ref:system/files");
    expect(wren.classTopic("Files")).toBeNull();
    expect(wren.classTopic("Fiber", reference)).toBe("wren:core:Fiber");
    // A scriptable app's class is on the App Classes page.
    expect(wren.classTopic("Calc")).toBe("wren:app-classes");
    // A Wrench control is its toolkit class, and a form gui/form's Form:
    // the Reference places both (Wrench's Open in Help lands there).
    const toolkit = (n: string) =>
      n === "Button" ? "ref:gui/toolkit:Button" : n === "Form" ? "ref:gui/form:Form" : null;
    expect(wren.classTopic("Button", toolkit)).toBe("ref:gui/toolkit:Button");
    expect(wren.classTopic("Form", toolkit)).toBe("ref:gui/form:Form");
    expect(wren.classTopic("Button")).toBeNull();
    // Implementation classes and unknown names have no page.
    expect(wren.classTopic("JSONParser")).toBeNull();
    expect(wren.classTopic("Nope")).toBeNull();
  });

  test("Contents: guide, core, app classes, license", () => {
    const node = requiredFixtureValue(
      outline.nodes.find((n) => n.id === "grp:wren"),
      'Contents: guide, core, app classes, license requires outline.nodes.find((n) => n.id === "grp:wren")',
    );
    const labels = requiredFixtureValue(
      node.children,
      "Contents: guide, core, app classes, license requires node.children",
    ).map((c) => c.label);
    expect(labels).toEqual([
      "Overview",
      "Language Guide",
      "Core Library",
      "App Classes",
      "License",
    ]);
    const kids = (id: string) =>
      requiredFixtureValue(
        requiredFixtureValue(
          requiredFixtureValue(
            node.children,
            "Contents: guide, core, app classes, license requires node.children",
          ).find((c) => c.id === id),
          "Contents: guide, core, app classes, license requires node.children!.find((c) => c.id === id)",
        ).children,
        "Contents: guide, core, app classes, license requires node.children!.find((c) => c.id === id)!.children",
      );
    expect(kids("grp:wren:guide").length).toBe(WREN_GUIDE.length);
    expect(kids("grp:wren:core").map((c) => c.label)).toContain("Fiber");
  });

  test("every Wren page renders, fully documented", async () => {
    // Overview, the guide, the core classes, App Classes, License.
    expect(wrenLeaves.length).toBeGreaterThan(25);
    for (const leaf of wrenLeaves) {
      const md = await load(leaf.id);
      expect(`${leaf.id}: ${md.slice(0, 12)}`).not.toContain("# Not found");
      expect(`${leaf.id}: ${String(md.includes("_Not documented yet._"))}`).toBe(
        `${leaf.id}: false`,
      );
      expect(md.trim().length).toBeGreaterThan(80);
    }
  });

  test("adapted pages carry the attribution; pc's own pages don't", async () => {
    const guide = await load("wren:guide:strings");
    expect(guide).toContain("help://wren:license");
    const core = await load("wren:core:Num");
    expect(core).toContain("help://wren:license");
    const appClasses = await load("wren:app-classes");
    expect(appClasses).not.toContain("help://wren:license");
    const license = await load("wren:license");
    expect(license).toContain("MIT License");
    expect(license).toContain("Robert Nystrom");
  });

  test("App Classes links every scriptable app to the Scripting Reference", async () => {
    const md = await load("wren:app-classes");
    expect(md).toContain("help://scripting-ref");
    expect(md).toContain("`Wrench`");
  });

  test("Index: guide keywords, class members", () => {
    const entries = buildIndexEntries(outline, wren.indexEntries());
    const find = (q: string) => filterIndexEntries(entries, q);
    expect(find("interpolation").map((e) => e.value)).toContain("wren:guide:strings");
    expect(find("Fiber.yield").map((e) => e.value)).toContain("wren:core:Fiber");
    expect(find("abs (Num)").map((e) => e.value)).toEqual(["wren:core:Num"]);
    // A prefix match sorts ahead of a mid-label one.
    expect(find("fiber")[0].label.toLowerCase().startsWith("fiber")).toBe(true);
  });

  test("Search finds pages by their text", async () => {
    const search = createHelpSearch(
      () => ({ ...outline, leaves: wrenLeaves }),
      (value) => load(value),
    );
    const hits = async (q: string) => (await search.search(q)).map((h) => h.value);
    expect(await hits("interpolation")).toContain("wren:guide:strings");
    expect((await hits("Fiber"))[0]).toBe("wren:core:Fiber");
  });

  test("class names cross-link inside the section", () => {
    const links = wren.linkMap();
    expect(links.get("Fiber")).toBe("wren:core:Fiber");
  });
});
