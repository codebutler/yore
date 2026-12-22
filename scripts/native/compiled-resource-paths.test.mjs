import { expect, test } from "bun:test";
import { mkdtemp, mkdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { compiledResourcePaths, rewriteResourcePaths } from "./compiled-resource-paths.mjs";

test("resource rewriting changes syntax, not comments or strings", () => {
  const source = '// import.meta.url\nconst text = "import.meta.dir"; const url = import.meta.url;';
  const output = rewriteResourcePaths(source, "sdk/example.ts", "sdk/example.ts");
  expect(output).toContain('// import.meta.url\nconst text = "import.meta.dir";');
  // TypeScript gets a typed index, so a type-checking build (--aot) accepts it.
  expect(output).toContain(
    'new URL("sdk/example.ts", (globalThis as unknown as Record<symbol, string>)[Symbol.for("yore.packaged.resources")]).href',
  );
  expect(
    rewriteResourcePaths("const url = import.meta.url;", "sdk/example.mjs", "sdk/example.mjs"),
  ).toBe(
    'const url = new URL("sdk/example.mjs", globalThis[Symbol.for("yore.packaged.resources")]).href;',
  );
  expect(rewriteResourcePaths("if (import.meta.main) run();", "main.ts", "main.ts")).toBe(
    "if (import.meta.main) run();",
  );
});

test("a URL naming a compiled module worker names its entry under the module root", () => {
  const workers = new Map([["apps/atlas/route-worker.ts", "worker~apps~atlas~route-worker.mjs"]]);
  const source = [
    'const a = new URL("./route-worker.ts", import.meta.url);',
    'const b = new URL("../atlas/route-worker.ts?v=2", import.meta.url);',
    'const c = new URL("./us.json", import.meta.url);',
  ].join("\n");
  expect(rewriteResourcePaths(source, "apps/atlas/view.mjs", "apps/atlas/view.mjs", workers)).toBe(
    [
      'const a = new URL("./worker~apps~atlas~route-worker.mjs", globalThis[Symbol.for("yore.packaged.modules")]);',
      'const b = new URL("./worker~apps~atlas~route-worker.mjs", globalThis[Symbol.for("yore.packaged.modules")]);',
      'const c = new URL("./us.json", new URL("apps/atlas/view.mjs", globalThis[Symbol.for("yore.packaged.resources")]).href);',
    ].join("\n"),
  );
});

test("a bare name is relative: Emscripten's glue starts its pthreads with its own", () => {
  const workers = new Map([["vendor/engine/engine.mjs", "worker~vendor~engine~engine.mjs"]]);
  const source = [
    'const w = new Worker(new URL("engine.mjs", import.meta.url), { type: "module" });',
    'const b = new URL("https://example.com/engine.mjs", import.meta.url);',
  ].join("\n");
  expect(
    rewriteResourcePaths(source, "vendor/engine/engine.mjs", "vendor/engine/engine.mjs", workers),
  ).toBe(
    [
      'const w = new Worker(new URL("./worker~vendor~engine~engine.mjs", globalThis[Symbol.for("yore.packaged.modules")]), { type: "module" });',
      'const b = new URL("https://example.com/engine.mjs", new URL("vendor/engine/engine.mjs", globalThis[Symbol.for("yore.packaged.resources")]).href);',
    ].join("\n"),
  );
});

test("compiled resource paths survive relocation, spaces, workers and executable self-spawn", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "yore-compile-test-")));
  try {
    const source = join(root, "source");
    const bundle = join(root, "bundle");
    await mkdir(source);
    await mkdir(join(bundle, "resources"), { recursive: true });
    await writeFile(
      join(source, "main.ts"),
      `
      import { launchNativeSession } from ${JSON.stringify(fileURLToPath(new URL("./session-supervisor.ts", import.meta.url)))};
      import { pathToFileURL } from "node:url";
      import { dirname, join } from "node:path";
      globalThis[Symbol.for("yore.packaged.resources")] = pathToFileURL(join(dirname(process.execPath), "resources/")).href;
      if (process.argv[2] === "--child") {
        const { inspect } = await import("./inspect.ts");
        console.log(await inspect());
        process.send({ kind: "session-ended", action: "restart" });
        process.disconnect();
      } else {
        const action = await launchNativeSession({profile: "unused", repository: "unused", library: "unused", loggedOut: false}, [process.execPath, "--child"]);
        if (action !== "restart") throw new Error("Lost session receipt");
      }
    `,
    );
    await writeFile(
      join(source, "inspect.ts"),
      `
      export async function inspect() {
        const data = await Bun.file(new URL("./data.txt", import.meta.url)).text();
        const worker = new Worker(new URL("./worker.ts", import.meta.url));
        const result = await new Promise((resolve, reject) => {
          worker.onmessage = e => resolve(e.data);
          worker.onerror = reject;
        });
        await worker.terminate();
        return JSON.stringify({data, result, dir: import.meta.dir, path: import.meta.path});
      }
    `,
    );
    await writeFile(join(bundle, "resources/data.txt"), "packaged asset");
    await writeFile(
      join(bundle, "resources/worker.ts"),
      'const result: string = "packaged worker"; postMessage(result);',
    );
    const result = await Bun.build({
      entrypoints: [join(source, "main.ts")],
      target: "bun",
      compile: { outfile: join(bundle, "app") },
      plugins: [compiledResourcePaths(source)],
    });
    expect(result.success).toBe(true);
    await rm(source, { recursive: true });
    const moved = join(root, "Moved ü app");
    await rename(bundle, moved);
    const child = Bun.spawn([join(moved, "app")], {
      cwd: "/",
      env: { PATH: "/usr/bin:/bin" },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, exit] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect({ exit, stderr }).toEqual({ exit: 0, stderr: "" });
    expect(JSON.parse(stdout)).toEqual({
      data: "packaged asset",
      result: "packaged worker",
      dir: join(moved, "resources"),
      path: join(moved, "resources/inspect.ts"),
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);
