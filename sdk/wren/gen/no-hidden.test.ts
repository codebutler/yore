// No member is hidden from Wren: TypeScript and Wren share one public API
// (.claude/rules/wren.md, "One public API"). `@wren-hidden` stays in the
// tag vocabulary for an exception Eric approves; adding one means adding it
// here, with the approval, so it is a review question and never a default.

import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(import.meta.dir, "../../..");
const APPROVED: readonly string[] = [];

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (name === "node_modules" || name === "generated") continue;
      sources(path, out);
    } else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(path);
  }
  return out;
}

test("no source hides a member from Wren", () => {
  const found: string[] = [];
  for (const dir of ["sdk", "apps", "shell"])
    for (const file of sources(join(ROOT, dir))) {
      const rel = relative(ROOT, file);
      if (rel.startsWith("sdk/wren/gen/")) continue; // the generator names the tag
      readFileSync(file, "utf8")
        .split("\n")
        .forEach((line, index) => {
          if (/^\s*(\/\*\*|\*).*@wren-hidden\b/.test(line))
            found.push(`${rel}:${String(index + 1)}`);
        });
    }
  expect(found).toEqual([...APPROVED]);
});
