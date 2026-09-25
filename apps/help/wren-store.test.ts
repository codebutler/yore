// Help's Wren section end to end, headless: the catalog loads the real
// sources (read off disk in place of fetch), every Contents leaf renders, the
// Index carries keywords and members, and full-text search finds them.

import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { APP_TABLE } from "../../shell/app-table.ts";
import {
  buildIndexEntries,
  buildOutline,
  createHelpSearch,
  filterIndexEntries,
  loadMarkdown,
} from "./store.ts";
import type { AppsMap, HelpIndex } from "./store.ts";
import { WREN_GUIDE, createWrenCatalog } from "./wren-store.ts";

const ROOT = join(import.meta.dir, "../..");
const fetchText = async (path: string) => readFileSync(join(ROOT, path), "utf8");

// The SDK catalog is not part of this section; an empty one keeps the outline
// to Applications + Wren + Developer.
const emptyIndex: HelpIndex = {
  ensureLoaded: async () => {},
  groups: () => [],
  titleOf: () => undefined,
  groupOf: () => undefined,
  linkMap: () => new Map(),
};

const apps = APP_TABLE as unknown as AppsMap;
const wren = createWrenCatalog(APP_TABLE, fetchText);
await wren.ensureLoaded();
const outline = buildOutline(apps, emptyIndex, wren);
const wrenLeaves = outline.leaves.filter((l) => l.id.startsWith("wren"));

