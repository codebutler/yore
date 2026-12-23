// What build-app.ts writes for a Wrench (`.wap`) package: its package, the
// bindings source reduced to what its program reaches, and the entry that
// binds them. The running package is session.test.ts's.
import { afterAll, expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as apps from "../../../../sdk/system/apps.ts";
import * as madeApp from "../../../../sdk/wren/runtime/made-app.ts";
import { parseProject } from "../../../../sdk/wren/runtime/project-read.ts";
import { serializeProject, setProjectInfo } from "../../../../sdk/wren/runtime/project-model.ts";
import { STDLIB_FILES, STDLIB_MODULE_FILES } from "../../../../sdk/wren/stdlib-files.ts";
import { coreFontFilePaths } from "../../../../sdk/platform/font-assets.ts";
import { ICON_ASSETS } from "../../../../sdk/platform/icon-assets.ts";
import { SHIPPED_WRAP_PROJECTS } from "../../../../shell/bundled-wap-catalog.ts";
import { compiledResourcePaths } from "../../compiled-resource-paths.mjs";
import { repository } from "./build.ts";
import {
  buildApp,
  bunCompilesAheadOfTime,
  bundleBunWrenWorker,
  declaredContent,
  exportsIdleWaitHook,
  installedNodeTypes,
  mainEntrySource,
  packageContents,
  packagedResourceRootLines,
  scriptcRefusal,
  sharedUiAssets,
  stageBundleAssets,
  holdsWebAssembly,
  webAssemblyImage,
  writeAppPackage,
} from "./build-app.ts";
import { packagedWorkers } from "./module-workers.ts";
import { packageRows, reachedBindings, SERVICE_BINDINGS } from "./service-bindings.ts";
import { closeWrenModules, programWren } from "./wren-modules.ts";
import type { AppPackage } from "./package.ts";
import type { GeneratedBindingsSource } from "../../../../sdk/wren/generated-bindings-source.ts";

/** What `promise` was rejected with ("" when it was not). */
const rejection = (promise: Promise<unknown>) =>
  promise.then(
    () => "",
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );

const folder = await mkdtemp(join(tmpdir(), "yore-build-app-"));
afterAll(() => rm(folder, { recursive: true, force: true }));

const fixture = (name: string) => ({
  path: `/Apps/Tests/${name}`,
  url: new URL(`./fixtures/${name}`, import.meta.url).href,
});

const calcWap = SHIPPED_WRAP_PROJECTS.find((wap) => wap.path.endsWith("/Calc.wap"));
if (!calcWap) throw new Error("Calc is not shipped");
const calcProject = parseProject(readFileSync(fileURLToPath(calcWap.url), "utf8"));

test("a .wap package carries its app row and a bindings source of only its modules", async () => {
  const out = join(folder, "calc");
  await mkdir(out);
  const written = await writeAppPackage("calc", join(out, "package.ts"));
  expect(written.kind).toBe("wap");
  const { appPackage } = (await import(pathToFileURL(join(out, "package.ts")).href)) as {
    appPackage: AppPackage;
  };
  expect(Object.keys(appPackage.catalog)).toEqual(["calc"]);
  expect(appPackage.catalog.calc?.label).toBe("Calc");
  expect(appPackage.catalog.calc?.installedPath).toBe("/Apps/Accessories/Calc.wap");

  const modules = closeWrenModules((await programWren(calcProject)).imports);
  const bindingsFile = join(out, "wren-bindings.ts");
  const { wrenBindings } = (await import(pathToFileURL(bindingsFile).href)) as {
    wrenBindings: GeneratedBindingsSource;
  };
  expect(wrenBindings.name).toBe("Calc");
  expect((await wrenBindings.load()).length).toBeGreaterThan(0);
  expect(wrenBindings.complete).toBe(false);
  expect([...(wrenBindings.modules ?? [])]).toEqual(modules);

  // load() imports only the carried modules' host adapters: never the
  // complete set.
  const text = await readFile(bindingsFile, "utf8");
  expect(text).not.toContain("GENERATED_BINDINGS");
  expect(text).not.toContain("full-generated-bindings");
  const hosts = [...text.matchAll(/sdk\/wren\/generated\/(.+?)\/host\.ts/g)].map((m) => m[1] ?? "");
  expect(hosts.length).toBeGreaterThan(0);
  for (const host of hosts) expect(modules).toContain(host);
  expect(written.bindingEntries).toEqual([
    ...hosts.map((host) => `sdk/wren/generated/${host}/host.ts`),
    "shell/wrap-app-manifest.ts",
  ]);
}, 60_000);

test("a .wap package carries its credits' license files, as a native app's does", async () => {
  const out = join(folder, "credited");
  await mkdir(out);
  const file = join(out, "Credited.wap");
  await writeFile(
    file,
    serializeProject(
      setProjectInfo(calcProject, { app: { ...calcProject.project.app, credits: ["libarchive"] } }),
    ),
  );
  const written = await writeAppPackage("calc", join(out, "package.ts"), {
    waps: [{ path: "/Apps/Tests/Credited.wap", url: pathToFileURL(file).href }],
  });
  expect(written.assets).toContain("vendor/libarchive/LICENSE");
}, 60_000);

test("a .wap package's entry binds its bindings source and the bindings its graph reaches", async () => {
  const out = join(folder, "calc-entry");
  await mkdir(out);
  const written = await writeAppPackage("calc", join(out, "package.ts"));
  const reached = await reachedBindings(written.bindingEntries, SERVICE_BINDINGS);
  expect(reached.length).toBeGreaterThan(0);
  const source = await mainEntrySource(written, { bun: true });
  expect(source).toContain('import("./wren-bindings.ts")');
  for (const row of packageRows(reached, { kind: "wap", bun: true }))
    expect(source).toContain(row.binding);
  // Its program's modules are closed over: never the whole library beside.
  expect(reached.some((row) => row.typescriptOnly)).toBe(true);
  expect(source).not.toContain("services/wren.ts");
}, 60_000);

test("a TypeScript app that runs scripts has the whole Wren library, its files and its worker", async () => {
  const out = join(folder, "scribe-entry");
  await mkdir(out);
  const written = await writeAppPackage("scribe", join(out, "package.ts"));
  const rows = packageRows(await reachedBindings(written.bindingEntries, SERVICE_BINDINGS), {
    kind: written.kind,
    bun: true,
  });
  const wren = rows.find((row) => row.binding.endsWith("services/wren.ts"));
  expect(wren?.assets?.()).toContain("vendor/wren/wren.wasm");
  expect(wren?.assets?.()).toContain("docs/wren/core/list.md");
  expect(packagedWorkers(rows.map((row) => row.binding)).programs).toContain(
    "scripts/native/scriptc/standalone/bun-desktop-wren-worker.ts",
  );
}, 60_000);

test("a ScriptC Wrench entry hands its Wren workers to the launcher, which stops them before Skia", async () => {
  // The workers draw with the static Skia the run disposes: released after
  // runPackagedApp returned, they outlived it (withPackagedWorkers orders
  // them, as it does a Bun build's).
  const out = join(folder, "calc-scriptc");
  await mkdir(out);
  const source = await mainEntrySource(await writeAppPackage("calc", join(out, "package.ts")), {
    bun: false,
  });
  expect(source).not.toContain("finally");
  expect(source).toContain(
    '],()=>bindPackagedWren(()=>new Worker(new URL("./wren-worker.ts",import.meta.url)),wrenBindings));',
  );
}, 60_000);

test("a program that imports a Wrench library is packaged with the library's text", async () => {
  const out = join(folder, "hearts");
  await mkdir(out);
  const written = await writeAppPackage("hearts-example", join(out, "package.ts"));
  expect(written.kind).toBe("wap");
  const library = await readFile(
    fileURLToPath(
      new URL("../../../../apps/wrench/samples/card-table-library.wrench", import.meta.url),
    ),
    "utf8",
  );
  const text = await readFile(join(out, "package.ts"), "utf8");
  expect(text).toContain(JSON.stringify({ "@libraries/Card Table.wrench": library }));
  // The library's imports are the program's: Hearts never imports
  // system/audio itself, the Card Table library does.
  const { wrenBindings } = (await import(pathToFileURL(join(out, "wren-bindings.ts")).href)) as {
    wrenBindings: GeneratedBindingsSource;
  };
  expect(wrenBindings.modules ?? []).toContain("system/audio");
}, 60_000);

test("a library the build is not given is refused, naming it", async () => {
  const hearts = SHIPPED_WRAP_PROJECTS.find((wap) => wap.url.endsWith("/hearts.wrench"));
  if (!hearts) throw new Error("Hearts is not shipped");
  const { libraries: _libraries, ...bare } = hearts;
  expect(
    await rejection(
      writeAppPackage("hearts-example", join(folder, "hearts-bare.ts"), { waps: [bare] }),
    ),
  ).toBe(
    "Hearts imports the Wrench library Card Table, which the build cannot find " +
      "(@libraries/Card Table.wrench): it carries only the libraries the app ships with",
  );
});

test("only a .wap the desktop ships is packaged as trusted, not a file of the same name", async () => {
  const trusted = async (to: string, waps?: readonly (typeof calcWap)[]) => {
    const out = join(folder, to);
    await mkdir(out);
    await writeAppPackage("calc", join(out, "package.ts"), waps ? { waps } : {});
    const { appPackage } = (await import(pathToFileURL(join(out, "package.ts")).href)) as {
      appPackage: AppPackage;
    };
    const load = spyOn(madeApp, "installedAppProgram");
    const at = spyOn(apps, "appPath").mockReturnValue(calcWap.path);
    try {
      await appPackage.catalog.calc?.module();
      expect(load).toHaveBeenCalledTimes(1);
      return load.mock.calls[0]?.[5];
    } finally {
      load.mockRestore();
      at.mockRestore();
    }
  };
  expect(await trusted("calc-shipped")).toBe(true);
  expect(await trusted("calc-copy", [{ ...calcWap }])).toBe(false);
});

test("a .wap's wallpaper and saver entries are skipped, and the build says so", async () => {
  const out = join(folder, "paints");
  await mkdir(out);
  const log = spyOn(console, "log").mockImplementation(() => {});
  try {
    await writeAppPackage("paints", join(out, "package.ts"), { waps: [fixture("paints.wap")] });
    expect(log.mock.calls.map((call) => call.join(" "))).toContain(
      "skipped paints-desktop (wallpaper): standalone packages run apps only",
    );
  } finally {
    log.mockRestore();
  }
  const { appPackage } = (await import(pathToFileURL(join(out, "package.ts")).href)) as {
    appPackage: AppPackage;
  };
  expect(Object.keys(appPackage.catalog)).toEqual(["paints"]);
  expect(
    await rejection(
      writeAppPackage("paints-desktop", join(out, "desktop.ts"), { waps: [fixture("paints.wap")] }),
    ),
  ).toBe("paints-desktop is a wallpaper: standalone packages run apps only");
});

test("an app that installs disc packages carries Setup beside it; one that does not, nothing", async () => {
  const out = join(folder, "companions");
  await mkdir(out);
  const atlas = await writeAppPackage("atlas", join(out, "atlas.ts"));
  expect(atlas.bindingEntries).toEqual(["apps/atlas/manifest.ts", "apps/installer/manifest.ts"]);
  const atlasPackage = (await import(join(out, "atlas.ts"))) as { appPackage: AppPackage };
  expect(atlasPackage.appPackage.initialApp).toBe("atlas");
  expect(Object.keys(atlasPackage.appPackage.catalog).sort()).toEqual(["atlas", "installer"]);
  expect(atlasPackage.appPackage.catalog["installer"]?.label).toBe("Setup");

  // (A folder of its own: Bun's resolver keeps the first folder's listing.)
  await mkdir(join(out, "glyphs"));
  const glyphs = await writeAppPackage("glyphs", join(out, "glyphs/package.ts"));
  expect(glyphs.bindingEntries).toEqual(["apps/glyphs/manifest.ts"]);
  const glyphsPackage = (await import(join(out, "glyphs/package.ts"))) as {
    appPackage: AppPackage;
  };
  expect(Object.keys(glyphsPackage.appPackage.catalog)).toEqual(["glyphs"]);

  // What counts is what the code reaches: Settings' Packages declares none of
  // its own, and a script (Scribe's) may ask for one.
  for (const id of ["settings-packages", "machines", "scribe"]) {
    await mkdir(join(out, id));
    const { bindingEntries } = await writeAppPackage(id, join(out, id, "package.ts"));
    expect(bindingEntries).toContain("apps/installer/manifest.ts");
  }
}, 60_000);

test("a Wrench app whose program installs packages carries Setup, one that does not, not", async () => {
  const out = join(folder, "wap-companions");
  await mkdir(out);
  const plain = fixture("shapes.wap");
  const text = await readFile(fileURLToPath(plain.url), "utf8");
  const importing = text.replace(
    /( +)import "gui\/toolkit" for/,
    '$1import "system/packages" for Packages\n$1import "gui/toolkit" for',
  );
  expect(importing).not.toBe(text);
  await writeFile(join(out, "asks.wap"), importing);
  const asks = { path: plain.path, url: pathToFileURL(join(out, "asks.wap")).href };
  for (const [name, wap, carried] of [
    ["plain", plain, ["shapes"]],
    ["asks", asks, ["installer", "shapes"]],
  ] as const) {
    await mkdir(join(out, name));
    const at = join(out, name, "package.ts");
    const written = await writeAppPackage("shapes", at, { waps: [wap] });
    expect(written.bindingEntries.includes("apps/installer/manifest.ts")).toBe(name === "asks");
    const { appPackage } = (await import(pathToFileURL(at).href)) as { appPackage: AppPackage };
    expect(Object.keys(appPackage.catalog).sort()).toEqual([...carried]);
  }
}, 60_000);

test("a packaged Help carries every file its pages read by site path (#2929)", async () => {
  // Help reads its articles, the Wren sources and the reference catalog by
  // root-relative path, which no `new URL` names: the package carries them
  // because the manifest declares them (`content`). Every page the packaged
  // Help can open is read here through only what the package carries.
  const out = join(folder, "help");
  await mkdir(out);
  const help = await writeAppPackage("help", join(out, "package.ts"));
  const carried = new Set((await packageContents(help)).assets);
  const missing = new Set<string>();
  const read = (path: string) => {
    if (!carried.has(path)) {
      missing.add(path);
      return Promise.reject(new Error(`not carried: ${path}`));
    }
    return readFile(join(repository, path), "utf8");
  };
  const { manifest } = await import("../../../../apps/help/manifest.ts");
  const { buildOutline, createHelpReference, loadMarkdown } =
    await import("../../../../apps/help/store.ts");
  const { createWrenCatalog } = await import("../../../../apps/help/wren-store.ts");
  // The standalone catalog: Help alone (it declares no disc packages).
  const apps = { help: manifest };
  const wren = createWrenCatalog(apps, read);
  await wren.ensureLoaded();
  const reference = createHelpReference(async (path) => JSON.parse(await read(path)) as unknown);
  await reference.ensureLoaded();
  for (const language of ["ts", "wren"] as const) {
    const outline = buildOutline(apps, reference.catalog(), language, wren);
    for (const leaf of outline.leaves)
      await loadMarkdown(leaf.id, apps, reference.catalog(), language, wren, read).catch(
        () => undefined,
      );
  }
  // The Wren library its code samples' editors load (sdk/wren/language).
  const { loadWrenLibrary } = await import("../../../../sdk/wren/language/library.ts");
  await loadWrenLibrary(read, apps);
  expect([...missing].sort()).toEqual([]);
}, 120_000);

test("declared content expands folders and refuses paths it cannot carry", () => {
  expect(declaredContent(["README.md", "vendor/wren-docs/src/"])).toEqual([
    "README.md",
    "vendor/wren-docs/src/wren_core.c",
    "vendor/wren-docs/src/wren_core.wren",
    "vendor/wren-docs/src/wren_opt_meta.wren",
    "vendor/wren-docs/src/wren_opt_random.wren",
  ]);
  expect(() => declaredContent(["docs/no-such-page.md"])).toThrow("does not exist");
  expect(() => declaredContent(["vendor/wren-docs/src"])).toThrow("end it with /");
  expect(() => declaredContent(["README.md/"])).toThrow("drop the /");
  expect(() => declaredContent(["../outside.md"])).toThrow("escapes the repository");
});

test("--aot is offered only by a Bun whose build help lists it", () => {
  // Bun 1.4.2 ignores flags it does not know, so a build with --aot would be
  // a JIT executable; the help text is what tells the two apart.
  expect(
    bunCompilesAheadOfTime(
      "      --aot                                            Compile JavaScript and TypeScript to machine code at build time. Requires --compile\n",
    ),
  ).toBe(true);
  expect(
    bunCompilesAheadOfTime(
      "      --bytecode                                  Use a bytecode cache\n      --compile-autoload-tsconfig   Enable autoloading\n",
    ),
  ).toBe(false);
  expect(
    bunCompilesAheadOfTime("      --aot-huge-heap   With --aot: remove the 32 GB heap limit\n"),
  ).toBe(false);
});

test("an executable compiled ahead of time names the WebAssembly its program names, and only that", async () => {
  const work = join(folder, "image-names");
  await mkdir(join(work, "source"), { recursive: true });
  await mkdir(join(work, "resources/vendor/engine"), { recursive: true });
  await writeFile(join(work, "resources/vendor/engine/engine.wasm"), "\0asm\x01\0\0\0");
  await writeFile(join(work, "resources/top.wasm"), "\0asm\x01\0\0\0");
  // Staged with a content folder, but named by no code: left out, as the
  // desktop's QEMU, whose compile alone took a 17.9 GB footprint, must be.
  await writeFile(join(work, "resources/unnamed.wasm"), "\0asm\x01\0\0\0");
  const image = webAssemblyImage(join(work, "source"), join(work, "resources"), [
    "vendor/engine/engine.wasm",
    "top.wasm",
    "notes.txt",
    "top.wasm",
  ]);
  // A relative string literal ending in .wasm, in code that runs, is what
  // Bun's compiler takes as a module to put in the image.
  expect(image.lines[0]).toBe(
    'const __yoreImageWebAssembly = ["../resources/top.wasm","../resources/vendor/engine/engine.wasm"];',
  );
  expect(image.lines[1]).toContain("__yoreImageWebAssembly");
  expect(image).toMatchObject({ modules: 2, bytes: 16 });
  expect(webAssemblyImage(join(work, "source"), join(work, "resources"), ["notes.txt"])).toEqual({
    lines: [],
    modules: 0,
    bytes: 0,
  });
});

test("a module that a script carries as text is named to the image too", async () => {
  const work = join(folder, "image-embedded");
  await mkdir(join(work, "source"), { recursive: true });
  await mkdir(join(work, "resources/vendor"), { recursive: true });
  const module = Buffer.from("\0asm\x01\0\0\0\0\x02\x01x", "latin1");
  const script = `var binary="data:application/octet-stream;base64,${module.toString("base64")}";`;
  await writeFile(join(work, "resources/vendor/synth.js"), script);
  await writeFile(join(work, "resources/vendor/plain.js"), "var binary = null;");
  expect(holdsWebAssembly("vendor/synth.js", join(work, "resources"))).toBe(true);
  expect(holdsWebAssembly("vendor/plain.js", join(work, "resources"))).toBe(false);
  const image = webAssemblyImage(join(work, "source"), join(work, "resources"), [
    "vendor/synth.js",
    "vendor/plain.js",
  ]);
  expect(image.lines[0]).toBe('const __yoreImageWebAssembly = ["./embedded-0.wasm"];');
  expect(await readFile(join(work, "source/embedded-0.wasm"))).toEqual(module);
  expect(image).toMatchObject({ modules: 1, bytes: module.length });
});

/** Whether this Bun compiles ahead of time (bun-ios's; CI's does not). */
const compilesAheadOfTime = bunCompilesAheadOfTime(
  execFileSync(process.execPath, ["build", "--help"], { encoding: "utf8" }),
);

test.skipIf(!compilesAheadOfTime)(
  "a named WebAssembly module that only the resources hold is compiled into the image",
  async () => {
    const work = join(folder, "image-compile");
    await mkdir(join(work, "source"), { recursive: true });
    await mkdir(join(work, "resources/vendor"), { recursive: true });
    // (module (func (export "one") (result i32) i32.const 1))
    const wasm = Uint8Array.from([
      0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 127, 3, 2, 1, 0, 7, 7, 1, 3, 111, 110, 101, 0,
      0, 10, 6, 1, 4, 0, 65, 1, 11,
    ]);
    await writeFile(join(work, "resources/vendor/one.wasm"), wasm);
    await writeFile(join(work, "source/main.ts"), 'console.log("main");\n');
    await writeFile(
      join(work, "build.ts"),
      [
        `import { compileWithBun } from ${JSON.stringify(fileURLToPath(new URL("./build-app.ts", import.meta.url)))};`,
        `await compileWithBun(${JSON.stringify(join(work, "source/main.ts"))}, [], ${JSON.stringify(join(work, "out"))}, true, new Map(), undefined, { resources: ${JSON.stringify(join(work, "resources"))}, staged: ["vendor/one.wasm"] });`,
        "",
      ].join("\n"),
    );
    const map = join(work, "map.txt");
    const built = spawnSync(process.execPath, [join(work, "build.ts")], {
      env: { ...process.env, BUN_JSC_aotMapFilePath: map },
      encoding: "utf8",
    });
    expect(built.stderr).not.toContain("error");
    expect(built.status).toBe(0);
    // The compiler's map lists each module it put in the image as a WM line.
    const modules = (await readFile(map, "utf8"))
      .split("\n")
      .filter((line) => line.startsWith("WM\t"));
    expect(modules).toHaveLength(1);
  },
  120_000,
);

test("--loop appkit needs a Bun build whose runtime exports the idle-wait hook", async () => {
  // dyld_info -exports lists a stripped release Bun's exports (nm does not).
  expect(
    exportsIdleWaitHook(
      "bun [arm64]:\n    -exports:\n        offset      symbol\n        0x00000000  __mh_execute_header\n        0x00844730  _us_loop_set_idle_wait_v2\n",
    ),
  ).toBe(true);
  // A stock Bun, and one with only the first version of the hook.
  expect(exportsIdleWaitHook("        0x00000000  __mh_execute_header\n")).toBe(false);
  expect(exportsIdleWaitHook("        0x00844730  _us_loop_set_idle_wait\n")).toBe(false);
  expect(await rejection(buildApp("glyphs", ["--loop", "appkit", "out"]))).toBe(
    "--loop appkit is a Bun build: give --bun",
  );
  expect(await rejection(buildApp("glyphs", ["--bun", "--loop", "poll", "out"]))).toBe(
    "--loop takes appkit (the default loop polls)",
  );
});

test("an iOS build refuses a template with no stamp before it builds anything", async () => {
  const template = join(folder, "unstamped-template");
  await writeFile(template, "not a template");
  const bundle = join(folder, "Unstamped.app");
  const args = ["--bun", "--aot", "--ios-sim", template, "--version", "0.1.0", "--bundle", bundle];
  const message = await rejection(buildApp("calc", [...args, join(folder, "unstamped")]));
  expect(message).toContain("no readable stamp");
  expect(message).toContain("build-natives.sh");
  expect(message).toContain("--allow-stale-template");
  expect(await rejection(buildApp("calc", ["--allow-stale-template", "out"]))).toBe(
    "--allow-stale-template is about an iOS template: give --ios-sim or --ios",
  );
});

test("an appkit-loop entry sets the loop's mode before anything imports the loop", async () => {
  const out = join(folder, "glyphs-entry");
  await mkdir(out);
  const written = await writeAppPackage("glyphs", join(out, "package.ts"));
  const source = await mainEntrySource(written, { bun: true, loop: "appkit" });
  expect(source.split("\n")[0]).toBe('process.env["YORE_NATIVE_LOOP"] ??= "appkit";');
  expect(await mainEntrySource(written, { bun: true })).not.toContain("YORE_NATIVE_LOOP");
}, 60_000);

test("Node's types are looked for on disk, where ScriptC looks, not in Bun's install cache", async () => {
  const outside = join(folder, "types-outside", "source");
  await mkdir(outside, { recursive: true });
  // Bun resolves @types/node from anywhere (its global cache); ScriptC does not.
  expect(installedNodeTypes(outside)).toBe(false);
  const installed = join(folder, "types-installed");
  await mkdir(join(installed, "node_modules", "@types", "node"), { recursive: true });
  await writeFile(join(installed, "node_modules", "@types", "node", "package.json"), "{}");
  await mkdir(join(installed, "app", "source"), { recursive: true });
  expect(installedNodeTypes(join(installed, "app", "source"))).toBe(true);
});

test("shared UI assets include core fonts, SVGs, packed .picon icons, manifests and cursors", () => {
  const assets = new Set(sharedUiAssets());
  for (const font of coreFontFilePaths()) expect(assets.has(font)).toBe(true);
  for (const [, iconPath] of Object.entries(ICON_ASSETS)) expect(assets.has(iconPath)).toBe(true);
  expect(assets.has("img/icons/manifest.json")).toBe(true);
  expect([...assets].some((path) => path.endsWith(".picon"))).toBe(true);
  expect([...assets].some((path) => path.startsWith("img/cursors/"))).toBe(true);
});

test("packaged entries carry Wren sources and credits and never bake in the build checkout", async () => {
  const out = join(folder, "assets-check");
  await mkdir(out);
  const calc = await writeAppPackage("calc", join(out, "calc-package.ts"));
  expect(calc.assets).toContain("vendor/wren/wren.wasm");
  for (const file of STDLIB_FILES) expect(calc.assets).toContain(file);
  for (const file of Object.values(STDLIB_MODULE_FILES)) expect(calc.assets).toContain(file);

  const glyphs = await writeAppPackage("glyphs", join(out, "glyphs-package.ts"));
  expect(glyphs.assets).toContain("img/icons/pixelarticons/LICENSE");

  const calcMain = await mainEntrySource(calc, { bun: true });
  const glyphsMain = await mainEntrySource(glyphs, { bun: true });
  expect(calcMain).not.toContain(pathToFileURL(repository).href);
  expect(glyphsMain).not.toContain(pathToFileURL(repository).href);
  expect(calcMain).toContain("Resources/app");
  expect(glyphsMain).toContain("Resources/app");
}, 60_000);

test("stageBundleAssets rejects paths that escape the repository root", async () => {
  const out = join(folder, "stage-escape");
  await mkdir(out);
  expect(() => {
    stageBundleAssets(repository, out, ["../outside.txt"]);
  }).toThrow(/escapes/);
});

test("a relocated .app bundle resolves fonts, icons, Wren stdlib and wren.wasm from Contents/Resources/app", async () => {
  const work = await realpath(await mkdtemp(join(tmpdir(), "yore-standalone-relocate-")));
  try {
    const source = join(work, "source");
    const bundle = join(work, "Original.app");
    const macos = join(bundle, "Contents/MacOS");
    const appResources = join(bundle, "Contents/Resources/app");
    await mkdir(source, { recursive: true });
    await mkdir(macos, { recursive: true });
    await mkdir(appResources, { recursive: true });

    const wrenAssets = [
      "vendor/wren/wren.wasm",
      ...STDLIB_FILES,
      ...Object.values(STDLIB_MODULE_FILES),
    ];
    stageBundleAssets(repository, appResources, [
      ...coreFontFilePaths(),
      "img/icons/manifest.json",
      "img/icons/pixelarticons/close.svg",
      "img/icons/pixelarticons-pro/pin.picon",
      ...wrenAssets,
    ]);

    // Stamp unique sentinels into the bundle's own copies (never the checkout)
    // so the test proves the running binary reads strictly from the bundle.
    const wrenSentinel = "// bundled-wren-sentinel-2704";
    const ensurePath = join(appResources, "sdk/wren/stdlib/ensure.wren");
    await writeFile(ensurePath, `${wrenSentinel}\n${await readFile(ensurePath, "utf8")}`);
    const iconManifestPath = join(appResources, "img/icons/manifest.json");
    await writeFile(iconManifestPath, JSON.stringify({ sentinel: "bundled-icon-2704" }));

    const workerPath = await bundleBunWrenWorker(source);
    const entry = join(source, "probe.ts");
    await writeFile(
      entry,
      [
        ...packagedResourceRootLines(),
        'import { readFile } from "node:fs/promises";',
        'import { join } from "node:path";',
        'import { fileURLToPath } from "node:url";',
        'import { Worker } from "node:worker_threads";',
        `const { loadCoreFontAssets } = await import(${JSON.stringify(join(repository, "sdk/platform/font-assets.ts"))});`,
        `const { loadStdlibSource, loadStdlibModules } = await import(${JSON.stringify(join(repository, "sdk/wren/stdlib.ts"))});`,
        `const { bindGeneratedBindingsSource } = await import(${JSON.stringify(join(repository, "sdk/wren/generated-bindings-source.ts"))});`,
        'const rootUrl = Reflect.get(globalThis, Symbol.for("yore.packaged.resources"));',
        'if (typeof rootUrl !== "string") throw new Error("Missing packaged resource root");',
        "const rootDir = fileURLToPath(rootUrl);",
        "const readAsset = async (path: string) => {",
        "  const bytes = await readFile(join(rootDir, path));",
        "  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);",
        "};",
        "const fonts = await loadCoreFontAssets(readAsset);",
        'const manifest = JSON.parse(new TextDecoder().decode(await readAsset("img/icons/manifest.json")));',
        'const svgBytes = (await readAsset("img/icons/pixelarticons/close.svg")).byteLength;',
        'const piconBytes = (await readAsset("img/icons/pixelarticons-pro/pin.picon")).byteLength;',
        "const release = bindGeneratedBindingsSource({",
        '  name: "RelocationProbe",',
        "  complete: false,",
        '  modules: ["std/json"],',
        "  generated: [],",
        "  libraryModules: [],",
        "  load: () => Promise.resolve([]),",
        "});",
        'const bootstrap = await loadStdlibSource(["std/json"]);',
        'const modules = await loadStdlibModules(["std/json"]);',
        "release();",
        'const worker = new Worker("./wren-worker.mjs");',
        "const writes: string[] = [];",
        "const workerResult = await new Promise<{ initOk: boolean; evalOk: boolean; output: string }>((resolve, reject) => {",
        "  let initOk = false;",
        '  worker.on("error", reject);',
        '  worker.on("message", (msg: { type: string; id?: number; error?: string; text?: string; result?: number }) => {',
        '    if (msg.type === "write" && msg.text) writes.push(msg.text);',
        '    if (msg.type === "result" && msg.id === 1) {',
        "      if (msg.error) return reject(new Error(msg.error));",
        "      initOk = true;",
        '      worker.postMessage({ type: "interpret", id: 2, source: \'import "std/json" for JSON\\nSystem.print(JSON.stringify([2 + 3]))\' });',
        '    } else if (msg.type === "result" && msg.id === 2) {',
        "      if (msg.error) return reject(new Error(msg.error));",
        '      resolve({ initOk, evalOk: msg.result === 0, output: writes.join("").trim() });',
        "    }",
        "  });",
        '  worker.postMessage({ type: "init", id: 1, bootstrap, modules });',
        "});",
        "await worker.terminate();",
        "console.log(JSON.stringify({",
        "  rootUrl,",
        "  fontCount: Object.keys(fonts.faces).length,",
        "  iconSentinel: manifest.sentinel,",
        "  svgBytes,",
        "  piconBytes,",
        `  hasWrenSentinel: bootstrap.includes(${JSON.stringify(wrenSentinel)}),`,
        '  hasJsonModule: typeof modules["std/json"] === "string" && modules["std/json"].length > 0,',
        "  workerResult,",
        "}));",
        "",
      ].join("\n"),
    );

    const build = await Bun.build({
      entrypoints: [entry, workerPath],
      target: "bun",
      compile: {
        outfile: join(macos, "Probe"),
        autoloadDotenv: false,
        autoloadBunfig: false,
      },
      plugins: [compiledResourcePaths(repository)],
    });
    expect(build.success).toBe(true);

    // Delete the build source and relocate the .app bundle to a path with
    // spaces and Unicode, completely outside the checkout.
    await rm(source, { recursive: true, force: true });
    const relocated = join(work, "Relocated ü App.app");
    await rename(bundle, relocated);

    const proc = Bun.spawn([join(relocated, "Contents/MacOS/Probe")], {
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
    const result = JSON.parse(stdout) as {
      rootUrl: string;
      fontCount: number;
      iconSentinel: string;
      svgBytes: number;
      piconBytes: number;
      hasWrenSentinel: boolean;
      hasJsonModule: boolean;
      workerResult: { initOk: boolean; evalOk: boolean; output: string };
    };
    expect(result.rootUrl).toBe(
      pathToFileURL(join(relocated, "Contents/Resources/app") + "/").href,
    );
    expect(result.fontCount).toBeGreaterThanOrEqual(16);
    expect(result.iconSentinel).toBe("bundled-icon-2704");
    expect(result.svgBytes).toBeGreaterThan(0);
    expect(result.piconBytes).toBeGreaterThan(0);
    expect(result.hasWrenSentinel).toBe(true);
    expect(result.hasJsonModule).toBe(true);
    expect(result.workerResult).toEqual({ initOk: true, evalOk: true, output: "[5]" });

    // Removing the bundle's own wren.wasm must break the relocated worker
    // (proving it never falls back to the build checkout's copy).
    await rm(join(relocated, "Contents/Resources/app/vendor/wren/wren.wasm"));
    const missingWasm = Bun.spawn([join(relocated, "Contents/MacOS/Probe")], {
      cwd: "/",
      env: { PATH: "/usr/bin:/bin" },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [, missingStderr, missingExit] = await Promise.all([
      new Response(missingWasm.stdout).text(),
      new Response(missingWasm.stderr).text(),
      missingWasm.exited,
    ]);
    expect(missingExit).not.toBe(0);
    expect(missingStderr).toContain("wren.wasm");
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}, 60_000);

test("a ScriptC build of an app that starts module workers is refused, naming them", async () => {
  // ScriptC compiles no module worker in and stages no named file: Atlas
  // would build and then fail at its first route. A Bun build carries them.
  const out = await realpath(await mkdtemp(join(tmpdir(), "yore-scriptc-refusal-")));
  try {
    const message = await rejection(buildApp("atlas", [join(out, "missing-ffi.json"), out]));
    expect(message).toContain("A ScriptC build of atlas cannot carry");
    expect(message).toContain("module worker apps/atlas/route-worker.ts");
    expect(message).toContain("folder vendor/macintalk/");
    expect(message).toContain("file apps/atlas/us.json");
    expect(message).toContain("--bun");
  } finally {
    await rm(out, { recursive: true, force: true });
  }
}, 120_000);

test("a ScriptC build refuses only what it does not carry", () => {
  const none = { programs: [], files: [], folders: [] };
  expect(
    scriptcRefusal("calc", { ...none, files: ["vendor/wren/wren.wasm"] }, [
      "vendor/wren/wren.wasm",
    ]),
  ).toBeNull();
  expect(
    scriptcRefusal("x", { ...none, files: ["apps/x/data.json"] }, ["vendor/wren/wren.wasm"]),
  ).toContain("file apps/x/data.json");
});
