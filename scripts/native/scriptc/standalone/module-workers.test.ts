// A packaged app's module workers: which programs build-app.ts compiles into
// the executable (module-workers.ts), and that a worker started with the URL
// that names its program runs the compiled program, from an executable whose
// source is gone. Atlas is the case that exposed it: its route worker was
// started by URL from a package that never carried it, so every route failed,
// and the map data it and the app read by URL was not in the bundle either.
import { afterAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { compiledResourcePaths } from "../../compiled-resource-paths.mjs";
import {
  bundleBunModuleWorkers,
  packagedResourceRootLines,
  stageBundleAssets,
  packageContents,
  writeAppPackage,
} from "./build-app.ts";
import { moduleWorkerEntryName, packagedWorkers, readWorkerStarts } from "./module-workers.ts";
import { repository } from "./build.ts";
import { reachedBindings, SERVICE_BINDINGS } from "./service-bindings.ts";

const folder = await realpath(await mkdtemp(join(tmpdir(), "yore-module-workers-")));
afterAll(() => rm(folder, { recursive: true, force: true }));

/** Writes `files` (repo-relative path → text) under a fresh root. */
async function fixture(name: string, files: Record<string, string>): Promise<string> {
  const root = join(folder, name);
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  }
  return root;
}

test("a worker's program is read where it starts, through a const, a default or a parameter", () => {
  const source = [
    'const ROUTE = new URL("./route-worker.ts", import.meta.url);',
    'new Worker(new URL("./a-worker.ts", import.meta.url), { type: "module" });',
    "new Worker(ROUTE);",
    'createModuleWorker(new URL("../b/b-worker.js", import.meta.url));',
    'host.createModuleWorker(new URL("./c-worker.ts?v=2", import.meta.url));',
    'export function start(url: URL = new URL("./d-worker.ts", import.meta.url)) {',
    '  return new Worker(url, { type: "module" });',
    "}",
    'export const spawn = ({ worker = new URL("./e-worker.ts", import.meta.url) } = {}) =>',
    "  new Worker(worker);",
    "export function relay(name: string) {",
    "  return new Worker(new URL(name, import.meta.url));",
    "}",
    "new Worker(somewhere);",
    // A factory handed in: the module it is handed by URL is a program.
    "export function bindFactory(create: (url: URL) => Worker) {",
    '  return create(new URL("./f-worker.ts", import.meta.url));',
    "}",
    "export const viaOptions = (o: { make(url: URL): Worker }) =>",
    '  o.make(new URL("./g-worker.ts", import.meta.url));',
    // Not a parameter: an ordinary call is no start.
    'load(new URL("./h.ts", import.meta.url));',
    // A module a worker imports.
    'const own = workerModule(new URL("./own.ts", import.meta.url));',
  ].join("\n");
  const reading = readWorkerStarts("apps/x/view.ts", source, "/repo");
  expect([...reading.programs].sort()).toEqual([
    "apps/b/b-worker.js",
    "apps/x/a-worker.ts",
    "apps/x/c-worker.ts",
    "apps/x/d-worker.ts",
    "apps/x/e-worker.ts",
    "apps/x/f-worker.ts",
    "apps/x/g-worker.ts",
    "apps/x/own.ts",
    "apps/x/route-worker.ts",
  ]);
  // `start` hands its first parameter on to a worker: its callers name programs.
  expect([...reading.forwarders]).toEqual([["start", 0]]);
  expect(reading.unreadable).toEqual([
    "apps/x/view.ts:12: new Worker(new URL(name, import.meta.url))",
    "apps/x/view.ts:14: new Worker(somewhere)",
  ]);
});

test("a start from an object URL runs code made at run time: listed, not refused", () => {
  const source = [
    'new Worker(URL.createObjectURL(new Blob(["x"])));',
    'const blobUrl = URL.createObjectURL(new Blob([boot], { type: "text/javascript" }));',
    'new Worker(blobUrl, { type: "module" });',
    "let other = make();",
    "new Worker(other);",
  ].join("\n");
  const reading = readWorkerStarts("apps/x/view.ts", source, "/repo");
  expect(reading.programs).toEqual([]);
  expect(reading.runtime).toEqual([
    'apps/x/view.ts:1: new Worker(URL.createObjectURL(new Blob(["x"])))',
    'apps/x/view.ts:3: new Worker(blobUrl, { type: "module" })',
  ]);
  expect(reading.unreadable).toEqual(["apps/x/view.ts:5: new Worker(other)"]);
});

