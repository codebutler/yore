// A packaged desktop's app worker entries: which app programs the build
// compiles into the app worker's bundle (app-worker-entries.ts, build-app.ts's
// `appWorkerEntry`), and that the bundled app worker runs one from that bundle
// and refuses one it does not carry instead of importing it from disk. The
// iOS desktop is the case that exposed it: an AOT executable runs no code from
// disk, so every worker app (Glyphs, Atlas, …) failed to start.
import { afterAll, expect, test } from "bun:test";
import { rejects } from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { compiledResourcePaths } from "../../compiled-resource-paths.mjs";
import { webWorker } from "../../../../sdk/platform/web-worker.ts";
import { workerService } from "../../../../sdk/platform/host-worker.ts";
import type {
  MainMessage,
  WorkerMessage,
} from "../../../../sdk/gui/internal/app-worker-protocol.ts";
import { spawnAppWorker } from "../../../../sdk/system/apps/internal/worker/app-worker-client.ts";
import type { AppFactoryContext } from "../../../../sdk/system/apps/internal/app-registry-types.ts";
import type { AppVfs } from "../../../../sdk/system/files/internal/vfs-instance.ts";
import { appWorkerEntries, readAppWorkerEntries } from "./app-worker-entries.ts";
import { APP_WORKER, appWorkerEntry } from "./build-app.ts";
import { repository } from "./build.ts";
import { packagedWorkers } from "./module-workers.ts";

const folder = await realpath(await mkdtemp(join(tmpdir(), "yore-app-worker-entries-")));
afterAll(() => rm(folder, { recursive: true, force: true }));

/** The iOS desktop's graph (build-ios-desktop.ts). */
const DESKTOP = ["scripts/native/desktop-ios.ts", "scripts/native/service-worker-factories.ts"];

test("a manifest's worker entry is read with or without .href, through a const or a shorthand", () => {
  const source = [
    'const ENTRY = new URL("./const.ts", import.meta.url).href;',
    'const worker = new URL("./short.ts", import.meta.url).href;',
    'export const a = { label: "A", module: () => import("./a.ts"), worker: new URL("./a.ts", import.meta.url).href };',
    'export const b = { module: () => import("./b.ts"), worker: new URL("./b.ts?v=2", import.meta.url) };',
    'export const c = { module: () => import("./c.ts"), worker: ENTRY };',
    'export const d = { module: () => import("./d.ts"), worker };',
    // Not a manifest (no module thunk): a worker of some other kind.
    "export const e = { worker: someWorker };",
  ].join("\n");
  const reading = readAppWorkerEntries("apps/x/manifest.ts", source, "/repo");
  expect([...reading.entries].sort()).toEqual([
    "apps/x/a.ts",
    "apps/x/b.ts",
    "apps/x/const.ts",
    "apps/x/short.ts",
  ]);
  expect(reading.unreadable).toEqual([]);
});

test("a manifest whose worker entry the build cannot read is named", () => {
  const source = [
    'export const a = { module: () => import("./a.ts"), worker: entryFor("a") };',
    'export const b = { module: () => import("./b.ts"), worker: "/apps/x/b.ts" };',
  ].join("\n");
  const reading = readAppWorkerEntries("apps/x/manifest.ts", source, "/repo");
  expect(reading.entries).toEqual([]);
  expect(reading.unreadable).toEqual([
    'apps/x/manifest.ts:1: worker: entryFor("a")',
    'apps/x/manifest.ts:2: worker: "/apps/x/b.ts"',
  ]);
});

test("a defined Wren bootstrap is carried; a forwarded one is left alone", () => {
  const source = [
    'export const init = { identity: null, wrenBootstrapUrl: new URL("../wren/boot.ts", import.meta.url).href };',
    "export const forwarded = { wrenBootstrapUrl: options.wrenBootstrapUrl ?? init.wrenBootstrapUrl };",
    "export const odd = { wrenBootstrapUrl: new URL(name, import.meta.url).href };",
  ].join("\n");
  const reading = readAppWorkerEntries("shell/boot.ts", source, "/repo");
  expect(reading.entries).toEqual(["wren/boot.ts"]);
  expect(reading.unreadable).toEqual([
    "shell/boot.ts:3: wrenBootstrapUrl: new URL(name, import.meta.url).href",
  ]);
});

