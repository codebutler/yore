/** @import { MigrationOptions } from "./migrate-tree.mjs" */
// scripts/migrate-tree.mjs on throwaway fixture trees: a file move, a
// directory move, a worker `new URL`, a dynamic import, an e2e `/js/…` URL
// string, Wren import strings, and the one-step git mv + commit.

import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { migrate } from "./migrate-tree.mjs";
import { createPathMapper, testOwner, loadTreeMap } from "./tree-map.mjs";

/** @type {string[]} */
const roots = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

/** A git repo holding `files`. */
/** @param {Record<string,string>} files */
function fixture(files) {
  const root = mkdtempSync(join(tmpdir(), "migrate-tree-"));
  roots.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, dirname(path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  /** @param {...string} args */
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
  git("init", "-q");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  git("config", "commit.gpgsign", "false");
  git("add", ".");
  git("commit", "-q", "-m", "init");
  return {
    root,
    git,
    read: /** @param {string} p */ (p) => readFileSync(join(root, p), "utf8"),
    has: /** @param {string} p */ (p) => existsSync(join(root, p)),
  };
}

/** @param {Record<string,string>} moves */
const map = (moves) => ({ areas: [{ id: "1", title: "test", moves }] });
/** @param {string} root @param {Record<string,string>} moves @param {MigrationOptions} extra */
const run = (root, moves, extra = {}) =>
  migrate({ root, map: map(moves), areas: ["1"], log: () => {}, ...extra });

describe("specifiers are re-relativized from the post-move location", () => {
  test("a moved file: its importers and its own imports", () => {
    const t = fixture({
      "js/a.ts": 'import { v } from "../vendor/x/x.mjs";\nexport const a = v;\n',
      "js/b.ts":
        'import { a } from "./a.ts";\nexport { a } from "./a.ts";\nimport type { A } from "./a";\n',
      "js/a.test.ts": 'import { a } from "./a.ts";\n',
      "vendor/x/x.mjs": "export const v = 1;\n",
    });
    const r = run(t.root, { "js/a.ts": "sdk/std/a.ts" });
    expect(r.ok).toBe(true);
    expect(t.read("sdk/std/a.ts")).toContain('from "../../vendor/x/x.mjs"');
    expect(t.read("js/b.ts")).toBe(
      'import { a } from "../sdk/std/a.ts";\nexport { a } from "../sdk/std/a.ts";\nimport type { A } from "../sdk/std/a";\n',
    );
    // The co-located test travelled with its module and still imports it.
    expect(t.read("sdk/std/a.test.ts")).toBe('import { a } from "./a.ts";\n');
    expect(t.has("js/a.ts")).toBe(false);
  });

  test("a moved directory keeps its inside imports and fixes the outside ones", () => {
    const t = fixture({
      "js/d/index.ts": 'export * from "./one.ts";\nimport "../top.ts";\n',
      "js/d/one.ts": "export const one = 1;\n",
      "js/d/sub/two.ts": 'import { one } from "../one.ts";\n',
      "js/top.ts": 'import { one } from "./d/index.ts";\nimport * as d from "./d";\n',
    });
    const r = run(t.root, { "js/d/": "sdk/system/dee/" });
    expect(r.ok).toBe(true);
    expect(t.read("sdk/system/dee/index.ts")).toBe(
      'export * from "./one.ts";\nimport "../../../js/top.ts";\n',
    );
    expect(t.read("sdk/system/dee/sub/two.ts")).toBe('import { one } from "../one.ts";\n');
    expect(t.read("js/top.ts")).toBe(
      'import { one } from "../sdk/system/dee/index.ts";\nimport * as d from "../sdk/system/dee";\n',
    );
  });

  test("a directory's index that becomes a named file", () => {
    const t = fixture({
      "js/vfs/index.ts": 'import { m } from "./mime.ts";\nexport const x = m;\n',
      "js/vfs/mime.ts": "export const m = 1;\n",
      "js/user.ts": 'import { x } from "./vfs/index.ts";\nimport type { X } from "./vfs";\n',
    });
    const r = run(t.root, {
      "js/vfs/index.ts": "sdk/system/files.ts",
      "js/vfs/": "sdk/system/files/internal/",
    });
    expect(r.ok).toBe(true);
    expect(t.read("sdk/system/files.ts")).toContain('from "./files/internal/mime.ts"');
    expect(t.read("js/user.ts")).toBe(
      'import { x } from "../sdk/system/files.ts";\nimport type { X } from "../sdk/system/files";\n',
    );
  });

  test("a worker spawned with new URL(…, import.meta.url)", () => {
    const t = fixture({
      "js/host.ts":
        'const w = new Worker(new URL("./host-worker.ts", import.meta.url), { type: "module" });\n',
      "js/host-worker.ts": 'import "./util.ts";\n',
      "js/util.ts": "export {};\n",
    });
    const r = run(t.root, { "js/host-worker.ts": "sdk/lib/emu/worker.ts" });
    expect(r.ok).toBe(true);
    expect(t.read("js/host.ts")).toContain('new URL("../sdk/lib/emu/worker.ts", import.meta.url)');
    expect(t.read("sdk/lib/emu/worker.ts")).toBe('import "../../../js/util.ts";\n');
  });

  test("a dynamic import, a type-position import and a JSDoc import", () => {
    const t = fixture({
      "js/lazy.ts": "export const lazy = 1;\n",
      "js/caller.ts":
        'export const load = () => import("./lazy.ts");\nexport type L = typeof import("./lazy.ts");\n',
      "js/old.js": '/** @type {import("./lazy.ts").L} */\nexport let x;\n',
    });
    const r = run(t.root, { "js/lazy.ts": "sdk/lib/lazy.ts" });
    expect(r.ok).toBe(true);
    expect(t.read("js/caller.ts")).toBe(
      'export const load = () => import("../sdk/lib/lazy.ts");\nexport type L = typeof import("../sdk/lib/lazy.ts");\n',
    );
    expect(t.read("js/old.js")).toContain('import("../sdk/lib/lazy.ts")');
  });

  test("a relative path string naming an existing file, read through new URL(name, …)", () => {
    const t = fixture({
      "sdk/gui/floating-layer.ts": "export {};\n",
      "sdk/platform/z.test.ts":
        'const files = ["../gui/floating-layer.ts", "./not-there.ts", "../gui/"];\nfor (const f of files) new URL(f, import.meta.url);\n',
    });
    const r = run(t.root, { "sdk/gui/floating-layer.ts": "sdk/gui/internal/floating-layer.ts" });
    expect(r.ok).toBe(true);
    // Only the exact existing file is rewritten; the rest are left alone.
    expect(t.read("sdk/platform/z.test.ts")).toContain(
      'const files = ["../gui/internal/floating-layer.ts", "./not-there.ts", "../gui/"];',
    );
  });

  test("a template literal's static directory prefix is re-relativized", () => {
    const t = fixture({
      "js/tts/voices/pico.ts":
        "export const f = (name: string) => new URL(`../../../vendor/pico/${name}`, import.meta.url);\n",
      "vendor/pico/en.bin": "x\n",
    });
    const r = run(t.root, { "js/tts/": "sdk/system/speech/internal/" });
    expect(r.ok).toBe(true);
    expect(t.read("sdk/system/speech/internal/voices/pico.ts")).toContain(
      "new URL(`../../../../../vendor/pico/${name}`, import.meta.url)",
    );
  });

  test("join(import.meta.dir, …) is a path from the file's own directory", () => {
    const t = fixture({
      "js/apps/help/x.test.ts":
        'const ROOT = join(import.meta.dir, "../../..");\nconst lib = resolve(import.meta.dir, "../../../vendor/x/x.js");\n',
      "vendor/x/x.js": "x\n",
    });
    const r = run(t.root, { "js/apps/": "apps/" });
    expect(r.ok).toBe(true);
    expect(t.read("apps/help/x.test.ts")).toBe(
      'const ROOT = join(import.meta.dir, "../..");\nconst lib = resolve(import.meta.dir, "../../vendor/x/x.js");\n',
    );
  });

  test("a template-literal specifier is reported, not guessed", () => {
    const t = fixture({
      "js/lib/load.ts":
        "export const f = (n: string) => fetch(new URL(`./missing/${n}`, import.meta.url));\n",
      "js/lib/data/a.txt": "a\n",
    });
    const r = run(t.root, { "js/lib/load.ts": "sdk/lib/load.ts" }, { dryRun: true });
    expect(r.rewrites.notes.some((n) => n.includes("computed specifier"))).toBe(true);
  });
});

describe("paths outside the module graph", () => {
  test("an e2e /js/… URL string, a tsconfig include and a comment", () => {
    const t = fixture({
      "js/app-registry.ts": "export const openApp = () => {};\n",
      "scripts/e2e/probe.mjs":
        'await page.evaluate(async () => (await import("/sdk/system/apps.ts")).openApp("calc"));\n',
      "tsconfig.json": '{ "files": ["js/app-registry.ts"], "include": ["js/**/*.ts"] }\n',
      "js/other.ts": "// see js/app-registry.ts (and ../js/app-registry.ts, left alone)\n",
    });
    const r = run(t.root, { "js/app-registry.ts": "sdk/system/apps.ts" });
    expect(r.ok).toBe(true);
    expect(t.read("scripts/e2e/probe.mjs")).toContain('import("/sdk/system/apps.ts")');
    // A glob over a directory that did not move whole is left for a human.
    expect(t.read("tsconfig.json")).toBe(
      '{ "files": ["sdk/system/apps.ts"], "include": ["js/**/*.ts"] }\n',
    );
    expect(t.read("js/other.ts")).toBe(
      "// see sdk/system/apps.ts (and ../js/app-registry.ts, left alone)\n",
    );
  });

  test("a workflow path filter over a directory that split lists each destination", () => {
    const t = fixture({
      "js/packages/install.ts": "export {};\n",
      "js/packages/registry.ts": "export {};\n",
      "js/packages/manifests/a.ts": "export {};\n",
      ".github/workflows/e2e.yml":
        "jobs:\n  changes:\n    steps:\n      - with:\n          filters: |\n            atlas:\n              - 'js/packages/**'\n              - 'test-fixtures/**'\n",
    });
    const r = run(t.root, {
      "js/packages/install.ts": "sdk/system/packages.ts",
      "js/packages/": "sdk/system/packages/internal/",
    });
    expect(r.ok).toBe(true);
    expect(t.read(".github/workflows/e2e.yml")).toContain(
      "              - 'sdk/system/packages.ts'\n              - 'sdk/system/packages/internal/**'\n              - 'test-fixtures/**'\n",
    );
  });

  test("a mention of a directory that split follows its directory entry", () => {
    const t = fixture({
      "js/kernel/wasi/futex.ts": "export {};\n",
      "js/kernel/wasi/host.ts": "export {};\n",
      "js/note.ts": "// the SyncVfs interface lives in js/kernel/wasi/\n",
    });
    run(t.root, {
      "js/kernel/wasi/futex.ts": "sdk/system/kernel/futex.ts",
      "js/kernel/": "sdk/system/kernel/internal/",
    });
    expect(t.read("js/note.ts")).toBe(
      "// the SyncVfs interface lives in sdk/system/kernel/internal/wasi/\n",
    );
  });

  test("a directory that moved whole rewrites its globs", () => {
    const t = fixture({
      "js/apps/calc/index.ts": "export {};\n",
      "package.json": '{ "scripts": { "lint": "oxlint js/apps/**/*.ts" } }\n',
    });
    const r = run(t.root, { "js/apps/": "apps/" });
    expect(r.ok).toBe(true);
    expect(t.read("package.json")).toContain('"oxlint apps/**/*.ts"');
  });
});

describe("Wren modules follow their TypeScript path", () => {
  test("import strings, hasModule and the generated descriptors", () => {
    const t = fixture({
      "js/time.ts": "/**\n * Clock.\n * @wren-service\n */\nexport function now() { return 0; }\n",
      "js/wren/generated/index.ts":
        'import { MODULE as m_time } from "./time/index.ts";\nexport const G = [m_time];\n',
      "js/wren/generated/time/index.ts":
        'import { now } from "../../../time.ts";\nexport const MODULE = { now };\n',
      "js/wren/runtime.ts": 'import { MODULE } from "./generated/time/index.ts";\n',
      "docs/wren/guide.md":
        '```wren\nimport "time" for Time\nSystem.print(Runtime.hasModule("time"))\n```\n',
      "js/apps/x/sample.wrench": 'code: |\n  import "time" for Time\n',
      "js/wren/vm.test.ts":
        'const src = "import \\"time\\" for Time";\nconst two = \'import "a" for A\\nimport "time" for T\';\n',
    });
    // No bun scripts/build-wren-bindings.mjs in the fixture: regeneration is
    // attempted and fails softly; everything below is the codemod's own work.
    const r = run(t.root, { "js/time.ts": "sdk/std/time.ts" });
    expect(r.ok).toBe(true);
    expect([...r.rewrites.wren]).toEqual([["time", "std/time"]]);
    expect(t.read("docs/wren/guide.md")).toBe(
      '```wren\nimport "std/time" for Time\nSystem.print(Runtime.hasModule("std/time"))\n```\n',
    );
    expect(t.read("js/apps/x/sample.wrench")).toContain('import "std/time" for Time');
    expect(t.read("js/wren/vm.test.ts")).toContain('import \\"std/time\\" for Time');
    // After a JS escape: "\\nimport" has no word boundary before "import".
    expect(t.read("js/wren/vm.test.ts")).toContain('\\nimport "std/time" for T');
    expect(t.read("js/wren/generated/std/time/index.ts")).toContain(
      'from "../../../../../sdk/std/time.ts"',
    );
    expect(t.read("js/wren/generated/index.ts")).toContain('from "./std/time/index.ts"');
    expect(t.read("js/wren/runtime.ts")).toContain('from "./generated/std/time/index.ts"');
  });
});

describe("a Wren module moving under internal/", () => {
  test("is not renamed: it is noted for a re-export by hand", () => {
    const t = fixture({
      "js/file-picker.ts": "/**\n * Picks.\n * @wren-service\n */\nexport function pick() {}\n",
      "js/wren/generated/index.ts": 'import { MODULE as m } from "./file-picker/index.ts";\n',
      "js/wren/generated/file-picker/index.ts": 'import "../../../file-picker.ts";\n',
      "docs/wren/pick.md": 'import "file-picker" for FilePicker\n',
    });
    const r = run(
      t.root,
      { "js/file-picker.ts": "sdk/system/dialog/internal/file-picker.ts" },
      { dryRun: true },
    );
    expect(r.rewrites.wren.size).toBe(0);
    expect(r.plan.moves.has("js/wren/generated/file-picker/index.ts")).toBe(false);
    expect(r.rewrites.notes.some((n) => n.includes('Wren module "file-picker"'))).toBe(true);
    expect(r.rewrites.edits.has("docs/wren/pick.md")).toBe(false);
  });
});

describe("the generated tree moving itself", () => {
  test("a run that moves js/wren/ (generated included) still commits its rewrites", () => {
    const t = fixture({
      "js/time.ts": "/**\n * Clock.\n * @wren-service\n */\nexport function now() { return 0; }\n",
      "js/wren/generated/index.ts": 'import { MODULE as m_time } from "./time/index.ts";\n',
      "js/wren/generated/time/index.ts": 'import "../../../time.ts";\n',
      "js/wren/gen/x.ts": 'import "../../time.ts";\n',
    });
    const r = run(t.root, { "js/wren/": "sdk/wren/" });
    expect(r.ok).toBe(true);
    expect(t.git("log", "--format=%s", "-1").trim()).toBe(
      "chore(tree): rewrite imports for area 1",
    );
    expect(t.read("sdk/wren/gen/x.ts")).toBe('import "../../../js/time.ts";\n');
    expect(t.git("status", "--porcelain")).toBe("");
  });
});

describe("modes and safety", () => {
  const files = {
    "js/a.ts": "export const a = 1;\n",
    "js/b.ts": 'import { a } from "./a.ts";\n',
  };

  test("--dry-run plans and counts without touching the tree", () => {
    const t = fixture(files);
    const before = t.git("rev-parse", "HEAD");
    const r = run(t.root, { "js/a.ts": "sdk/std/a.ts" }, { dryRun: true });
    expect(r.plan.moves.get("js/a.ts")).toBe("sdk/std/a.ts");
    expect(r.rewrites.counts.import).toBe(1);
    expect(t.git("rev-parse", "HEAD")).toBe(before);
    expect(t.git("status", "--porcelain")).toBe("");
  });

  test("the move and the rewrite are two commits; the first is renames only", () => {
    const t = fixture(files);
    run(t.root, { "js/a.ts": "sdk/std/a.ts" }, { trailer: "Co-Authored-By: T <t@example.com>" });
    expect(t.git("log", "--format=%s", "-3").trim().split("\n")).toEqual([
      "chore(tree): rewrite imports for area 1",
      "chore(tree): move area 1 (test)",
      "init",
    ]);
    expect(t.git("show", "--format=", "--name-status", "-M", "HEAD~1").trim()).toBe(
      "R100\tjs/a.ts\tsdk/std/a.ts",
    );
    expect(t.git("log", "-1", "--format=%b", "HEAD~1")).toContain("Co-Authored-By: T");
    expect(t.git("status", "--porcelain")).toBe("");
  });

  test("a staged change elsewhere stops the run before anything moves", () => {
    const t = fixture(files);
    writeFileSync(join(t.root, "js/b.ts"), "// edited\n");
    t.git("add", "js/b.ts");
    const r = run(t.root, { "js/a.ts": "sdk/std/a.ts" });
    expect(r.ok).toBe(false);
    expect(t.has("js/a.ts")).toBe(true);
  });

  test("a target that already exists is an error", () => {
    const t = fixture({ ...files, "sdk/std/a.ts": "x\n" });
    const r = run(t.root, { "js/a.ts": "sdk/std/a.ts" }, { dryRun: true });
    expect(r.ok).toBe(false);
    expect(r.errors[0]).toContain("the target exists");
  });

  test("an area run marks it applied in the map file", () => {
    const t = fixture({
      ...files,
      "tree-map.json": JSON.stringify(map({ "js/a.ts": "sdk/std/a.ts" })),
    });
    const r = migrate({ root: t.root, mapPath: "tree-map.json", areas: ["1"], log: () => {} });
    expect(r.ok).toBe(true);
    expect(loadTreeMap(t.root, "tree-map.json").areas[0].applied).toBe(true);
    expect(t.git("status", "--porcelain")).toBe("");
    // Running it again is refused; stragglers go through --new-files.
    const again = migrate({ root: t.root, mapPath: "tree-map.json", areas: ["1"], dryRun: true });
    expect(again.errors[0]).toContain("already applied");
  });

  test("--check fails on anything a merged-in branch left at old paths; --new-files fixes it", () => {
    const t = fixture(files);
    const m = map({ "js/d/": "sdk/d/", "js/a.ts": "sdk/std/a.ts" });
    run(t.root, {}, { map: m });
    expect(m.areas[0].applied).toBe(true);
    expect(migrate({ root: t.root, map: m, check: true }).ok).toBe(true);
    // What main brings in after the area ran: a file under the moved
    // directory, a file importing the moved module by its old path, and one
    // importing an old path whose file never existed at either end.
    mkdirSync(join(t.root, "js/d"), { recursive: true });
    writeFileSync(join(t.root, "js/d/new.ts"), 'import { a } from "../a.ts";\n');
    writeFileSync(join(t.root, "js/late.ts"), 'import { a } from "./a.ts";\n');
    t.git("add", ".");
    t.git("commit", "-q", "-m", "main's work");
    const check = migrate({ root: t.root, map: m, check: true });
    expect(check.ok).toBe(false);
    const errors = check.errors.join("\n");
    expect(errors).toContain("js/d/new.ts: still at an old path (→ sdk/d/new.ts)");
    expect(errors).toContain("js/late.ts");
    const r = migrate({ root: t.root, map: m, newFiles: true, log: () => {} });
    expect(r.ok).toBe(true);
    expect(t.read("sdk/d/new.ts")).toBe('import { a } from "../std/a.ts";\n');
    expect(t.read("js/late.ts")).toBe('import { a } from "../sdk/std/a.ts";\n');
    expect(migrate({ root: t.root, map: m, check: true }).ok).toBe(true);
    // A specifier into a moved directory whose file exists at neither end.
    writeFileSync(join(t.root, "js/ghost.ts"), 'import { g } from "./d/gone.ts";\n');
    t.git("add", ".");
    t.git("commit", "-q", "-m", "ghost");
    const ghost = migrate({ root: t.root, map: m, check: true });
    expect(ghost.errors.join("\n")).toContain(
      "js/ghost.ts:1: ./d/gone.ts names a path an applied area moved",
    );
  });

  test("an area run requires origin/main to be merged", () => {
    const t = fixture(files);
    t.git("checkout", "-q", "-b", "side");
    t.git("checkout", "-q", "-");
    writeFileSync(join(t.root, "js/main-only.ts"), "export {};\n");
    t.git("add", ".");
    t.git("commit", "-q", "-m", "on main");
    t.git("update-ref", "refs/remotes/origin/main", "HEAD");
    t.git("checkout", "-q", "side");
    const r = run(t.root, { "js/a.ts": "sdk/std/a.ts" });
    expect(r.ok).toBe(false);
    expect(r.errors[0]).toContain("1 commit(s) behind origin/main");
    expect(t.has("js/a.ts")).toBe(true);
    t.git("merge", "-q", "--no-edit", "origin/main");
    expect(run(t.root, { "js/a.ts": "sdk/std/a.ts" }).ok).toBe(true);
  });

  test("areas run in order", () => {
    const t = fixture({ ...files, "js/c.ts": "export {};\n" });
    const two = {
      areas: [
        { id: "1", title: "one", moves: { "js/a.ts": "sdk/std/a.ts" } },
        { id: "2", title: "two", moves: { "js/c.ts": "sdk/std/c.ts" } },
      ],
    };
    const r = migrate({ root: t.root, map: two, areas: ["2"], dryRun: true });
    expect(r.ok).toBe(false);
    expect(r.errors[0]).toContain("area 1 is not applied yet");
  });
});

describe("the map", () => {
  test("a test follows the longest module name it starts with", () => {
    const sib = ["card-table.ts", "card-table-geom.ts", "card-table-geom.test.ts", "awareness.ts"];
    expect(testOwner("card-table-geom.test.ts", sib)).toBe("card-table-geom.ts");
    expect(testOwner("card-table.test.ts", sib)).toBe("card-table.ts");
    expect(testOwner("awareness-structural.test.ts", sib)).toBe("awareness.ts");
    expect(testOwner("card-table.ts", sib)).toBe(null);
  });

  test("the mapper chains areas and prefers the longest key", () => {
    const m = createPathMapper({
      areas: [
        { id: "1", title: "", moves: { "js/buzz/proxy/": "sdk/system/chat-proxy/internal/" } },
        {
          id: "2",
          title: "",
          moves: { "js/buzz/net.ts": "sdk/net/chat.ts", "js/buzz/": "sdk/net/chat/internal/" },
        },
        { id: "3", title: "", moves: { "js/gecko/": "js/apps/surf/gecko/" } },
        { id: "4", title: "", moves: { "js/apps/": "apps/" } },
      ],
    });
    expect(m.final("js/buzz/proxy/irc/session.ts")).toBe(
      "sdk/system/chat-proxy/internal/irc/session.ts",
    );
    expect(m.final("js/buzz/net.ts")).toBe("sdk/net/chat.ts");
    expect(m.final("js/buzz/net.test.ts")).toBe("sdk/net/chat.test.ts");
    expect(m.final("js/buzz/sounds.ts")).toBe("sdk/net/chat/internal/sounds.ts");
    expect(m.final("js/gecko/url.ts")).toBe("apps/surf/gecko/url.ts");
    expect(m.final("sdk/gui/toolkit.ts")).toBe("sdk/gui/toolkit.ts");
  });
});

describe("path.join segments", () => {
  test("a run of literal segments naming a moved file or a whole directory", () => {
    const t = fixture({
      "js/shell-app-table.ts": "export const APP_TABLE = {};\n",
      "js/apps/calc/manifest.ts": "export {};\n",
      "vite.config.mts":
        'const t = path.join(root, "js", "shell-app-table.ts");\nconst m = path.join(root, "js", "apps", dir, "manifest.ts");\n',
    });
    const two = {
      areas: [
        { id: "1", title: "t", moves: { "js/shell-app-table.ts": "shell/app-table.ts" } },
        { id: "2", title: "apps", review: ["check vite"], moves: { "js/apps/": "apps/" } },
      ],
    };
    migrate({ root: t.root, map: two, areas: ["1"], log: () => {} });
    expect(t.read("vite.config.mts")).toContain('path.join(root, "shell", "app-table.ts")');
    // js/apps did not move: its segments stay.
    expect(t.read("vite.config.mts")).toContain(
      'path.join(root, "js", "apps", dir, "manifest.ts")',
    );
    const r = migrate({ root: t.root, map: two, areas: ["2"], log: () => {} });
    expect(r.plan.review).toEqual(["check vite"]);
    expect(t.read("vite.config.mts")).toContain('path.join(root, "apps", dir, "manifest.ts")');
  });
});
