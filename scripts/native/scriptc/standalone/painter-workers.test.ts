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
import { moduleUrlsIn, painterWorkerModules, unreadablePainterStarts } from "./painter-workers.ts";

const folder = await mkdtemp(join(tmpdir(), "yore-painter-workers-"));
afterAll(() => rm(folder, { recursive: true, force: true }));

test("a module URL is read only from new URL(<relative module>, import.meta.url)", () => {
  const source = [
    'new URL("./chart-worker.ts", import.meta.url);',
    'new URL("../shared/x.js", import.meta.url);',
    'new URL("./versioned.ts?v=2#top", import.meta.url);',
    'new URL("./picture.png", import.meta.url);',
    'new URL("./y.ts", "file:///elsewhere/");',
    "new URL(name, import.meta.url);",
  ].join("\n");
  expect(moduleUrlsIn("apps/usage/view.ts", source, repository)).toEqual([
    "apps/usage/chart-worker.ts",
    "apps/shared/x.js",
    "apps/usage/versioned.ts",
  ]);
});

test("a painter worker started with a program the build cannot read is named", () => {
  const source = [
    "export function view(canvas, options, name) {",
    '  canvasPainterWorker(canvas, new URL("./chart.ts", import.meta.url));',
    '  canvasPainterWorker(canvas, new URL("./chart.ts?v=2", import.meta.url));',
    "  canvasPainterWorker(canvas, program);",
    "  canvasPainterWorker(canvas, options.worker);",
    "  canvasPainterWorker(canvas, name as string);",
    "  canvasPainterWorker(canvas, new URL(name, import.meta.url));",
    "  canvasPainterWorker(canvas, new URL(`./${name}.ts`, import.meta.url));",
    '  canvasPainterWorker(canvas, "/apps/usage/chart.ts");',
    '  canvas.painterWorker(new URL("./face.png", import.meta.url));',
    "  spawnPainterWorker(elsewhere);",
    "}",
    'const program = new URL("./chart.ts", import.meta.url);',
  ].join("\n");
  expect(unreadablePainterStarts("apps/x/view.ts", source)).toEqual([
    "apps/x/view.ts:7: canvasPainterWorker(canvas, new URL(name, import.meta.url))",
    "apps/x/view.ts:8: canvasPainterWorker(canvas, new URL(`./${name}.ts`, import.meta.url))",
    'apps/x/view.ts:9: canvasPainterWorker(canvas, "/apps/usage/chart.ts")',
    'apps/x/view.ts:10: canvas.painterWorker(new URL("./face.png", import.meta.url))',
    "apps/x/view.ts:11: spawnPainterWorker(elsewhere)",
  ]);
});

test("an app that starts a painter program the build cannot read fails to build", async () => {
  const root = join(folder, "unreadable");
  await mkdir(join(root, "apps/probe"), { recursive: true });
  await writeFile(
    join(root, "apps/probe/view.ts"),
    "export const start = (canvas: unknown, name: string) =>\n" +
      "  canvasPainterWorker(canvas, new URL(name, import.meta.url));\n",
  );
  expect(() => painterWorkerModules(["apps/probe/view.ts"], root)).toThrow(
    /these start one it cannot[^]*apps\/probe\/view\.ts:2: /,
  );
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

test("the packaged painter worker starts each compiled-in program and refuses any other", async () => {
  const source = join(folder, "source");
  const macos = join(folder, "Probe.app/Contents/MacOS");
  await mkdir(source, { recursive: true });
  await mkdir(macos, { recursive: true });
  // Disk Usage's two: each is loaded only when a worker starts it (one
  // worker serves one program).
  const worker = await bundleBunPainterWorker(source, [
    "apps/usage/chart-worker.ts",
    "sdk/platform/drawing/picture-worker.ts",
  ]);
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
      '  chart: await start("apps/usage/chart-worker.ts"),',
      '  picture: await start("sdk/platform/drawing/picture-worker.ts"),',
      '  versioned: await start("apps/usage/chart-worker.ts?v=2"),',
      '  missing: await start("apps/usage/not-compiled.ts"),',
      // A name every object answers is no program either.
      '  inherited: await start("constructor"),',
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
  const result = JSON.parse(stdout) as Record<string, string>;
  expect(result).toMatchObject({ chart: "served", picture: "served", versioned: "served" });
  expect(result["missing"]).toContain("is not compiled into this app");
  expect(result["inherited"]).toContain("is not compiled into this app");
}, 120_000);
