import { expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  packPrograms,
  packProgram,
  programProblems,
  treeProblems,
} from "./package-linux-desktop.mjs";

test("a packed program does what it did, and keeps its names", async () => {
  const source = `// a comment
    class  WidgetKernel { static #made = 0;   make() { return ++WidgetKernel.#made } }
    const text = \`two  spaces
kept\`;
    export const answer = [new WidgetKernel().make(), WidgetKernel.name, text];
    if (false) { unreachable() }
`;
  const packed = packProgram(source);
  expect(packed.length).toBeLessThan(source.length);
  expect(packed).not.toContain("a comment");
  const file = join(mkdtempSync(join(tmpdir(), "yore-pack-")), "packed.mjs");
  writeFileSync(file, packed);
  const program = /** @type {{ answer: unknown }} */ (await import(file));
  expect(program.answer).toEqual([1, "WidgetKernel", "two  spaces\nkept"]);
});

test("the same program in two apps is one file", () => {
  const root = mkdtempSync(join(tmpdir(), "yore-pack-"));
  for (const app of ["a", "b"]) {
    mkdirSync(join(root, app));
    // The builder's own folder names differ, in comments only.
    writeFileSync(join(root, app, "worker.mjs"), `// /tmp/${app}\nconsole.log(1);\n`);
  }
  writeFileSync(join(root, "a/main.mjs"), "console.log(2);\n");
  symlinkSync("main.mjs", join(root, "a/link.mjs"));
  expect(packPrograms([join(root, "a"), join(root, "b")])).toMatchObject({ programs: 3, files: 2 });
  const [a, b] = ["a", "b"].map((app) => statSync(join(root, app, "worker.mjs")));
  expect(a?.ino).toBe(b?.ino);
  expect(readFileSync(join(root, "b/worker.mjs"), "utf8").trim()).toBe("console.log(1);");
});

test("a link to nothing and an entry that starts nothing are told", () => {
  const root = mkdtempSync(join(tmpdir(), "yore-tree-"));
  mkdirSync(join(root, "usr/bin"), { recursive: true });
  mkdirSync(join(root, "usr/share/applications"), { recursive: true });
  symlinkSync("../lib/yore/yore-launch", join(root, "usr/bin/yore-calc"));
  symlinkSync("/usr/bin/env", join(root, "usr/bin/out"));
  writeFileSync(
    join(root, "usr/share/applications/a.desktop"),
    "[Desktop Entry]\nExec=yore-gone %U\n",
  );
  const told = treeProblems(root).join("\n");
  expect(told).toContain("yore-calc links to nothing");
  expect(told).toContain("out links out of the package");
  expect(told).toContain("a.desktop starts yore-gone");
  expect(told).toContain("usr/lib/yore/bun is missing");
  expect(told).toContain("usr/bin/yore-greeter is missing");
});

test("a compiled program that reads the folder it is started in is refused", () => {
  const lib = mkdtempSync(join(tmpdir(), "yore-package-"));
  const bun = (/** @type {string} */ script) => {
    writeFileSync(join(lib, "bun"), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
    return programProblems(lib);
  };
  const right = `echo 'yore.aot holds no program ""' >&2; exit 64`;
  expect(bun(right)).toEqual([]);
  expect(bun(`cat .env >&2; ${right}`).join()).toContain("YORE_PROGRAM=read-from-dotenv");
  expect(bun("exit 1")).toHaveLength(1);
  rmSync(lib, { recursive: true, force: true });
});
