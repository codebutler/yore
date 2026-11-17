import { fixturePromise } from "../std/testing/promise.ts";
import { afterEach, describe, expect, test } from "bun:test";
import { checkWren, createWrenChecker } from "./compile-check.ts";
import { createTestVM, type TestVM } from "./test-vm.ts";
import { loadStdlibSource } from "./stdlib.ts";

const vms: TestVM[] = [];
const checkers: ReturnType<typeof createWrenChecker>[] = [];
async function vm() {
  const value = await createTestVM();
  vms.push(value);
  return value;
}
function checker(prelude = "") {
  const value = createWrenChecker(prelude);
  checkers.push(value);
  return value;
}
afterEach(async () => {
  for (const value of vms.splice(0)) await value.dispose();
  for (const value of checkers.splice(0)) value.dispose();
});

describe("I2 spike: the uncalled Fn wrapper is not a compiler sandbox", () => {
  test("classes are allowed, but module variable resolution changes", async () => {
    const source = "var Answer = 42\nclass Example {\n static answer { Answer }\n}";
    const raw = await vm();
    const wrapped = await vm();
    expect(await raw.interpret(source)).toBe(0);
    expect(await wrapped.interpret(`Fn.new {\n${source}\n}`)).toBe(1);
    expect(wrapped.errors()).toContainEqual({
      type: 0,
      module: "main",
      line: 4,
      message: "Error at 'Answer': Variable is used but not defined.",
    });
  });
  test("unfinished braces can escape the wrapper and execute user code", async () => {
    const wrapped = await vm();
    expect(await wrapped.interpret('Fn.new {\n}\nSystem.print("escaped")\nFn.new {\n}')).toBe(0);
    expect(wrapped.output()).toBe("escaped\n");
  });
});

