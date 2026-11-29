import { fixturePromise } from "../std/testing/promise.ts";
import { required as requireFixture } from "../std/testing/required.ts";
// Every Wren text pc ships, for the tests that must hold over all of them:
// the diagnostics' false-positive gate (language/diagnostics.test.ts), the
// formatter's idempotence and semantic checks (format.test.ts) and the code
// actions' (language/actions.test.ts). Test-only (node:fs); a `.test.ts` so
// the strict typecheck, which excludes tests, never sees it.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { PRELUDE as BUZZ_PRELUDE } from "../../apps/buzz/scripts/prelude.ts";
import { SEED_SCRIPTS } from "../../apps/buzz/scripts/seed.ts";
import { SLIDE_PRELUDE } from "../../apps/slide/script-prelude.ts";
import { starterIndex } from "../../apps/spin/store.ts";
import { parseProject, type ProjectDoc } from "./runtime/project-model.ts";
import { resolveLibraries, type ResolvedLibraries } from "./runtime/libraries.ts";
import { resolveLibraryPath } from "./module-names.ts";
import { SAMPLES } from "../../apps/wrench/sample-catalog.ts";
import { generatedDocs } from "./reference.ts";

export const ROOT = join(import.meta.dir, "../..");

export interface CorpusText {
  readonly name: string;
  readonly source: string;
}

function walk(dir: string, ext: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path, ext) : path.endsWith(ext) ? [path] : [];
  });
}

/** Help's ```wren blocks, as help/wren-examples.test.ts runs them. `error`:
 *  the example fails on purpose. */
export function helpExamples(): (CorpusText & { readonly error: boolean })[] {
  const texts = [
    ...[...walk(join(ROOT, "docs/wren"), ".md"), join(ROOT, "apps", "wrench", "help.md")].map(
      (file) => ({ name: relative(ROOT, file), markdown: readFileSync(file, "utf8") }),
    ),
    // The generated classes' examples: JSDoc on their TypeScript.
    ...generatedDocs(),
  ];
  return wrenFences(texts);
}

/** The ```wren blocks of some markdown texts. */
function wrenFences(
  texts: readonly { name: string; markdown: string }[],
): (CorpusText & { readonly error: boolean })[] {
  const out: (CorpusText & { error: boolean })[] = [];
  for (const { name: file, markdown } of texts) {
    const lines = markdown.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const open = /^\s*```(\S*)\s*(.*)$/.exec(lines[i]);
      if (!open) continue;
      const body: string[] = [];
      let j = i + 1;
      while (j < lines.length && !/^\s*```\s*$/.test(lines[j])) body.push(lines[j++]);
      if (open[1] === "wren")
        out.push({
          name: `${file}:${String(i + 1)}`,
          source: body.join("\n"),
          error: /\berror\b/.test(open[2]),
        });
      i = j;
    }
  }
  return out;
}

/** Every shipped Wrench sample, parsed. */
export function wrenchSamples(): { file: string; project: ProjectDoc }[] {
  const dir = join(ROOT, "apps", "wrench", "samples");
  return readdirSync(dir)
    .filter((f) => f.endsWith(".wrench"))
    .map((file) => ({ file, project: parseProject(readFileSync(join(dir, file), "utf8")) }));
}

/** The libraries a Wrench sample imports (Phone Book's Contacts, Dinner
 *  Review's Controls pack), resolved from the sample files the catalog puts
 *  at those paths; null for a sample that imports none. */
export async function wrenchSampleLibraries(
  file: string,
  project: ProjectDoc,
): Promise<ResolvedLibraries | null> {
  const entry = SAMPLES.find((s) => s.file === file);
  if (!entry?.libraries) return null;
  const dir = join(ROOT, "apps", "wrench", "samples");
  // The catalog names each library as the sample's import does; the reader
  // is asked for the path that import resolves to.
  const at = (path: string) =>
    Object.entries(entry.libraries ?? {}).find(
      ([name]) => resolveLibraryPath(`/Home/Documents/${file}`, name) === path,
    )?.[1];
  return resolveLibraries(project, `/Home/Documents/${file}`, (path) => {
    return fixturePromise(() => {
      const sample = at(path);
      return sample ? readFileSync(join(dir, sample), "utf8") : null;
    });
  });
}

