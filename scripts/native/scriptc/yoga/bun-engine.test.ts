// The Bun FFI engine against the wasm reference: the native probe's three
// scenarios (geometry, scene composition, ownership policy) through
// libyore-yoga.dylib must print exactly the wasm engine's expected output.
//   YORE_YOGA_LIBRARY  libyore-yoga.dylib (build-dylib.mjs)
import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LayoutYogaEngine } from "../../../../sdk/platform/renderer/yoga-engine.ts";
import { nativeYogaOr } from "./bun-engine.ts";

const library = process.env.YORE_YOGA_LIBRARY;
const native = library ? test : test.skip;
const probe = (name: string) => new URL(`../probes/yoga-layout/${name}`, import.meta.url);
const engine = new URL("./bun-engine.ts", import.meta.url).href;

function run(source: string): string {
  const result = spawnSync(process.execPath, ["-e", source], {
    encoding: "utf8",
    timeout: 30_000,
  });
  expect(result.error).toBeUndefined();
  expect(result.stderr).toBe("");
  expect(result.status).toBe(0);
  return result.stdout;
}

native("the probe scenario matches the wasm reference", () => {
  const out = run(
    `import { bunYogaEngine } from ${JSON.stringify(engine)};
     import { runScenario } from ${JSON.stringify(probe("scenario.ts").href)};
     runScenario(bunYogaEngine(${JSON.stringify(library)}));`,
  );
  expect(out).toBe(readFileSync(probe("expected.txt"), "utf8"));
});

native("the scene scenario matches the wasm reference", () => {
  const out = run(
    `import { bunYogaEngine } from ${JSON.stringify(engine)};
     import { runSceneScenario } from ${JSON.stringify(probe("scene-scenario.ts").href)};
     runSceneScenario(bunYogaEngine(${JSON.stringify(library)}));`,
  );
  expect(out).toBe(readFileSync(probe("scene-expected.txt"), "utf8"));
});

native("the ownership and re-entry policy holds", () => {
  // policy.ts binds the scriptc engine statically; run its body over this one.
  const policy = readFileSync(probe("policy.ts"), "utf8").replace(
    'import { nativeYogaEngine } from "../../yoga/engine.ts";',
    `import { bunYogaEngine } from ${JSON.stringify(engine)};
     const nativeYogaEngine = bunYogaEngine(${JSON.stringify(library)});`,
  );
  expect(policy).toContain("bunYogaEngine(");
  expect(run(policy)).toBe(readFileSync(probe("policy-expected.txt"), "utf8"));
});

test("no library, or one that does not load, lays out with the fallback and says so once", () => {
  const dir = mkdtempSync(join(tmpdir(), "yoga-choice-"));
  const warnings: unknown[] = [];
  const warn = console.warn;
  console.warn = (...args: unknown[]) => void warnings.push(args);
  try {
    const fallback = { kind: "wasm" } as unknown as LayoutYogaEngine;
    const native = { kind: "native" } as unknown as LayoutYogaEngine;
    const loads: string[] = [];
    const loader = (ok: boolean) => (path: string) => {
      loads.push(path);
      if (!ok) throw new Error(`${path} has no Yoga bridge ABI stamp`);
      return native;
    };
    // Absent: a bundle missing what build-app puts in. Nothing is loaded.
    expect(nativeYogaOr(join(dir, "absent.dylib"), fallback, loader(true))).toBe(fallback);
    expect(loads).toEqual([]);
    expect(warnings).toHaveLength(1);
    expect(String((warnings[0] as unknown[])[0])).toContain("no native Yoga library");
    warnings.length = 0;
    // Present and current: native.
    const library = join(dir, "libyore-yoga.dylib");
    writeFileSync(library, "");
    expect(nativeYogaOr(library, fallback, loader(true))).toBe(native);
    expect(warnings).toEqual([]);
    // Present and stale: the app still lays out, and says why it is slower.
    expect(nativeYogaOr(library, fallback, loader(false))).toBe(fallback);
    expect(warnings).toHaveLength(1);
    expect(String((warnings[0] as unknown[])[0])).toContain("no Yoga bridge ABI stamp");
  } finally {
    console.warn = warn;
    rmSync(dir, { recursive: true, force: true });
  }
});