test("an app's workers include those its forwarders' callers name, and those workers start", async () => {
  const root = await fixture("graph", {
    "apps/probe/main.ts": [
      'import { start } from "./start.ts";',
      'start(new URL("./outer-worker.ts", import.meta.url));',
      'export const data = new URL("./data.json", import.meta.url);',
      // A folder its reader opens names under goes whole; the site's root
      // and the module's own folder are bases, never staged.
      'export const voices = new URL("../../vendor/voices/", import.meta.url);',
      'export const site = new URL("../../", import.meta.url);',
      'export const here = new URL("./", import.meta.url);',
      "",
    ].join("\n"),
    "apps/probe/start.ts":
      'export const start = (url: URL) => new Worker(url, { type: "module" });\n',
    "apps/probe/outer-worker.ts":
      'new Worker(new URL("./inner-worker.ts", import.meta.url));\nexport const table = new URL("./table.bin", import.meta.url);\n',
    "apps/probe/inner-worker.ts": "postMessage(1);\n",
    "apps/probe/data.json": "{}",
    "apps/probe/table.bin": "x",
    "vendor/voices/voices.json": "[]",
    "vendor/voices/res/fred.bin": "fred",
    "vendor/voices/.DS_Store": "junk",
  });
  expect(packagedWorkers(["apps/probe/main.ts"], [], root)).toEqual({
    programs: ["apps/probe/inner-worker.ts", "apps/probe/outer-worker.ts"],
    files: ["apps/probe/data.json", "apps/probe/table.bin"],
    folders: [
      {
        path: "vendor/voices",
        files: ["vendor/voices/res/fred.bin", "vendor/voices/voices.json"],
        bytes: 6,
      },
    ],
  });
});

test("an app that starts a worker the build cannot read fails to build", async () => {
  const root = await fixture("unreadable", {
    "apps/probe/main.ts":
      "export const open = (name: string) =>\n  new Worker(new URL(name, import.meta.url));\n",
  });
  expect(() => packagedWorkers(["apps/probe/main.ts"], [], root)).toThrow(
    /start one it cannot[^]*apps\/probe\/main\.ts:2: new Worker/,
  );
});

test("an app that names a program or a file that is not there fails to build", async () => {
  const root = await fixture("missing", {
    "apps/probe/main.ts":
      'new Worker(new URL("./gone-worker.ts", import.meta.url));\nnew URL("./gone.json", import.meta.url);\n',
  });
  expect(() => packagedWorkers(["apps/probe/main.ts"], [], root)).toThrow(
    /apps\/probe\/gone-worker\.ts/,
  );
  await writeFile(join(root, "apps/probe/gone-worker.ts"), "");
  expect(() => packagedWorkers(["apps/probe/main.ts"], [], root)).toThrow(
    /apps\/probe\/gone\.json \(named in apps\/probe\/main\.ts\)/,
  );
});

test("a vendored module the app names by URL is staged as data, unless a worker runs it", async () => {
  const root = await fixture("vendored", {
    "apps/probe/main.ts": [
      'export const bundle = new URL("../../vendor/synth/synth.js", import.meta.url).href;',
      'new Worker(new URL("../../vendor/engine/engine-worker.js", import.meta.url));',
      "",
    ].join("\n"),
    "vendor/synth/synth.js": "globalThis.Synth = 1;\n",
    "vendor/engine/engine-worker.js": "postMessage(1);\n",
  });
  expect(packagedWorkers(["apps/probe/main.ts"], [], root)).toEqual({
    programs: ["vendor/engine/engine-worker.js"],
    files: ["vendor/synth/synth.js"],
    folders: [],
  });
  await writeFile(
    join(root, "apps/probe/main.ts"),
    'export const gone = new URL("../../vendor/synth/gone.js", import.meta.url);\n',
  );
  expect(() => packagedWorkers(["apps/probe/main.ts"], [], root)).toThrow(
    /vendor\/synth\/gone\.js \(named in apps\/probe\/main\.ts\)/,
  );
});

