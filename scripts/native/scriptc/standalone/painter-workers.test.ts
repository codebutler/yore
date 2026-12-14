// A packaged app's painter workers: which programs build-app.ts compiles into
// the app's painter worker (painter-workers.ts), and that the compiled worker
// starts the program a canvas names, from inside an executable that runs no
// code from disk. Disk Usage's chart is the case that exposed it: its canvas
// named a worker the package never carried, and the app quit on launch.
import { afterAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compiledResourcePaths } from "../../compiled-resource-paths.mjs";
import { repository } from "./build.ts";
import { bundleBunPainterWorker, packagedResourceRootLines } from "./build-app.ts";
import { moduleUrlsIn, painterWorkerModules } from "./painter-workers.ts";

const folder = await mkdtemp(join(tmpdir(), "yore-painter-workers-"));
afterAll(() => rm(folder, { recursive: true, force: true }));

test("a module URL is read only from new URL(<relative module>, import.meta.url)", () => {
  const source = [
    'new URL("./chart-worker.ts", import.meta.url);',
    'new URL("../shared/x.js", import.meta.url);',
    'new URL("./picture.png", import.meta.url);',
    'new URL("./y.ts", "file:///elsewhere/");',
    "new URL(name, import.meta.url);",
  ].join("\n");
  expect(moduleUrlsIn("apps/usage/view.ts", source, repository)).toEqual([
    "apps/usage/chart-worker.ts",
    "apps/shared/x.js",
  ]);
});

test("an app's painter programs are the URL-named modules that run in a painter worker", () => {
  // Disk Usage draws its chart in a worker of its own; every app can show
  // a retained picture, drawn by the desktop's picture worker.
  expect(painterWorkerModules(["apps/usage/manifest.ts"])).toEqual([
    "apps/usage/chart-worker.ts",
    "sdk/platform/drawing/picture-worker.ts",
  ]);
  expect(painterWorkerModules(["apps/glyphs/manifest.ts"])).toEqual([
    "sdk/platform/drawing/picture-worker.ts",
  ]);
});

test("the packaged painter worker starts a compiled-in program and refuses any other", async () => {
  const source = join(folder, "source");
  const macos = join(folder, "Probe.app/Contents/MacOS");
  await mkdir(source, { recursive: true });
  await mkdir(macos, { recursive: true });
  const worker = await bundleBunPainterWorker(source, ["apps/usage/chart-worker.ts"]);
  const probe = join(source, "probe.ts");
  await writeFile(
    probe,
    [
      ...packagedResourceRootLines(),
      'import { Worker } from "node:worker_threads";',
      'const root = Reflect.get(globalThis, Symbol.for("yore.packaged.resources"));',
      "const start = (path: string) =>",
      "  new Promise<string>((resolve) => {",
      '    const worker = new Worker("./painter-worker.mjs");',
      "    const done = (outcome: string) => {",
      "      void worker.terminate().then(() => resolve(outcome));",
      "    };",
      '    worker.on("error", (error: Error) => done(error.message));',
      // A frame waits for the program to serve, then is answered: the
      // program loaded and installed its handlers.
      '    worker.on("message", (message: { type: string }) => {',
      '      if (message.type === "idle") done("served");',
      "    });",
      '    worker.postMessage({ type: "painter-worker-init", url: root + path });',
      '    worker.postMessage({ type: "frame", surface: 1, frame: { kind: "update", elapsed: 0, now: 0 } });',
      "  });",
      "console.log(JSON.stringify({",
      '  compiled: await start("apps/usage/chart-worker.ts"),',
      '  missing: await start("apps/usage/not-compiled.ts"),',
      "}));",
      "",
    ].join("\n"),
  );
  const build = await Bun.build({
    entrypoints: [probe, worker],
    target: "bun",
    compile: { outfile: join(macos, "Probe"), autoloadDotenv: false, autoloadBunfig: false },
    plugins: [compiledResourcePaths(repository)],
  });
  if (!build.success) throw new Error(build.logs.map(String).join("\n"));
  // The executable runs from outside the checkout with its source gone.
  await rm(source, { recursive: true, force: true });
  const proc = Bun.spawn([join(macos, "Probe")], {
    cwd: "/",
    env: { PATH: "/usr/bin:/bin" },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exit] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  expect({ exit, stderr }).toEqual({ exit: 0, stderr: "" });
  const result = JSON.parse(stdout) as { compiled: string; missing: string };
  expect(result.compiled).toBe("served");
  expect(result.missing).toContain("is not compiled into this app");
}, 120_000);