describe("compile-only checks in the real vendored wasm", () => {
  test.each([
    "",
    "System.print(42)",
    "while (true) {}",
    "var Answer = 42\nclass Example {\n static answer { Answer }\n}\nSystem.print(Example.answer)",
    "class Example {\n static answer { Answer }\n}\nvar Answer = 42",
    "var answer = 42\nvar f = Fn.new { answer }\nf.call()",
    'import "random" for Random\nclass Example {\n static random { Random.new() }\n}',
    'import "missing-module" for Anything\nSystem.print(Anything)',
    "foreign class Example {\n foreign static unavailable()\n}",
    '#!/usr/bin/wren\nSystem.print("shebang")',
    "// last comment",
    "/* nested /* comment */ done */",
  ])("accepts module syntax without executing: %s", async (source) => {
    expect(await checkWren(source)).toEqual([]);
  });

  test.each([
    "var a =",
    "\n\nvar a =",
    "var a =\nvar b =\n",
    "break\ncontinue",
    'System.print("unterminated',
    'System.print("unterminated\nsecond line',
    "/* unterminated",
    "\n/* nested /* open */",
    "System.print(Missing)",
    "var a = 1\nvar a = 2",
    "}\nSystem.print(42)\nFn.new {",
    'System.print("%(1 + )")',
    "class Example {\n static answer { 1 + }\n}",
    "#!/usr/bin/wren\nvar a =",
    "\r\nvar a =",
  ])("matches raw compiler messages and exact lines: %s", async (source) => {
    const raw = await vm();
    expect(await raw.interpret(source)).toBe(1);
    expect(await checkWren(source)).toEqual(
      raw.errors().map(({ line, message }) => ({ line, message })),
    );
    expect(raw.output()).toBe("");
  });

  test("collects multiple diagnostics; does not hide a user's own break", async () => {
    const errors = await checkWren("break\ncontinue");
    expect(errors.map((e) => e.line)).toEqual([1, 2]);
  });
  test("never calls a host, even when source declares the bridge itself", async () => {
    expect(
      await checkWren(
        'class Host {\n foreign static call(name, arg)\n}\nHost.call("side.effect", "")',
      ),
    ).toEqual([]);
    // Worker callbacks throw on any output or host call, making these assertions
    // exercise the absence of execution rather than silently dropping effects.
  });
  test("full Scribe stdlib compiles as context without host services", async () => {
    const checks = checker(await loadStdlibSource());
    expect(
      await checks.checkWren(
        'import "system/scripting/apps" for Apps\nimport "system/dialog" for Dialog\nSystem.print(Apps.list())\nDialog.alert("do not show")',
      ),
    ).toEqual([]);
    expect(await checks.checkWren("\nvar answer =")).toEqual([
      { line: 2, message: "Error at end of file: Expected expression." },
    ]);
    // The bootstrap's own classes are taken; a generated class is not in
    // scope until imported, so its name is free.
    expect((await checks.checkWren("class Ensure {}"))[0]?.message).toContain("already defined");
    expect(await checks.checkWren("class App {}")).toEqual([]);
  });
  test("fresh module state between checks, even after a compile failure", async () => {
    const checks = checker();
    expect(await checks.checkWren("var Kept = 42")).toEqual([]);
    expect(await checks.checkWren("var Kept = 42")).toEqual([]);
    expect(await checks.checkWren("var Broken =")).not.toEqual([]);
    expect((await checks.checkWren("System.print(Kept)"))[0]?.message).toContain("not defined");
    expect(await checks.checkWren("var Broken = 42")).toEqual([]);
  });
  test("checks cannot see or alter a run VM's variables", async () => {
    const run = await vm();
    expect(await run.interpret("var Kept = 42")).toBe(0);
    expect((await checkWren("System.print(Kept)"))[0]?.message).toContain("not defined");
    expect(await checkWren("var Kept = 99")).toEqual([]);
    expect(await run.interpret("System.print(Kept)")).toBe(0);
    expect(run.output()).toBe("42\n");
  });
  test("concurrent callers receive their own results", async () => {
    const checks = checker();
    expect(
      await Promise.all([checks.checkWren("var a ="), checks.checkWren("System.print(1)")]),
    ).toEqual([[{ line: 1, message: "Error at end of file: Expected expression." }], []]);
  });
  test("cancel rejects pending work, next check respawns; dispose is final", async () => {
    const checks = checker();
    const pending = checks.checkWren("System.print(1)");
    checks.cancel();
    {
      expect(pending).rejects.toThrow("cancelled");
      await Promise.resolve();
    }
    expect(await checks.checkWren("System.print(1)")).toEqual([]);
    checks.dispose();
    {
      expect(checks.checkWren("")).rejects.toThrow("disposed");
      await Promise.resolve();
    }
  });
  test("bad context rejects instead of silently claiming a clean source", async () => {
    {
      expect(checker("var broken =").checkWren("System.print(1)")).rejects.toThrow();
      await Promise.resolve();
    }
  });
});

// A deliberately failed compilation skips Wren's constant-pool bookkeeping.
// Keep this limitation executable: an empty result is not a Run-success promise.
test("live checks do not preflight the bytecode constant limit", async () => {
  const source = Array.from({ length: 65537 }, (_, i) => String(i)).join("\n");
  const raw = await vm();
  expect(await raw.interpret(source)).toBe(1);
  expect(raw.errors()[0]?.message).toContain("65536 unique constants");
  expect(await checkWren(source)).toEqual([]);
});

test("an EOF invalid-byte sentinel hides an unfinished expression", async () => {
  const raw = await vm();
  expect(await raw.interpret("var a =\n\x01")).toBe(1);
  expect(raw.errors().map((e) => e.message)).toEqual(["Error: Invalid byte 0x1."]);
  expect(await checkWren("var a =")).toEqual([
    { line: 1, message: "Error at end of file: Expected expression." },
  ]);
});

test("lazy context can retry after a load failure", async () => {
  let calls = 0;
  const checks = createWrenChecker(() => {
    return fixturePromise(() => {
      if (++calls === 1) throw new Error("load failed");
      return "var Known = 1";
    });
  });
  checkers.push(checks);
  {
    expect(checks.checkWren("System.print(Known)")).rejects.toThrow("load failed");
    await Promise.resolve();
  }
  expect(await checks.checkWren("System.print(Known)")).toEqual([]);
});