test("a vendored engine the app imports as code is read: the workers it starts and the files it names", async () => {
  // Emscripten's glue names itself and its wasm without "./"; a pthread is
  // the glue started again as a module worker.
  const root = await fixture("vendored-code", {
    "apps/probe/main.ts": 'export const load = () => import("../../vendor/engine/engine.mjs");\n',
    "vendor/engine/engine.mjs": [
      "export default async function create() {",
      '  const wasm = new URL("engine.wasm", import.meta.url).href;',
      '  const pthread = new Worker(new URL("engine.mjs", import.meta.url), { type: "module" });',
      "  // A name tried in case another is missing (ghostty's fallback), and a",
      "  // start the build cannot read, are the engine's own business.",
      '  const fallback = new URL("../gone.wasm", import.meta.url).href;',
      "  const other = (url) => new Worker(url);",
      "  return { wasm, fallback, pthread, other };",
      "}",
      "",
    ].join("\n"),
    "vendor/engine/engine.wasm": "\0asm",
  });
  expect(packagedWorkers(["apps/probe/main.ts"], [], root)).toEqual({
    programs: ["vendor/engine/engine.mjs"],
    files: ["vendor/engine/engine.wasm"],
    folders: [],
  });
});

test("the renderer's workers, started by a factory its binder is handed, are carried", () => {
  // bindRendererWebWorkers(create) starts them as create(new URL(…)): before
  // a parameter's call was read, an app reaching it carried none of them.
  const { programs } = packagedWorkers(["sdk/platform/make-worker.ts"]);
  for (const worker of [
    "rich-clipboard-payload-worker.ts",
    "skia-layout-worker.ts",
    "skia-text-raster-worker.ts",
  ])
    expect(programs).toContain(`sdk/platform/renderer/${worker}`);
});

test("Atlas carries its route worker and the map data it reads", () => {
  const { programs, files, folders } = packagedWorkers(["apps/atlas/manifest.ts"]);
  // Its speech reads MacinTalk's voices from the folder it names.
  expect(folders.map((folder) => folder.path)).toContain("vendor/macintalk");
  expect(programs).toContain("apps/atlas/route-worker.ts");
  expect(files).toContain("apps/atlas/us.json");
  expect(files).toContain("apps/atlas/world.json");
}, 60_000);

test("Archiver carries both readers' workers and their modules", async () => {
  const out = join(folder, "archiver");
  await mkdir(out);
  const written = await writeAppPackage("archiver", join(out, "package.ts"));
  const { programs, files } = (await packageContents(written)).packaged;
  expect(programs).toContain("vendor/libarchive/worker-bundle.js");
  expect(programs).toContain("sdk/platform/vendors/stuffit/worker.ts");
  expect(files).toContain("vendor/libarchive/libarchive.wasm");
}, 60_000);

test("a program that opens archives carries both readers' workers and their modules", () => {
  const { programs, files } = packagedWorkers(["sdk/lib/archive.ts"]);
  expect(programs).toContain("vendor/libarchive/worker-bundle.js");
  expect(programs).toContain("sdk/platform/vendors/stuffit/worker.ts");
  expect(files).toContain("vendor/libarchive/libarchive.wasm");
}, 60_000);

test("Viewer carries the PDFium worker its PDF binding starts, and PDFium's module", async () => {
  const graph = [
    "apps/viewer/manifest.ts",
    ...(await reachedBindings("apps/viewer/manifest.ts", SERVICE_BINDINGS)).map(
      (row) => row.binding,
    ),
  ];
  const packaged = packagedWorkers(graph);
  expect(packaged.programs).toContain("sdk/platform/pdfium/worker.ts");
  expect(packaged.files).toContain("vendor/pdfium/pdfium.wasm");
});