/** Every form's and module's code in the Wrench samples. */
export function wrenchSampleUnits(): CorpusText[] {
  return wrenchSamples().flatMap(({ file, project }) => [
    ...project.forms.map((f) => ({ name: `${file} ${f.doc.form.name}`, source: f.doc.code })),
    ...project.modules.map((m) => ({ name: `${file} ${m.name}`, source: m.code })),
  ]);
}

/** The desktop stdlib's `.wren` files. */
export function stdlibSources(): CorpusText[] {
  return walk(join(ROOT, "sdk", "wren", "stdlib"), ".wren").map((path) => ({
    name: relative(ROOT, path),
    source: readFileSync(path, "utf8"),
  }));
}

/** Buzz's seed scripts. */
export function buzzSeeds(): CorpusText[] {
  return Object.entries(SEED_SCRIPTS).map(([name, source]) => ({ name: `buzz ${name}`, source }));
}

/** The Wren that Buzz and Slide run under every user script. */
export function preludes(): CorpusText[] {
  return [
    { name: "apps/buzz/scripts/prelude.ts PRELUDE", source: BUZZ_PRELUDE },
    { name: "apps/slide/script-prelude.ts SLIDE_PRELUDE", source: SLIDE_PRELUDE },
  ];
}

/** ```wren blocks in shipped docs outside Help's docs/wren: the Buzz and
 *  cross-app scripting guides and every app's help page. */
/** The Wren fences of docs/buzz-scripting.md: Buzz scripts, which run over
 *  Buzz's prelude (its `Chat` is the prelude's, not net/chat's). */
export function buzzDocExamples(): (CorpusText & { readonly error: boolean })[] {
  const file = join(ROOT, "docs", "buzz-scripting.md");
  return wrenFences([{ name: relative(ROOT, file), markdown: readFileSync(file, "utf8") }]);
}

export function docExamples(): (CorpusText & { readonly error: boolean })[] {
  const files = [
    join(ROOT, "docs", "cross-app-scripting.md"),
    ...readdirSync(join(ROOT, "apps"))
      .map((app) => join(ROOT, "apps", app, "help.md"))
      .filter((file) => file !== join(ROOT, "apps", "wrench", "help.md"))
      .filter((file) => {
        try {
          return statSync(file).isFile();
        } catch {
          return false;
        }
      }),
  ];
  return wrenFences(
    files.map((file) => ({ name: relative(ROOT, file), markdown: readFileSync(file, "utf8") })),
  );
}

/** The <?wren ?> blocks of the web pages pc seeds (the desktop's own site and
 *  Spin's starter page), each page's blocks as one program, the way
 *  sdk/system/web/render.ts runs them. */
export function seededWebPages(): CorpusText[] {
  const defaults = readFileSync(join(ROOT, "shell", "system-defaults.ts"), "utf8");
  const pages = [
    { name: "apps/spin/store.ts starterIndex", body: starterIndex("example") },
    // The seeded site's page is a template literal in system-defaults.ts.
    {
      name: "shell/system-defaults.ts site index",
      body: requireFixture(
        /const body = `(# Welcome to [\s\S]*?)(?<!\\)`;/.exec(defaults),
        "corpus.test.ts:162: expected /const body = `(# Welcome to [\\s\\S]*?)(?<!\\\\)`;/ .exec(defaults)",
      )[1].replace(/\\(.)/g, "$1"),
    },
  ];
  return pages.map(({ name, body }) => ({
    name,
    source: [...body.matchAll(/<\?wren([\s\S]*?)\?>/g)].map((m) => m[1]).join("\n"),
  }));
}

/** The classes a net-web page's scripts get (Store, Req, Console), from
 *  sdk/system/web/render.ts. */
export function webPageRuntime(): string {
  const render = readFileSync(join(ROOT, "sdk", "system", "web", "render.ts"), "utf8");
  return requireFixture(
    /const RUNTIME = `([\s\S]*?)`;/.exec(render),
    "corpus.test.ts:177: expected /const RUNTIME = `([\\s\\S]*?)`;/.exec(render)",
  )[1].replace(/\$\{\w+\}/g, "");
}
