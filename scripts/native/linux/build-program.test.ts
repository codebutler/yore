import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dispatcherSource, sameFile } from "./build-program.ts";
import { packagedAppIds } from "./build-apps.ts";
import { JUST_IN_TIME, interpretedWebAssembly } from "./just-in-time.ts";

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});
function folder(files: Readonly<Record<string, string>>): string {
  const made = mkdtempSync(join(tmpdir(), "yore-program-test-"));
  folders.push(made);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(made, name), text);
  return made;
}

test("the entry runs the program it is asked for, and tells its children nothing", async () => {
  const root = folder({
    "a.ts": 'console.log("a", process.env.YORE_PROGRAM ?? "unset", process.argv[2]);',
    "b.ts": 'console.log("b");',
  });
  const entry = join(root, "main.ts");
  writeFileSync(
    entry,
    dispatcherSource(
      new Map([
        ["a", join(root, "a.ts")],
        ["b", join(root, "b.ts")],
      ]),
    ),
  );
  const run = async (name: string) => {
    const child = Bun.spawn([process.execPath, entry, "file.txt"], {
      env: { ...process.env, YORE_PROGRAM: name },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, error] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    return { out: out.trim(), error: error.trim(), status: await child.exited };
  };
  expect(await run("a")).toEqual({ out: "a unset file.txt", error: "", status: 0 });
  // Not a property every object has.
  for (const name of ["c", "toString"])
    expect(await run(name)).toEqual({
      out: "",
      error: `yore.aot holds no program "${name}"`,
      status: 64,
    });
});

test("workers of one name are one worker", () => {
  const one = folder({ "w.mjs": "// one/w.ts\nrun(1);" });
  const same = folder({ "w.mjs": "// same/w.ts\nrun(1);" });
  const none = folder({});
  const other = folder({ "w.mjs": "// one/w.ts\nrun(2);" });
  mkdirSync(join(none, "source"));
  expect(sameFile("w.mjs", [none, one, same])).toBe(join(one, "w.mjs"));
  expect(() => sameFile("w.mjs", [one, other])).toThrow("only one w.mjs");
  expect(() => sameFile("w.mjs", [none])).toThrow("No program has a w.mjs");
});

test("the apps that keep the JIT are apps Linux has", () => {
  const ids = packagedAppIds();
  expect(Object.keys(JUST_IN_TIME).filter((id) => !ids.includes(id))).toEqual([]);
});

test("an engine's WebAssembly is left out of the program, a library's is not", () => {
  expect(interpretedWebAssembly("vendor/qemu/qemu-system-aarch64.wasm")).toBe(true);
  expect(interpretedWebAssembly("vendor/wren/wren.wasm")).toBe(false);
  expect(interpretedWebAssembly("vendor/pdfium/pdfium.wasm")).toBe(false);
});
