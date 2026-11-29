import { fixturePromise } from "../../sdk/std/testing/promise.ts";
import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
// Help's unified Reference, end to end and headless: the catalog is built
// from the real tree (scripts/help-reference.ts, the TS6 API + the Wren
// bindings IR), every page renders in both languages, and the joins the
// reader relies on hold — a generated binding (Files), a hand-written Wren
// twin (Signal), a toolkit widget with members not generated yet (Button),
// a value class with a merged module function (Color), TypeScript-only and
// Wren-only modules. The coverage test is what keeps it robust to new
// bindings: every Wren signature the generated descriptors declare must
// land somewhere in the catalog.

import { beforeAll, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { APP_TABLE } from "../../shell/app-table.ts";
import { GENERATED_MODULES } from "../../sdk/wren/generated/index.ts";
import { bindingSignatures } from "../../sdk/wren/bindings/signatures.ts";
import { markdownDocument } from "../../sdk/gui/toolkit.ts";
import { buildReferenceCatalog } from "../../scripts/help-reference.ts";
import {
  examplesFor,
  withFallbackExamples,
  type RefMember,
  type RefModule,
  type ReferenceCatalog,
} from "./reference-catalog.ts";
import {
  findModule,
  referenceClassTopic,
  referenceIndexEntries,
  referenceLinkMap,
  referencePage,
} from "./reference.ts";
import {
  buildIndexEntries,
  buildOutline,
  codeExamples,
  filterIndexEntries,
  loadMarkdown,
  type AppsMap,
} from "./store.ts";
import { createWrenCatalog } from "./wren-store.ts";

const ROOT = join(import.meta.dir, "../..");
/** Each test walks the whole catalog; a shared CI runner is several times
 *  slower than a desk. */
const SLOW = 60_000;
let catalog: ReferenceCatalog;

// The build reads the whole program with the TypeScript checker: seconds
// locally, more on a shared CI runner.
beforeAll(() => {
  catalog = buildReferenceCatalog(ROOT);
}, 180_000);

const mod = (id: string): RefModule => {
  const m = findModule(catalog, id);
  if (!m) throw new Error(`no module ${id}`);
  return m;
};
const cls = (id: string, key: string) => {
  const c = mod(id).classes.find((x) => x.key === key);
  if (!c) throw new Error(`no ${key} in ${id}`);
  return c;
};
const byTs = (members: readonly RefMember[], name: string) =>
  members.find((x) => x.ts?.name === name);
const allModules = () => catalog.areas.flatMap((a) => a.modules);

describe("the catalog joins TypeScript and Wren", () => {
  test(
    "areas mirror the tree",
    () => {
      expect(catalog.areas.map((a) => a.id)).toEqual([
        "std",
        "gui",
        "system",
        "net",
        "lib",
        "wren",
        "wren-testie",
        "apps",
      ]);
      // An app's service is a page of its own: Atlas's, imported as "atlas".
      const apps = requiredFixtureValue(
        catalog.areas.find((a) => a.id === "apps"),
        'catalog.areas.find((a) => a.id === "apps")',
      );
      const atlas = apps.modules.find((m) => m.wrenModule === "atlas");
      expect(atlas?.service).toBe("Atlas");
      expect(atlas?.members.map((m) => m.wren?.name)).toContain("route");
    },
    SLOW,
  );

  test(
    "Files: a generated service, member for member",
    () => {
      const files = mod("system/files");
      expect(files.file).toBe("sdk/system/files.ts");
      expect(files.wrenModule).toBe("system/files");
      expect(files.service).toBe("Files");
      const readText = requiredFixtureValue(
        byTs(files.members, "readText"),
        'Files: a generated service, member for member requires byTs(files.members, "readText")',
      );
      expect(
        requiredFixtureValue(
          readText.ts,
          "Files: a generated service, member for member requires readText.ts",
        ).signatures[0],
      ).toContain("readText(path: string)");
      expect(
        requiredFixtureValue(
          readText.wren,
          "Files: a generated service, member for member requires readText.wren",
        ).signatures,
      ).toContain("Files.readText(path)");
      expect(readText.summary.length).toBeGreaterThan(10);
    },
    SLOW,
  );

  test(
    "JSON: a Wren class joined to TypeScript's module functions",
    () => {
      const json = mod("std/json");
      expect(allModules().filter((m) => m.id === "std/json")).toHaveLength(1);
      expect(json.file).toBe("sdk/std/json.ts");
      expect(json.wrenModule).toBe("std/json");
      expect(
        requiredFixtureValue(
          requiredFixtureValue(
            byTs(json.members, "parse"),
            'JSON: a Wren class joined to TypeScript\'s module functions requires byTs(json.members, "parse")',
          ).wren,
          'JSON: a Wren class joined to TypeScript\'s module functions requires byTs(json.members, "parse")!.wren',
        ).signatures,
      ).toEqual(["JSON.parse(string)"]);
      expect(
        requiredFixtureValue(
          requiredFixtureValue(
            byTs(json.members, "stringify"),
            'JSON: a Wren class joined to TypeScript\'s module functions requires byTs(json.members, "stringify")',
          ).wren,
          'JSON: a Wren class joined to TypeScript\'s module functions requires byTs(json.members, "stringify")!.wren',
        ).signatures,
      ).toEqual(["JSON.stringify(object)"]);
      // Wren's tokenize has no TypeScript side: kept, marked.
      const tokenize = requiredFixtureValue(
        json.members.find((x) => x.wren?.name === "tokenize"),
        'JSON: a Wren class joined to TypeScript\'s module functions requires json.members.find((x) => x.wren?.name === "tokenize")',
      );
      expect(tokenize.ts).toBeNull();
      expect(json.classes.some((c) => c.key === "JSON")).toBe(false);
      // JSON is the module's service: Open in Help on it lands here.
      expect(json.service).toBe("JSON");
      expect(referenceClassTopic(catalog, "JSON")).toBe("ref:std/json");
      expect(json.wrenDoc).toContain("turns JSON text into Wren values");
    },
    SLOW,
  );

  test(
    "Signal: the hand-written Wren twin, joined by HAND_WRITTEN_TWINS",
    () => {
      const signal = mod("std/signal");
      expect(signal.wrenModule).toBe("std/signal");
      expect(
        requiredFixtureValue(
          requiredFixtureValue(
            byTs(signal.members, "signal"),
            'Signal: the hand-written Wren twin, joined by HAND_WRITTEN_TWINS requires byTs(signal.members, "signal")',
          ).wren,
          'Signal: the hand-written Wren twin, joined by HAND_WRITTEN_TWINS requires byTs(signal.members, "signal")!.wren',
        ).signatures,
      ).toEqual(["Signal.new(initial)"]);
      // Two arities: the labeled one names the formula in a CycleError.
      expect(
        requiredFixtureValue(
          requiredFixtureValue(
            byTs(signal.members, "computed"),
            'Signal: the hand-written Wren twin, joined by HAND_WRITTEN_TWINS requires byTs(signal.members, "computed")',
          ).wren,
          'Signal: the hand-written Wren twin, joined by HAND_WRITTEN_TWINS requires byTs(signal.members, "computed")!.wren',
        ).signatures,
      ).toEqual(["Signal.computed(fn)", "Signal.computed(fn, label)"]);
      const s = cls("std/signal", "Signal");
      expect(
        requiredFixtureValue(
          s.wren,
          "Signal: the hand-written Wren twin, joined by HAND_WRITTEN_TWINS requires s.wren",
        ).name,
      ).toBe("Signal");
      expect(
        requiredFixtureValue(
          requiredFixtureValue(
            byTs(s.members, "set"),
            'Signal: the hand-written Wren twin, joined by HAND_WRITTEN_TWINS requires byTs(s.members, "set")',
          ).wren,
          'Signal: the hand-written Wren twin, joined by HAND_WRITTEN_TWINS requires byTs(s.members, "set")!.wren',
        ).signatures,
      ).toEqual(["set(value)"]);
      // Wren's `value` property is sugar TypeScript lacks: kept, marked.
      const value = requiredFixtureValue(
        s.members.find((x) => x.wren?.name === "value"),
        'Signal: the hand-written Wren twin, joined by HAND_WRITTEN_TWINS requires s.members.find((x) => x.wren?.name === "value")',
      );
      expect(value.ts).toBeNull();
      // The statics the module functions stand for are not listed twice.
      expect(s.members.some((x) => x.wren?.signatures.includes("Signal.new(initial)"))).toBe(false);
      expect(
        requiredFixtureValue(
          cls("std/signal", "ReadSignal").wren,
          'Signal: the hand-written Wren twin, joined by HAND_WRITTEN_TWINS requires cls("std/signal", "ReadSignal").wren',
        ).name,
      ).toBe("Computed");
    },
    SLOW,
  );

  test(
    "Button: a generated widget; a member not generated yet would be marked",
    () => {
      const button = cls("gui/toolkit", "Button");
      expect(
        requiredFixtureValue(
          button.ts,
          "Button: a generated widget; a member not generated yet would be marked requires button.ts",
        ).extends,
      ).toBe("Widget");
      expect(
        requiredFixtureValue(
          button.wren,
          "Button: a generated widget; a member not generated yet would be marked requires button.wren",
        ).name,
      ).toBe("Button");
      expect(
        requiredFixtureValue(
          requiredFixtureValue(
            byTs(button.members, "constructor"),
            'Button: a generated widget; a member not generated yet would be marked requires byTs(button.members, "constructor")',
          ).wren,
          'Button: a generated widget; a member not generated yet would be marked requires byTs(button.members, "constructor")!.wren',
        ).signatures,
      ).toContain("Button.new()");
      const toolkit = mod("gui/toolkit");
      // Every toolkit member generates now (G1); the mark stays for any that
      // a later slice defers.
      const pending = toolkit.classes.flatMap((c) => c.members).filter((x) => x.pending);
      for (const x of pending) expect(x.wren).toBeNull();
      const page = requiredFixtureValue(
        referencePage(catalog, "ref:gui/toolkit:Button", "wren"),
        'Button: a generated widget; a member not generated yet would be marked requires referencePage(catalog, "ref:gui/toolkit:Button", "wren")',
      );
      expect(page).toContain('import "gui/toolkit" for Button');
      if (button.members.some((x) => x.pending)) expect(page).toContain("not in Wren yet");
    },
    SLOW,
  );

  test(
    "Color: a value class, its module function merged in as a static",
    () => {
      const color = cls("std/color", "Color");
      expect(
        requiredFixtureValue(
          color.wren,
          "Color: a value class, its module function merged in as a static requires color.wren",
        ).crossing,
      ).toBe("value");
      expect(
        requiredFixtureValue(
          requiredFixtureValue(
            byTs(mod("std/color").members, "normalizeHex"),
            'Color: a value class, its module function merged in as a static requires byTs(mod("std/color").members, "normalizeHex")',
          ).wren,
          'Color: a value class, its module function merged in as a static requires byTs(mod("std/color").members, "normalizeHex")!.wren',
        ).signatures[0],
      ).toMatch(/^Color\.normalizeHex\(/);
    },
    SLOW,
  );

  test(
    "TypeScript-only and Wren-only modules are kept, and say so",
    () => {
      const tsOnly = allModules().filter((m) => m.file && m.wrenModule === null);
      expect(tsOnly.length).toBeGreaterThan(20);
      expect(mod("lib/history").wrenModule).toBeNull();
      expect(referencePage(catalog, "ref:lib/history", "wren")).toContain("TypeScript only");
      expect(mod("wren/stdlib/folder-action").file).toBeNull();
      expect(cls("wren/builtin", "Ensure").ts).toBeNull();
      expect(referencePage(catalog, "ref:wren/builtin:Ensure", "ts")).toContain("Wren only");
    },
    SLOW,
  );

  test(
    "every generated Wren signature lands in the catalog",
    () => {
      const have = new Set<string>();
      for (const m of allModules())
        for (const x of [...m.members, ...m.classes.flatMap((c) => c.members)])
          for (const s of x.wren?.signatures ?? []) have.add(s);
      const missing: string[] = [];
      for (const g of GENERATED_MODULES)
        for (const d of g.descriptors) {
          if (d.kind === "topic") continue;
          for (const s of bindingSignatures(d)) {
            const display = s.isStatic ? `${d.name}.${s.display}` : s.display;
            if (!have.has(display)) missing.push(`${d.name} ${display}`);
          }
        }
      expect(missing).toEqual([]);
    },
    SLOW,
  );
});

describe("pages, Index and links", () => {
  test(
    "every reference page renders in both languages",
    () => {
      const outline = buildOutline(APP_TABLE as unknown as AppsMap, catalog, "ts");
      const refLeaves = outline.leaves.filter((l) => l.id === "ref" || l.id.startsWith("ref:"));
      expect(refLeaves.length).toBeGreaterThan(300);
      for (const leaf of refLeaves)
        for (const lang of ["ts", "wren"] as const) {
          const md = requiredFixtureValue(
            referencePage(catalog, leaf.id, lang),
            "every reference page renders in both languages requires referencePage(catalog, leaf.id, lang)",
          );
          expect(`${lang} ${leaf.id}: ${md.slice(0, 12)}`).not.toContain("# Not found");
        }
    },
    SLOW,
  );

  test(
    "the import line is the reader's language",
    () => {
      const wren = requiredFixtureValue(
        referencePage(catalog, "ref:system/files", "wren"),
        'the import line is the reader\'s language requires referencePage(catalog, "ref:system/files", "wren")',
      );
      expect(wren).toContain('import "system/files" for Files');
      const ts = requiredFixtureValue(
        referencePage(catalog, "ref:system/files", "ts"),
        'the import line is the reader\'s language requires referencePage(catalog, "ref:system/files", "ts")',
      );
      expect(ts).toContain('from "../../sdk/system/files.ts";');
      // In TypeScript, a Wren example stands in (labelled as one) only
      // where a member has no TypeScript example of its own.
      expect(ts).toContain("*In Wren:*");
      expect(ts).toContain("```ts\nimport { exists, folder, readText, writeText }");
    },
    SLOW,
  );

  test(
    "each language shows its own examples, the other's only where it has none",
    () => {
      const ts = requiredFixtureValue(
        referencePage(catalog, "ref:system/prefs", "ts"),
        'each language shows its own examples, the other\'s only where it has none requires referencePage(catalog, "ref:system/prefs", "ts")',
      );
      expect(ts).toContain("```ts\nimport { getAppValue, setAppValue }");
      expect(ts).not.toContain("```wren");
      expect(ts).not.toContain("*In Wren:*");
      const wren = requiredFixtureValue(
        referencePage(catalog, "ref:system/prefs", "wren"),
        'each language shows its own examples, the other\'s only where it has none requires referencePage(catalog, "ref:system/prefs", "wren")',
      );
      expect(wren).toContain('Prefs.set("counter", "runs", runs + 1)');
      expect(wren).not.toContain("```ts");
      // Window.title has only a TypeScript example: the Wren page shows it,
      // captioned.
      const win = requiredFixtureValue(
        referencePage(catalog, "ref:gui/toolkit:Window", "wren"),
        'each language shows its own examples, the other\'s only where it has none requires referencePage(catalog, "ref:gui/toolkit:Window", "wren")',
      );
      const title = win.slice(win.indexOf("### `title`"), win.indexOf("### `pageSetup`"));
      expect(title).toContain("*In TypeScript:*\n\n```ts\nwindow.title(");
    },
    SLOW,
  );

  test(
    "the Index finds a member by either spelling",
    () => {
      const entries = referenceIndexEntries(catalog);
      const prefs = entries.filter((e) => e.label === "getAppValue (system/prefs)");
      expect(prefs.map((e) => e.value)).toEqual(["ref:system/prefs"]);
      expect(entries.some((e) => e.label === "Prefs.get" && e.value === "ref:system/prefs")).toBe(
        true,
      );
      const outline = buildOutline(APP_TABLE as unknown as AppsMap, catalog, "ts");
      const index = buildIndexEntries(outline, entries);
      expect(
        filterIndexEntries(index, "Button").some((e) => e.value === "ref:gui/toolkit:Button"),
      ).toBe(true);
    },
    SLOW,
  );

  test(
    "class lookups and cross-links",
    () => {
      expect(referenceClassTopic(catalog, "Files")).toBe("ref:system/files");
      expect(referenceClassTopic(catalog, "Signal")).toBe("ref:std/signal:Signal");
      expect(referenceClassTopic(catalog, "Button")).toBe("ref:gui/toolkit:Button");
      const links = referenceLinkMap(catalog);
      expect(links.get("sdk/system/files.ts")).toBe("ref:system/files");
      expect(links.get("Signal")).toBe("ref:std/signal:Signal");
    },
    SLOW,
  );

  test(
    "Wren and TypeScript examples become code editors",
    () => {
      const { document, examples } = codeExamples(
        markdownDocument("Text\n\n```wren\nSystem.print(1)\n```\n\n```text\nsig\n```\n"),
      );
      expect([...examples.values()]).toEqual([{ language: "wren", text: "System.print(1)" }]);
      expect(document.blocks.map((b) => b.kind)).toEqual(["paragraph", "embed", "code"]);
    },
    SLOW,
  );

  test(
    "every help:// link in Help's pages resolves to a page",
    async () => {
      const fetchText = (path: string) =>
        fixturePromise(() => readFileSync(join(ROOT, path), "utf8"));
      const apps = APP_TABLE as unknown as AppsMap;
      const wren = createWrenCatalog(APP_TABLE, fetchText);
      await wren.ensureLoaded();
      const outline = buildOutline(apps, catalog, "ts", wren);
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
      for (const leaf of outline.leaves) {
        if (!leaf.id.startsWith("wren") && !leaf.id.startsWith("ref") && leaf.id !== "welcome")
          continue;
        for (const lang of ["ts", "wren"] as const)
          sources.push([
            `${lang} ${leaf.id}`,
            await loadMarkdown(leaf.id, apps, catalog, lang, wren),
          ]);
      }
      const broken: string[] = [];
      let checked = 0;
      // An address in a code span (`help://wren`) is text, not a link.
      for (const [where, md] of sources)
        for (const m of md.matchAll(/(?<!`)help:\/\/([^)\s"'>]+)/g)) {
          checked++;
          if (!leaves.has(m[1])) broken.push(`${where} → ${String(m[1])}`);
        }
      expect([...new Set(broken)]).toEqual([]);
      expect(checked).toBeGreaterThan(1000);
    },
    SLOW,
  );
});

describe("examples in the reader's language", () => {
  const WREN = "```wren\nSystem.print(1)\n```";
  const WREN_ERROR = "```wren error\nnope\n```";
  const TS = "```ts\nconsole.log(1);\n```";
  const TEXT = "```text\nf(x: number): void\n```";

  test("both languages: each reader sees only their own", () => {
    const doc = `Prose.\n\n${TEXT}\n\n${WREN}\n\n${WREN_ERROR}\n\n${TS}`;
    expect(examplesFor(doc, "ts")).toBe(`Prose.\n\n${TEXT}\n\n${TS}`);
    expect(examplesFor(doc, "wren")).toBe(`Prose.\n\n${TEXT}\n\n${WREN}\n\n${WREN_ERROR}`);
  });

  test("one language only: the other reader sees it, captioned", () => {
    expect(examplesFor(`Prose.\n\n${WREN}`, "ts")).toBe(`Prose.\n\n*In Wren:*\n\n${WREN}`);
    expect(examplesFor(`Prose.\n\n${WREN}`, "wren")).toBe(`Prose.\n\n${WREN}`);
    expect(examplesFor(`Prose.\n\n${TS}`, "wren")).toBe(`Prose.\n\n*In TypeScript:*\n\n${TS}`);
  });

  test("no examples: the doc is unchanged", () => {
    expect(examplesFor(`Prose.\n\n${TEXT}`, "ts")).toBe(`Prose.\n\n${TEXT}`);
    expect(examplesFor("", "wren")).toBe("");
  });

  test("a Wren doc with no example of its own borrows the TypeScript ones", () => {
    expect(withFallbackExamples("Wren prose.", `TS prose.\n\n${TS}`)).toBe(`Wren prose.\n\n${TS}`);
    expect(withFallbackExamples(`Wren prose.\n\n${WREN}`, `TS.\n\n${TS}`)).toBe(
      `Wren prose.\n\n${WREN}`,
    );
    expect(withFallbackExamples("Wren prose.", "TS prose.")).toBe("Wren prose.");
  });
});
