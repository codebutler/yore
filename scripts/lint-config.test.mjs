import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  closeSync,
  copyFileSync,
  mkdtempSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { lintParts, namesPaths } from "./lint.mjs";

const oxlint = fileURLToPath(new URL("../node_modules/oxlint/bin/oxlint", import.meta.url));
const config = fileURLToPath(new URL("../.oxlintrc.json", import.meta.url));
const root = fileURLToPath(new URL("../", import.meta.url));

/** @param {string} source @param {string} [relPath] */
function lint(source, relPath = "fixture.ts") {
  const directory = mkdtempSync(join(tmpdir(), "pc-lint-config-"));
  try {
    const target = join(directory, relPath);
    const localConfig = join(directory, ".oxlintrc.json");
    copyFileSync(config, localConfig);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(
      join(directory, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          target: "ES2022",
          module: "ESNext",
          moduleResolution: "Bundler",
          noEmit: true,
          types: [],
          lib: ["ES2022", "WebWorker"],
        },
        files: [relPath],
      }),
    );
    writeFileSync(target, source);
    const result = spawnSync(
      process.execPath,
      [oxlint, "--config", localConfig, "--format", "json", "--max-warnings", "0", target],
      { cwd: root, encoding: "utf8", timeout: 30_000 },
    );
    if (result.error) throw result.error;
    expect(result.signal).toBeNull();
    // Empty output, invalid JSON, and backend failures must never pass as a clean lint.
    /** @type {unknown} */
    let report;
    try {
      report = JSON.parse(result.stdout);
    } catch (error) {
      throw new Error(
        `Oxlint did not return JSON (exit ${String(result.status)}):\n${result.stdout}\n${result.stderr}`,
        { cause: error },
      );
    }
    if (
      typeof report !== "object" ||
      report === null ||
      !("diagnostics" in report) ||
      !Array.isArray(report.diagnostics)
    ) {
      throw new Error("Oxlint JSON must contain a diagnostics array");
    }
    /** @type {unknown[]} */
    const diagnostics = report.diagnostics;
    const codes = diagnostics.map((diagnostic) => {
      if (
        typeof diagnostic !== "object" ||
        diagnostic === null ||
        !("code" in diagnostic) ||
        typeof diagnostic.code !== "string"
      ) {
        throw new Error("Every Oxlint diagnostic must contain a string rule code");
      }
      return diagnostic.code;
    });
    expect(result.stderr).toBe("");
    return { status: result.status, codes };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test("strict lint accepts valid typed code", () => {
  const result = lint("export const double = (value: number): number => value * 2;\n");
  expect(result.status).toBe(0);
  expect(result.codes).toEqual([]);
});

test("strict lint permits explicit receiver-free callbacks while rejecting void data", () => {
  const safe = lint(`
interface Service { run(this: void): number }
declare const service: Service;
export const run = service.run;
`);
  expect(safe.status).toBe(0);
  expect(safe.codes).toEqual([]);
  const unsafe = lint("export interface Data { value: void }\n");
  expect(unsafe.status).toBe(1);
  expect(unsafe.codes).toContain("typescript(no-invalid-void-type)");
});

test("strict lint still rejects detached receiver-dependent methods", () => {
  const result = lint(`
interface Service { run(): number }
declare const service: Service;
export const run = service.run;
`);
  expect(result.status).toBe(1);
  expect(result.codes).toContain("typescript(unbound-method)");
});

test("strict lint checks unsafe assignments using the type-aware backend", () => {
  const result = lint("declare const input: any;\nexport const value: string = input;\n");
  expect(result.status).toBe(1);
  expect(result.codes).toContain("typescript(no-unsafe-assignment)");
});

test("strict lint rejects floating promises and async callbacks assigned to void", () => {
  const result = lint(`
declare function work(): Promise<void>;
declare function register(callback: () => void): void;
work();
register(async () => { await work(); });
`);
  expect(result.status).toBe(1);
  expect(result.codes).toContain("typescript(no-floating-promises)");
  expect(result.codes).toContain("typescript(no-misused-promises)");
});

test("strict lint accepts awaited promises and callbacks with explicit rejection handling", () => {
  const result = lint(`
declare function work(): Promise<void>;
declare function register(callback: () => void): void;
export async function run(): Promise<void> { await work(); }
register(() => { work().catch(() => {}); });
`);
  expect(result.status).toBe(0);
  expect(result.codes).toEqual([]);
});

test("lint bans raw indexedDB in production apps/ files while allowing tests and sdk/", () => {
  const appViolation = lint('export const req = indexedDB.open("demo");\n', "apps/demo/store.ts");
  expect(appViolation.status).toBe(1);
  expect(appViolation.codes).toContain("eslint(no-restricted-globals)");

  const appTest = lint(
    'export const has = typeof indexedDB === "object";\n',
    "apps/demo/store.test.ts",
  );
  expect(appTest.status).toBe(0);
  expect(appTest.codes).toEqual([]);

  const sdkFile = lint('export const has = typeof indexedDB === "object";\n', "sdk/platform/db.ts");
  expect(sdkFile.status).toBe(0);
  expect(sdkFile.codes).toEqual([]);
});

test("the lint parts hold every file that Oxlint takes from the whole tree, once", () => {
  // Into a file: through a pipe the list has come cut short in the middle of a
  // name, from an Oxlint that still exited with 0.
  const files = (/** @type {string[]} */ paths) => {
    const directory = mkdtempSync(join(tmpdir(), "pc-lint-files-"));
    const list = join(directory, "list");
    const out = openSync(list, "w");
    try {
      const result = spawnSync(process.execPath, [oxlint, "--debug=files", ...paths], {
        cwd: root,
        stdio: ["ignore", out, "inherit"],
      });
      expect(result.status).toBe(0);
      const listed = readFileSync(list, "utf8");
      expect(listed.at(-1)).toBe("\n");
      return listed.split("\n").filter(Boolean);
    } finally {
      closeSync(out);
      rmSync(directory, { recursive: true });
    }
  };
  const parts = lintParts(readdirSync(join(root, "sdk")));
  const whole = files(["apps", "sdk", "shell", "scripts"]);
  expect(whole.length).toBeGreaterThan(5_000);
  expect(parts.flatMap(files).sort()).toEqual(whole.sort());
  // Oxlint starts eight times, and the runner is shared.
}, 60_000);

test("a new folder in sdk/ is linted without being named", () => {
  expect(lintParts(["gui", "platform", "new-folder", "wren"])).toEqual([
    ["apps"],
    ["sdk/platform"],
    ["sdk/wren"],
    ["sdk/gui", "sdk/new-folder"],
    ["shell"],
    ["scripts"],
  ]);
});

test("only a path narrows the lint, never an option's value", () => {
  expect(namesPaths(["--max-warnings", "0"])).toBe(false);
  expect(namesPaths(["--config", ".oxlintrc.strict.json", "--max-warnings", "0"])).toBe(false);
  expect(namesPaths(["--fix"])).toBe(false);
  expect(namesPaths(["--max-warnings", "0", "sdk/gui/menu.ts"])).toBe(true);
  expect(namesPaths(["--fix", "shell"])).toBe(true);
});
