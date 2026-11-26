import { expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { checkSeams, findBindExports, findSeamCalls } from "./check-platform-seams.mjs";

test("findBindExports finds exported bind* functions and nothing else", () => {
  const source = [
    "export function bindFoo(host: Foo): () => void { return () => {}; }",
    "export const bindBar = (host: Bar) => () => {};",
    "export function bindingFor(name: string) { return name; }",
    "function bindHidden() {}",
    "const bindLocal = () => {};",
    "export { bindLocal };",
    'export { bindElsewhere } from "./other.ts";',
    "export function unbindFoo() {}",
  ].join("\n");
  expect(findBindExports(source).sort()).toEqual(["bindBar", "bindFoo", "bindLocal"]);
});

test("findSeamCalls says whether a call is recorded through bindSeam", () => {
  const source = [
    'const a = bindSeam("bindFoo", () => bindFoo(host));',
    "const b = bindFoo(host);",
    'const c = bindSeam("bindBar", () => bindFoo(host));',
  ].join("\n");
  expect(findSeamCalls(source, new Set(["bindFoo"]))).toEqual([
    { seam: "bindFoo", line: 1, recorded: true },
    { seam: "bindFoo", line: 2, recorded: false },
    { seam: "bindFoo", line: 3, recorded: false },
  ]);
});

async function fixture(files: Record<string, string>) {
  const root = await mkdtemp(join(tmpdir(), "seam-gate-"));
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  }
  return root;
}

const FOO = "export function bindFoo(host: object) { return () => {}; }\n";
const fooEntry = {
  seam: "bindFoo",
  module: "sdk/platform/foo.ts",
  owner: { yoreos: "platform", "macos-app": "unavailable" },
  adapters: ["shell/bootstrap-foo.ts"],
};

test("a seam added without a registry entry fails, naming the file and function", async () => {
  const root = await fixture({
    "sdk/platform/foo.ts": FOO,
    "sdk/system/bar.ts": "export function bindBar() { return () => {}; }\n",
    "shell/bootstrap-foo.ts": 'import { bindFoo } from "../sdk/platform/foo.ts";\nbindFoo({});\n',
  });
  try {
    const failures = checkSeams({ root, seams: [fooEntry], excluded: {}, tools: [] });
    expect(failures).toEqual([
      "sdk/system/bar.ts: bindBar is a host seam with no entry in shell/platforms/seams.ts",
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a stale entry, an unlisted adapter and a root that binds twice all fail", async () => {
  const root = await fixture({
    "sdk/platform/foo.ts": FOO,
    "shell/other.ts": 'import { bindFoo } from "../sdk/platform/foo.ts";\nbindFoo({});\n',
    "shell/platforms/yoreos.ts":
      'import { bindFoo } from "../../sdk/platform/foo.ts";\nbindSeam("bindFoo", () => bindFoo({}));\n',
    "scripts/tool.ts": 'import { bindFoo } from "../sdk/platform/foo.ts";\nbindFoo({});\n',
  });
  try {
    const failures = checkSeams({
      root,
      seams: [
        fooEntry,
        {
          seam: "bindGone",
          module: "sdk/platform/foo.ts",
          owner: { yoreos: "shared", "macos-app": "shared" },
        },
      ],
      excluded: {},
      tools: [],
    });
    expect(failures).toEqual([
      "sdk/platform/foo.ts: bindGone no longer exists (shell/platforms/seams.ts)",
      "shell/other.ts:2: binds bindFoo, but seams.ts does not list it as an adapter",
      "shell/platforms/yoreos.ts:2: bindFoo is bound by the YoreOS root and by its adapters (bound twice)",
      "shell/bootstrap-foo.ts: no longer binds bindFoo (shell/platforms/seams.ts)",
      "scripts/tool.ts:2: binds bindFoo; name it in TOOLS (scripts/check-platform-seams.mjs) or make it a platform root",
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the real tree passes", () => {
  const run = Bun.spawnSync(["bun", "scripts/check-platform-seams.mjs"], {
    cwd: join(import.meta.dir, ".."),
  });
  expect(run.stderr.toString()).toBe("");
  expect(run.exitCode).toBe(0);
});
