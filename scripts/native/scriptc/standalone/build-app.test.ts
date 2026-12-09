// What build-app.ts writes for a Wrench (`.wap`) package: its package, the
// bindings source reduced to what its program reaches, and the entry that
// binds them. The running package is session.test.ts's.
import { afterAll, expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseProject } from "../../../../sdk/wren/runtime/project-read.ts";
import { SHIPPED_WRAP_PROJECTS } from "../../../../shell/bundled-wap-catalog.ts";
import {
  bunCompilesAheadOfTime,
  installedNodeTypes,
  mainEntrySource,
  writeAppPackage,
} from "./build-app.ts";
import { reachedBindings, SERVICE_BINDINGS } from "./service-bindings.ts";
import { closeWrenModules, programWrenImports } from "./wren-modules.ts";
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

  const modules = closeWrenModules(await programWrenImports(calcProject));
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

test("a .wap package's entry binds its bindings source and the bindings its graph reaches", async () => {
  const out = join(folder, "calc-entry");
  await mkdir(out);
  const written = await writeAppPackage("calc", join(out, "package.ts"));
  const reached = await reachedBindings(written.bindingEntries, SERVICE_BINDINGS);
  expect(reached.length).toBeGreaterThan(0);
  const source = await mainEntrySource(written, { bun: true });
  expect(source).toContain('import("./wren-bindings.ts")');
  for (const row of reached) expect(source).toContain(row.binding);
}, 60_000);

test("building a program that imports a Wrench library is refused, naming the library", async () => {
  expect(await rejection(writeAppPackage("hearts-example", join(folder, "hearts.ts")))).toBe(
    "Hearts imports the Wrench library Card Table, which standalone apps do not carry yet",
  );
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