test("a packaged module worker starts its compiled program, which reads its data and starts workers", async () => {
  const root = await fixture("compiled", {
    // A message posted at once is not lost: the worker's entry sets its
    // roots without awaiting.
    "apps/probe/main.ts": [
      'import { start } from "./start.ts";',
      "export const run = () =>",
      "  new Promise<unknown>((resolve, reject) => {",
      '    const worker = start(new URL("./outer-worker.ts", import.meta.url));',
      "    worker.onmessage = (e: MessageEvent) => {",
      "      void worker.terminate();",
      "      resolve(e.data);",
      "    };",
      "    worker.onerror = (e: ErrorEvent) => reject(new Error(e.message));",
      '    worker.postMessage("ping");',
      "  });",
      "",
    ].join("\n"),
    "apps/probe/start.ts":
      'export const start = (url: URL) => new Worker(url, { type: "module" });\n',
    "apps/probe/outer-worker.ts": [
      "self.onmessage = async (e: MessageEvent) => {",
      '  const data = await (await fetch(new URL("./data.json", import.meta.url))).json();',
      '  const voices = new URL("../../vendor/voices/", import.meta.url);',
      '  const voice = await (await fetch(new URL("res/fred.bin", voices))).text();',
      '  const inner = new Worker(new URL("./inner-worker.ts", import.meta.url), { type: "module" });',
      "  const answer = await new Promise((resolve) => {",
      "    inner.onmessage = (m: MessageEvent) => resolve(m.data);",
      "  });",
      "  void inner.terminate();",
      "  postMessage({ got: e.data, data, voice, inner: answer });",
      "};",
      "",
    ].join("\n"),
    "apps/probe/inner-worker.ts": 'postMessage("inner");\n',
    "apps/probe/data.json": '{ "map": "us" }',
    "vendor/voices/res/fred.bin": "fred",
  });
  const packaged = packagedWorkers(["apps/probe/main.ts"], [], root);
  const workers = new Map(packaged.programs.map((p) => [p, moduleWorkerEntryName(p)]));
  const source = join(root, "source");
  const app = join(root, "Probe.app/Contents");
  await mkdir(source, { recursive: true });
  await mkdir(join(app, "MacOS"), { recursive: true });
  stageBundleAssets(root, join(app, "Resources/app"), [
    ...packaged.files,
    ...packaged.folders.flatMap((folder) => folder.files),
  ]);
  const entries = await bundleBunModuleWorkers(source, workers, root);
  const probe = join(source, "probe.ts");
  await writeFile(
    probe,
    [
      ...packagedResourceRootLines(),
      `const { run } = await import(${JSON.stringify(join(root, "apps/probe/main.ts"))});`,
      "console.log(JSON.stringify(await run()));",
      "",
    ].join("\n"),
  );
  const build = await Bun.build({
    entrypoints: [probe, ...entries],
    root: source,
    target: "bun",
    compile: { outfile: join(app, "MacOS/Probe"), autoloadDotenv: false, autoloadBunfig: false },
    plugins: [compiledResourcePaths(root, workers)],
  });
  if (!build.success) throw new Error(build.logs.map(String).join("\n"));
  // The executable runs from outside the checkout with its source gone.
  await rm(source, { recursive: true, force: true });
  await rm(join(root, "apps"), { recursive: true, force: true });
  await rm(join(root, "vendor"), { recursive: true, force: true });
  const proc = Bun.spawn([join(app, "MacOS/Probe")], {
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
  expect(JSON.parse(stdout)).toEqual({
    got: "ping",
    data: { map: "us" },
    voice: "fred",
    inner: "inner",
  });
}, 120_000);

test("a packaged app's workerHost() starts its compiled programs: a disc's verify hash", async () => {
  // The services that start a worker of their own go through workerHost(),
  // which the macOS app binds for an app that reaches it
  // (shell/platforms/macos-app/services/workers.ts). The verify hash is the
  // one a disc install needs: before the binding, it failed with "Desktop
  // workers are not bound".
  const binding = "shell/platforms/macos-app/services/workers.ts";
  const verify = "sdk/system/packages/internal/verify.ts";
  const packaged = packagedWorkers([binding, verify]);
  expect(packaged.programs).toContain("sdk/system/packages/internal/sha256-worker.ts");
  const workers = new Map(packaged.programs.map((p) => [p, moduleWorkerEntryName(p)]));
  const root = join(folder, "host");
  const source = join(root, "source");
  const app = join(root, "Probe.app/Contents");
  await mkdir(source, { recursive: true });
  await mkdir(join(app, "MacOS"), { recursive: true });
  stageBundleAssets(repository, join(app, "Resources/app"), packaged.files);
  const entries = await bundleBunModuleWorkers(source, workers);
  const probe = join(source, "probe.ts");
  await writeFile(
    probe,
    [
      ...packagedResourceRootLines(),
      `const { default: bindWorkers } = await import(${JSON.stringify(join(repository, binding))});`,
      `const { verifyBlob } = await import(${JSON.stringify(join(repository, verify))});`,
      "const release = await bindWorkers({});",
      "const ok = await verifyBlob(new Blob(['abc']), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');",
      "const wrong = await verifyBlob(new Blob(['abc']), 'deadbeef');",
      "await release();",
      "console.log(JSON.stringify({ ok, wrong }));",
      "",
    ].join("\n"),
  );
  const build = await Bun.build({
    entrypoints: [probe, ...entries],
    root: source,
    target: "bun",
    compile: { outfile: join(app, "MacOS/Probe"), autoloadDotenv: false, autoloadBunfig: false },
    plugins: [compiledResourcePaths(repository, workers)],
  });
  if (!build.success) throw new Error(build.logs.map(String).join("\n"));
  await rm(source, { recursive: true, force: true });
  const proc = Bun.spawn([join(app, "MacOS/Probe")], {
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
  expect(JSON.parse(stdout)).toEqual({ ok: true, wrong: false });
}, 180_000);

test("a packaged app speaks with MacinTalk: its synthesis worker reads the voices folder it names", async () => {
  // MacinTalk's renderer fetches vendor/macintalk/voices/voices.json, then
  // the resources it lists, under the folder it names by URL. Before folders
  // were staged (and the synthesis worker bound) a packaged app had neither.
  const binding = "shell/platforms/macos-app/services/speech-synthesis.ts";
  const synthesis = "sdk/system/speech/internal/synthesis.ts";
  const packaged = packagedWorkers([binding, synthesis]);
  expect(packaged.programs).toContain("sdk/system/speech/internal/synthesis-worker.ts");
  expect(packaged.folders.map((folder) => folder.path)).toContain("vendor/macintalk");
  const workers = new Map(packaged.programs.map((p) => [p, moduleWorkerEntryName(p)]));
  const root = join(folder, "speech");
  const source = join(root, "source");
  const app = join(root, "Probe.app/Contents");
  await mkdir(source, { recursive: true });
  await mkdir(join(app, "MacOS"), { recursive: true });
  stageBundleAssets(repository, join(app, "Resources/app"), [
    ...packaged.files,
    ...packaged.folders.flatMap((each) => each.files),
  ]);
  const entries = await bundleBunModuleWorkers(source, workers);
  const probe = join(source, "probe.ts");
  await writeFile(
    probe,
    [
      ...packagedResourceRootLines(),
      `const { default: bindSynthesis } = await import(${JSON.stringify(join(repository, binding))});`,
      `const { createSynthesis } = await import(${JSON.stringify(join(repository, synthesis))});`,
      "const release = await bindSynthesis({});",
      "const voice = createSynthesis();",
      "const samples = await voice.render('macintalk-zarvox', 'That looks like a peaceful planet.');",
      "let peak = 0;",
      "for (const s of samples.pcm) peak = Math.max(peak, Math.abs(s));",
      "await voice.dispose();",
      "await release();",
      "console.log(JSON.stringify({ length: samples.pcm.length, rate: samples.sampleRate, peak }));",
      "",
    ].join("\n"),
  );
  const build = await Bun.build({
    entrypoints: [probe, ...entries],
    root: source,
    target: "bun",
    compile: { outfile: join(app, "MacOS/Probe"), autoloadDotenv: false, autoloadBunfig: false },
    plugins: [compiledResourcePaths(repository, workers)],
  });
  if (!build.success) throw new Error(build.logs.map(String).join("\n"));
  await rm(source, { recursive: true, force: true });
  const proc = Bun.spawn([join(app, "MacOS/Probe")], {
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
  const spoken = JSON.parse(stdout) as { length: number; rate: number; peak: number };
  console.log("[macintalk probe]", spoken);
  // About two seconds of Zarvox, not silence.
  expect(spoken.length / spoken.rate).toBeGreaterThan(1);
  expect(spoken.peak).toBeGreaterThan(0.05);
}, 180_000);

test("a bundled worker carries no path of the build machine's checkout", async () => {
  // A CommonJS module's __dirname and __filename (canvaskit.cjs's shim) are
  // otherwise written into the bundle as the checkout's absolute path.
  const root = await fixture("dirname", {
    "lib/where.cjs": "module.exports = { dir: __dirname, file: __filename };\n",
    "apps/where/worker.ts": 'import where from "../../lib/where.cjs";\nself.postMessage(where);\n',
  });
  const source = join(root, "build");
  await mkdir(source, { recursive: true });
  const entries = await bundleBunModuleWorkers(
    source,
    new Map([["apps/where/worker.ts", "where-worker.mjs"]]),
    root,
  );
  // The bundler's module path comments are not code: compiling the worker
  // into the executable drops them.
  expect(entries).toHaveLength(1);
  const code = (await Bun.file(entries.join("")).text())
    .split("\n")
    .filter((line) => !line.startsWith("// "))
    .join("\n");
  expect(code).not.toContain(root);
  expect(code).toContain("/$bunfs/root");
});
