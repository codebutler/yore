import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scriptcTsconfig, summarizeTsc } from "./types.mjs";

test("fast types inherits project strict flags without importing project roots or DOM", () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-types-test-"));
  try {
    writeFileSync(
      join(dir, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          noUncheckedIndexedAccess: true,
          noImplicitOverride: true,
          noImplicitReturns: true,
          noUnusedLocals: true,
          noUnusedParameters: true,
          noFallthroughCasesInSwitch: true,
          lib: ["esnext", "dom"],
        },
        include: ["unrelated.ts"],
      }),
    );
    writeFileSync(join(dir, "unrelated.ts"), "unrelatedProjectRoot();\n");
    const entry = join(dir, "main.ts");
    writeFileSync(
      entry,
      `
export const indexed: string = ["x"][2];
export class Base { method() {} }
export class Child extends Base { method() {} }
export function partial(value: boolean) { if (value) return 1; }
const unused = 1;
export function parameter(unusedParameter: string) {}
export function fallthrough(value: number) {
  switch (value) { case 0: console.log(value); case 1: return; }
}
document.title = "must not be available";
`,
    );
    const config = join(dir, "fast.json");
    writeFileSync(config, JSON.stringify(scriptcTsconfig([entry], [])));
    const result = spawnSync("bun", ["--bun", "tsc", "--pretty", "false", "-p", config], {
      encoding: "utf8",
    });
    expect(result.error).toBeUndefined();
    expect(result.status).not.toBe(0);
    const output = result.stdout + result.stderr;
    for (const code of ["TS2322", "TS4114", "TS7030", "TS6133", "TS7029", "TS2584"])
      expect(output).toContain(code);
    expect(output).not.toContain("unrelatedProjectRoot");
    expect(output).not.toContain("unrelated.ts");
    expect(summarizeTsc(output).total).toBeGreaterThanOrEqual(7);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