describe("Wren section", () => {
  test("classTopic: the page another app asks for by class name", () => {
    expect(wren.classTopic("Files")).toBe("wren:desktop:Files");
    expect(wren.classTopic("Clipboard")).toBe("wren:desktop:Clipboard");
    expect(wren.classTopic("Apps")).toBe("wren:desktop:Apps");
    expect(wren.classTopic("Fiber")).toBe("wren:core:Fiber");
    // A scriptable app's class is on the App Classes page.
    expect(wren.classTopic("Calc")).toBe("wren:desktop-apps");
    // An object model's class, read in that model or found without one.
    expect(wren.classTopic("Form", "wrench")).toBe("wren:model:wrench:Form");
    expect(wren.classTopic("Form")).toBe("wren:model:wrench:Form");
    // Implementation classes and unknown names have no page.
    expect(wren.classTopic("JSONParser")).toBeNull();
    expect(wren.classTopic("Nope")).toBeNull();
  });

  test("Contents: guide, core, desktop, Wrench's object model, license", () => {
    const node = outline.nodes.find((n) => n.id === "grp:wren")!;
    const labels = node.children!.map((c) => c.label);
    expect(labels).toEqual([
      "Overview",
      "Language Guide",
      "Core Library",
      "Desktop Library",
      "Wrench Object Model",
      "License",
    ]);
    const kids = (id: string) => node.children!.find((c) => c.id === id)!.children!;
    expect(kids("grp:wren:guide").length).toBe(WREN_GUIDE.length);
    expect(kids("grp:wren:core").map((c) => c.label)).toContain("Fiber");
    expect(kids("grp:wren:desktop").map((c) => c.label)).toContain("Files");
    const wrench = kids("grp:wren:model:wrench");
    expect(wrench.map((c) => c.label)).toEqual([
      "Overview",
      "Form",
      "Controls",
      "Menus",
      "Library",
    ]);
    const library = wrench.find((c) => c.label === "Library")!.children!.map((c) => c.label);
    for (const cls of [
      "Printer",
      "PrintDocument",
      "Program",
      "Screen",
      "Event",
      "KeyEvent",
      "MouseEvent",
      "Align",
      "DragEvent",
    ])
      expect(library).toContain(cls);
    // Color is the generated std/color class, documented with the Desktop Library.
    expect(kids("grp:wren:desktop").map((c) => c.label)).toContain("Color");
  });

  test("every Wren page renders, fully documented", async () => {
    expect(wrenLeaves.length).toBeGreaterThan(50);
    for (const leaf of wrenLeaves) {
      const md = await loadMarkdown(leaf.id, apps, emptyIndex, wren);
      expect(`${leaf.id}: ${md.slice(0, 12)}`).not.toContain("# Not found");
      expect(`${leaf.id}: ${md.includes("_Not documented yet._")}`).toBe(`${leaf.id}: false`);
      expect(md.trim().length).toBeGreaterThan(80);
    }
  });

  test("adapted pages carry the attribution; pc's own pages don't", async () => {
    const guide = await loadMarkdown("wren:guide:strings", apps, emptyIndex, wren);
    expect(guide).toContain("help://wren:license");
    const core = await loadMarkdown("wren:core:Num", apps, emptyIndex, wren);
    expect(core).toContain("help://wren:license");
    const desk = await loadMarkdown("wren:desktop:Files", apps, emptyIndex, wren);
    expect(desk).not.toContain("help://wren:license");
    const license = await loadMarkdown("wren:license", apps, emptyIndex, wren);
    expect(license).toContain("MIT License");
    expect(license).toContain("Robert Nystrom");
  });

  test("Wrench events are documented with their event object", async () => {
    const button = await loadMarkdown("wren:model:wrench:Button", apps, emptyIndex, wren);
    expect(button).toContain("## Events");
    expect(button).toContain("`button1_KeyDown(e)`");
    expect(button).toContain("`button1_MouseDown(e)`");
    expect(button).toContain("| `Button.new()` |");
    expect(button).toContain("| Property | Description |");
    const key = await loadMarkdown("wren:model:wrench:KeyEvent", apps, emptyIndex, wren);
    expect(key).toContain("`key`");
    const form = await loadMarkdown("wren:model:wrench:Form", apps, emptyIndex, wren);
    expect(form).toContain("`Form_Load()`");
    const printer = await loadMarkdown("wren:model:wrench:Printer", apps, emptyIndex, wren);
    expect(printer).toContain("`Printer.print(doc, options)`");
  });

  test("App Classes links every scriptable app to the Scripting Reference", async () => {
    const md = await loadMarkdown("wren:desktop-apps", apps, emptyIndex, wren);
    expect(md).toContain("help://scripting-ref");
    expect(md).toContain("`Wrench`");
  });

  test("Index: guide keywords, class members, Wrench's library", () => {
    const entries = buildIndexEntries(outline, wren.indexEntries());
    const find = (q: string) => filterIndexEntries(entries, q);
    expect(find("interpolation").map((e) => e.value)).toContain("wren:guide:strings");
    expect(find("Fiber.yield").map((e) => e.value)).toContain("wren:core:Fiber");
    expect(find("PrintDocument").map((e) => e.value)).toContain("wren:model:wrench:PrintDocument");
    expect(find("abs (Num)").map((e) => e.value)).toEqual(["wren:core:Num"]);
    // Titles several pages share name their section.
    expect(find("Overview (Wrench Object Model)").map((e) => e.value)).toEqual([
      "wren:model:wrench",
    ]);
    // A prefix match sorts ahead of a mid-label one.
    expect(find("fiber")[0]!.label.toLowerCase().startsWith("fiber")).toBe(true);
  });

  test("Search finds pages by their text", async () => {
    const search = createHelpSearch(
      () => ({ ...outline, leaves: wrenLeaves }),
      (value) => loadMarkdown(value, apps, emptyIndex, wren),
    );
    const hits = async (q: string) => (await search.search(q)).map((h) => h.value);
    expect(await hits("interpolation")).toContain("wren:guide:strings");
    expect((await hits("Fiber"))[0]).toBe("wren:core:Fiber");
    expect(await hits("PrintDocument")).toContain("wren:model:wrench:PrintDocument");
  });

  test("class names cross-link inside the section", () => {
    const links = wren.linkMap();
    expect(links.get("Fiber")).toBe("wren:core:Fiber");
    expect(links.get("Files")).toBe("wren:desktop:Files");
    expect(links.get("Printer")).toBe("wren:model:wrench:Printer");
    expect(links.get("Timers")).toBe("wren:desktop:Timers");
  });

  test("every help:// link in the section resolves to a page", async () => {
    const leaves = new Set(outline.leaves.map((l) => l.id));
    const walk = (dir: string): string[] =>
      readdirSync(join(ROOT, dir)).flatMap((name) => {
        const path = `${dir}/${name}`;
        return statSync(join(ROOT, path)).isDirectory()
          ? walk(path)
          : path.endsWith(".md")
            ? [path]
            : [];
      });
    const sources: [string, string][] = [];
    // SOURCE.md is the authors' notes (link patterns, not links); not a page.
    const pages = walk("docs/wren").filter((p) => !p.endsWith("/SOURCE.md"));
    for (const path of [...pages, "apps/scribe/help.md", "apps/wrench/help.md"])
      sources.push([path, readFileSync(join(ROOT, path), "utf8")]);
    for (const leaf of wrenLeaves)
      sources.push([leaf.id, await loadMarkdown(leaf.id, apps, emptyIndex, wren)]);
    const broken: string[] = [];
    let checked = 0;
    // An address in a code span (`help://wren`) is text, not a link.
    for (const [where, md] of sources)
      for (const m of md.matchAll(/(?<!`)help:\/\/([^)\s"'>]+)/g)) {
        checked++;
        if (!leaves.has(m[1]!)) broken.push(`${where} → ${m[1]}`);
      }
    expect(broken).toEqual([]);
    expect(checked).toBeGreaterThan(200);
  });
});
