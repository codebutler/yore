// Every Wren text pc ships, for the tests that must hold over all of them:
// the diagnostics' false-positive gate (language/diagnostics.test.ts), the
// formatter's idempotence and semantic checks (format.test.ts) and the code
// actions' (language/actions.test.ts). Test-only (node:fs); a `.test.ts` so
// the strict typecheck, which excludes tests, never sees it.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { SEED_SCRIPTS } from "../../apps/buzz/scripts/seed.ts";
import { parseProject, type ProjectDoc } from "./runtime/project-model.ts";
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
  const out: (CorpusText & { error: boolean })[] = [];
  const texts = [
    ...[...walk(join(ROOT, "docs/wren"), ".md"), join(ROOT, "apps", "wrench", "help.md")].map(
      (file) => ({ name: relative(ROOT, file), markdown: readFileSync(file, "utf8") }),
    ),
    // The generated classes' examples: JSDoc on their TypeScript.
    ...generatedDocs(),
  ];
  for (const { name: file, markdown } of texts) {
    const lines = markdown.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const open = /^\s*```(\S*)\s*(.*)$/.exec(lines[i]!);
      if (!open) continue;
      const body: string[] = [];
      let j = i + 1;
      while (j < lines.length && !/^\s*```\s*$/.test(lines[j]!)) body.push(lines[j++]!);
      if (open[1] === "wren")
        out.push({
          name: `${file}:${i + 1}`,
          source: body.join("\n"),
          error: /\berror\b/.test(open[2]!),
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