test("the iOS desktop carries every app's worker entry, and starts the app worker", () => {
  // Read independently of the graph walk: every app folder's manifest that
  // names a worker entry with the literal form.
  const expected = readdirSync(join(repository, "apps"))
    .flatMap((id) => {
      let source: string;
      try {
        source = readFileSync(join(repository, "apps", id, "manifest.ts"), "utf8");
      } catch {
        return [];
      }
      const match = /\bworker:\s*new URL\("\.\/([^"]+)", import\.meta\.url\)/.exec(source);
      return match ? [`apps/${id}/${match[1] ?? ""}`] : [];
    })
    .sort();
  expect(expected.length).toBeGreaterThan(0);
  expect(expected).toContain("apps/glyphs/index.ts");
  expect(expected).toContain("apps/atlas/index.ts");
  // Scribe, Slide and Wrench (`workerWren`) start their worker with the
  // Wren bindings bootstrap the desktop names (shell/boot-services-full.ts).
  expect(appWorkerEntries(DESKTOP)).toEqual(
    [...expected, "sdk/wren/bootstrap-worker-bindings.ts"].sort(),
  );
  expect(packagedWorkers(DESKTOP).programs).toContain(APP_WORKER);
}, 120_000);

test("the app worker's entry lines bundle every app entry beside the app worker", () => {
  const lines = appWorkerEntry(["apps/glyphs/index.ts"], "/repo").join("\n");
  expect(lines).toContain(`import "/repo/${APP_WORKER}";`);
  expect(lines).toContain('"apps/glyphs/index.ts": () => import("/repo/apps/glyphs/index.ts"),');
});

/** A context for an app that mounts nothing. */
function context(appId: string): AppFactoryContext {
  const never = (): never => {
    throw new Error("the fixture mounts no window");
  };
  return Object.freeze({
    appId,
    windows: Object.freeze({
      mount: never,
      windows: () => [],
      frontmost: () => null,
      show: () => {},
      hide: () => {},
      close: () => Promise.resolve(true),
      onBeforeClose: () => () => {},
    }),
    vfs: Object.freeze({}) as AppVfs,
    catalog: Object.freeze({ list: () => [] }),
    content: Object.freeze({ readText: () => Promise.resolve("") }),
    urls: Object.freeze({
      openHttp: () =>
        Promise.resolve(
          Object.freeze({ disposition: "delegated" as const, target: "external-os" as const }),
        ),
    }),
    lifecycle: Object.freeze({ onSuspend: () => () => {} }),
  });
}

test("the bundled app worker runs an app from its bundle and refuses one it does not carry", async () => {
  const fixture = "scripts/native/scriptc/standalone/fixtures/worker-app.ts";
  const entry = join(folder, "app-worker.entry.ts");
  // The packaged resource root, as each entry's prelude installs it: here
  // the checkout, so a manifest's URL names the same path it would packaged.
  const root = pathToFileURL(`${repository}/`).href;
  await writeFile(
    entry,
    [
      `if (!Reflect.set(globalThis, Symbol.for("yore.packaged.resources"), ${JSON.stringify(root)})) throw new TypeError("root");`,
      ...appWorkerEntry([fixture]),
      "",
    ].join("\n"),
  );
  const build = await Bun.build({
    entrypoints: [entry],
    target: "bun",
    format: "esm",
    outdir: folder,
    naming: "app-worker.mjs",
    plugins: [compiledResourcePaths(repository)],
  });
  if (!build.success) throw new Error(build.logs.map(String).join("\n"));
  expect(build.outputs.length).toBe(1);
  const service = workerService<MainMessage, WorkerMessage>("packaged app");
  const release = service.bind(() =>
    webWorker<MainMessage, WorkerMessage>(
      new Worker(join(folder, "app-worker.mjs"), { type: "module" }),
    ),
  );
  const spawn = (app: string, url: string) =>
    spawnAppWorker(
      {
        app,
        entry: url,
        context: context(app),
        current: () => true,
        apps: {
          quitApp: () => Promise.resolve(),
          killApp: () => {},
          openApp: () => Promise.resolve(),
          isAppWindowVisible: () => false,
        },
        onDeath: () => {},
      },
      () => service.create(),
    );
  try {
    const carried = spawn("carried", new URL(fixture, root).href);
    try {
      await carried.ready;
      const instance = carried.module.create(context("carried")) as { greet(): Promise<string> };
      expect(await instance.greet()).toBe("hello from carried");
    } finally {
      await carried.terminate();
    }
    // On disk, but not in the bundle: the packaged loader never imports it.
    const absent = new URL("sdk/system/apps/internal/worker/app-worker.fixture.ts", root).href;
    const missing = spawn("missing", absent);
    try {
      // The worker's error crosses as its parts: the message the user is
      // shown, and the worker-side stack kept for the log.
      const text = `The app entry ${absent} is not compiled into this app`;
      await rejects(missing.ready, {
        message: text,
        stack: new RegExp(`^Error: ${RegExp.escape(text)}\n`),
      });
    } finally {
      await missing.terminate();
    }
  } finally {
    await release();
  }
}, 180_000);
