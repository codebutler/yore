import { fileURLToPath } from "node:url";
// Each platform root, booted with fakes, binds exactly what the registry's
// `owner` column says it does.

import { expect, test, spyOn } from "bun:test";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { SEAMS, recordSeamBindings, type Platform, type SeamName } from "./seams.ts";
import { bindLinuxAppSeams } from "./linux-app/root.ts";
import { xdgFolders } from "../../sdk/platform/native/linux/xdg.ts";
import { bindMacosAppPlatform, bindStandaloneAppPlatform } from "./macos-app/bindings.ts";
import { bindIosAppPlatform } from "./ios-app/bindings.ts";
import type { StandalonePlatform } from "./unavailable.ts";
import { startPackagedSession } from "./macos-app/session.ts";
import type { SingleAppBinding } from "./macos-app/runtime.ts";
import { openSharedYoreStore } from "./macos-app/shared-store.ts";
import { bunSqliteFileHost } from "../../sdk/system/files/internal/backends/bun-sqlite-host.ts";
import { createAppearancePreferences } from "../../sdk/system/appearance/internal/preferences.ts";
import { createDesktopRuntime } from "../desktop-runtime.ts";
import { testHostPlatform } from "../test-host-platform.ts";
import { recordingWindowEnvironment } from "../../sdk/gui/test-environment.ts";
import { widgetKernel } from "../../sdk/gui/internal/widget-kernel-access.ts";
import { UiEnvironment } from "../../sdk/platform/ui-environment.ts";
import { createNativeVfs } from "../../sdk/system/apps/internal/native-app-vfs.ts";
import { createRealFileSystem } from "../../sdk/system/files/internal/real-file-system.ts";
import { bunRealFileOperations } from "../../sdk/platform/native/real-files.ts";
import { realFileOperations } from "../../sdk/platform/real-files.ts";
import { applicationVfs } from "../../sdk/system/files/internal/vfs-instance.ts";
import { bindFilePanelHost } from "../../sdk/platform/file-panels.ts";
import { yoreFilePanelHost } from "../../sdk/system/dialog/internal/file-picker.ts";
import { onWindowResize } from "../../sdk/platform/display.ts";
import { mountBootCurtain } from "../../sdk/platform/boot-presentation.ts";
import { networkHost } from "../../sdk/platform/network-host.ts";
import { serviceStorageHost } from "../../sdk/platform/service-storage-host.ts";
import { createAudioOutput, type AudioDriver } from "../../sdk/platform/native/audio/output.ts";
import { webDocumentHost } from "../../sdk/platform/web-document-host.ts";
import { writeLocalStorage } from "../../sdk/platform/storage.ts";
import {
  announceAlert,
  TALKING_ALERTS_KEY,
} from "../../sdk/system/dialog/internal/alert-announcer.ts";
import { createNativeStorage } from "../../scripts/native/storage.ts";
import { writeAppPackage } from "../../scripts/native/scriptc/standalone/build-app.ts";
import { repository } from "../../scripts/native/scriptc/standalone/build.ts";
import type { AppPackage } from "../../scripts/native/scriptc/standalone/package.ts";
import {
  loadBindings,
  packageRows,
  SERVICE_BINDINGS,
} from "../../scripts/native/scriptc/standalone/service-bindings.ts";
import { inspectImportGraph } from "../../scripts/renderer/import-graph.mjs";
import init from "../../vendor/canvaskit/canvaskit.cjs";
import { measureImage } from "../../sdk/platform/canvas.ts";
import { pngDataUrlFromRgba } from "../../sdk/platform/pixels-png.ts";

const ROOT = resolve(import.meta.dir, "../..");

/** The message a call fails with, thrown or rejected; null when it succeeds. */
async function failure(call: () => unknown): Promise<string | null> {
  try {
    await call();
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** What a root binds itself: everything it provides, less what YoreOS's host
 *  adapters bind, plus the unavailable seams it stubs. */
function expectedRootBindings(platform: Platform): SeamName[] {
  return SEAMS.filter((entry) => {
    const owner = entry.owner[platform];
    if (platform === "yoreos" && "adapters" in entry) return false;
    // The test realm's own (scripts/test-preload.js): the binding stands back.
    if (entry.seam === "bindWasmHost") return false;
    // Only the standalone roots stub what they do not provide.
    if (owner === "unavailable") return platform !== "yoreos" && !("unbound" in entry);
    return true;
  })
    .map((entry) => entry.seam)
    .sort();
}

async function desktopFixture() {
  const directory = await mkdtemp(join(tmpdir(), "yore-seams-"));
  const vfs = createNativeVfs({ rootDirectory: directory, catalog: {} });
  await vfs.init();
  const host = recordingWindowEnvironment();
  return {
    options: {
      environment: host.environment,
      vfs: applicationVfs(vfs),
      onSuspend: () => () => {},
      platform: testHostPlatform().platform,
    },
    async dispose() {
      host.environment.dispose();
      await vfs.dispose();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

test("the YoreOS root binds exactly the seams it owns that no host adapter binds", async () => {
  const f = await desktopFixture();
  const recording = recordSeamBindings();
  try {
    const owner = await createDesktopRuntime(f.options);
    await owner.dispose();
  } finally {
    recording.stop();
    await f.dispose();
  }
  expect(recording.seams().sort()).toEqual(expectedRootBindings("yoreos"));
});

test("a seam a host already bound makes the root refuse to boot", async () => {
  const f = await desktopFixture();
  const release = bindFilePanelHost(yoreFilePanelHost);
  try {
    expect(await failure(() => createDesktopRuntime(f.options))).toBe(
      "File panels are already bound",
    );
  } finally {
    release();
    await f.dispose();
  }
});

/** An audio driver with no device: streams take what is put and hold it. */
function silentAudioDriver(): AudioDriver {
  let next = 0;
  const queued = new Map<number, number>();
  return {
    ensure() {},
    renew() {},
    open() {
      queued.set(++next, 0);
      return next;
    },
    format() {},
    put(id, data) {
      queued.set(id, (queued.get(id) ?? 0) + data.byteLength);
    },
    queued: (id) => queued.get(id) ?? 0,
    gain() {},
    readGain: () => 1,
    flush() {},
    close(id) {
      queued.delete(id);
    },
    dispose() {},
  };
}

/** Runs what follows in the login session `session` says, or in none; gives what
 *  puts the test's own back. */
function inSession(session: { readonly runtime?: string } = {}): () => void {
  const names = ["XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"] as const;
  const before = names.map((name) => process.env[name]);
  const set = (name: string, value: string | undefined) => {
    if (value === undefined) Reflect.deleteProperty(process.env, name);
    else process.env[name] = value;
  };
  set("XDG_RUNTIME_DIR", session.runtime);
  set("DBUS_SESSION_BUS_ADDRESS", undefined);
  return () => {
    names.forEach((name, i) => {
      set(name, before[i]);
    });
  };
}

/** Binds a standalone root as its launcher does (iOS reads its screen from
 *  the window; these fakes give it a phone's). */
function bindStandaloneRoot(
  platform: StandalonePlatform,
  ...args: Parameters<typeof bindMacosAppPlatform>
): () => void | Promise<void> {
  if (platform === "macos-app") return bindMacosAppPlatform(...args);
  // run.ts binds the Linux app's: the shared ones, named for it, then its own.
  if (platform === "linux-app") {
    const releases = [
      bindStandaloneAppPlatform("linux-app", ...args),
      bindLinuxAppSeams({
        records: tmpdir(),
        folders: xdgFolders({}, tmpdir()),
        rtc: "libyore-rtc.so",
        app: { id: "demo", name: "Demo" },
        programs() {},
        popupRoom() {},
      }),
    ];
    return async () => {
      for (const release of releases.reverse()) await release();
    };
  }
  return bindIosAppPlatform(...args, () => ({ width: 402, height: 874 }));
}

const STANDALONE_ROOTS: ReadonlyArray<{
  platform: StandalonePlatform;
  name: string;
  message: RegExp;
}> = [
  { platform: "macos-app", name: "macOS", message: / is not available in a standalone app$/ },
  { platform: "ios-app", name: "iOS", message: / is not available in the iOS app$/ },
  {
    platform: "linux-app",
    name: "Linux",
    message: / is not available in a standalone Linux app$/,
  },
];

for (const { platform, name } of STANDALONE_ROOTS)
  test(`the ${name} app root binds what it provides and stubs what it does not`, async () => {
    const profile = await mkdtemp(join(tmpdir(), "yore-seams-macos-"));
    const path = join(profile, "package.ts");
    await writeAppPackage("glyphs", path);
    const { appPackage } = (await import(pathToFileURL(path).href)) as { appPackage: AppPackage };
    const home = join(profile, "home");
    await mkdir(join(home, "Documents"), { recursive: true });
    await mkdir(join(profile, "run"));
    const ops = {
      ...bunRealFileOperations(() => Promise.resolve(null)),
      homeDirectory: () => home,
    };
    const storage = createNativeStorage(profile);
    const screen = recordingWindowEnvironment(800, 600);
    const environment = new UiEnvironment(
      {
        ...screen.environment.services,
        assets: { read: async (p) => new Uint8Array(await readFile(resolve(repository, p))) },
      },
      (widget, owner, options) =>
        widgetKernel(widget).mount(screen.renderer, "recording", owner, options),
    );
    const timer = setInterval(() => {
      screen.scheduler.advance(16);
    }, 16);
    const recording = recordSeamBindings();
    // A sound output over no device: what the sound bindings play through.
    const output = createAudioOutput(silentAudioDriver());
    const shared = openSharedYoreStore(join(profile, "shared"), bunSqliteFileHost);
    // Folders are shared for whoever is logged in.
    const leaveSession = inSession({ runtime: join(profile, "run") });
    const release = bindStandaloneRoot(platform, storage, ops, shared.identity);
    try {
      const files = createRealFileSystem({
        ops: realFileOperations(),
        appDataRoot: join(profile, "support"),
        closed: { yore: [] },
      });
      const kit = await init({
        locateFile: (name) =>
          fileURLToPath(new URL(`../../vendor/canvaskit/${name}`, import.meta.url)),
      });
      // Every optional binding: a seam the macOS app binds only for an app
      // that reaches it is bound here, as the `owner` column says it can be.
      const session = await startPackagedSession(appPackage, files, {
        platformName: platform,
        environment,
        kit,
        platform: testHostPlatform({ isApple: true }).platform,
        onSuspend: () => () => {},
        // The iOS presentation reports its window's input (presentIosPackage).
        ...(platform === "ios-app" ? { input: () => () => {} } : {}),
        preferences: createAppearancePreferences(storage, { dark: false, reducedMotion: false }),
        // As the Bun build gives them: with its native library.
        bindings: (
          await loadBindings(
            packageRows(SERVICE_BINDINGS, {
              kind: "manifest",
              bun: true,
              linux: platform === "linux-app",
            }),
          )
        ).map(
          (bind): SingleAppBinding =>
            (host) =>
              bind({ ...host, ffiLibrary: join(profile, "libyore-skia.dylib") }),
        ),
        clipboard: {
          readText: () => Promise.resolve(null),
          writeText: () => Promise.resolve(false),
          readImage: () => Promise.resolve(null),
          writeImage: () => Promise.resolve(false),
        },
        audio: () => output,
      });
      // A picture placed in a document is as large as it is.
      const picture = pngDataUrlFromRgba(3, 2, new Uint8ClampedArray(24));
      expect(await measureImage(picture)).toEqual({ width: 3, height: 2 });
      // A program hears of the display through its app's own environment.
      const heard = spyOn(environment.services.geometry, "subscribe");
      const listener = () => {};
      onWindowResize(listener)();
      expect(heard).toHaveBeenCalledWith(listener);
      heard.mockRestore();
      await session.dispose();
    } finally {
      recording.stop();
      await release();
      leaveSession();
      output.dispose();
      shared.dispose();
      clearInterval(timer);
      environment.dispose();
      screen.environment.dispose();
      storage.dispose();
      await rm(profile, { recursive: true, force: true });
    }
    expect(recording.seams().sort()).toEqual(expectedRootBindings(platform));
  }, 30_000);

// Each seam the standalone apps stub, reached the way a program reaches it.
const STUBBED: Partial<Record<SeamName, ReadonlyArray<() => unknown>>> = {
  bindBootPresentation: [() => mountBootCurtain()],
  bindNetworkHost: [() => networkHost().read()],
  bindServiceStorageHost: [
    () => serviceStorageHost().transaction("web", [], "readonly", () => Promise.resolve(null)),
  ],
  // An alert with Talking Alerts on (with them off the announcer is not asked).
  bindAlertAnnouncer: [
    () => {
      writeLocalStorage(TALKING_ALERTS_KEY, JSON.stringify({ textOn: true }));
      announceAlert("Disk full.", Promise.resolve(), undefined);
    },
  ],
  bindWebDocumentHost: [() => webDocumentHost().prepare("")],
};

for (const { platform, name, message } of STANDALONE_ROOTS)
  test(`every seam the ${name} app stubs throws the unavailable error when reached`, async () => {
    const stubbed = SEAMS.filter(
      (entry) => entry.owner[platform] === "unavailable" && !("unbound" in entry),
    ).map((entry) => entry.seam);
    // Every stub is reached below, and no probe is left for a seam a root
    // now provides on every platform.
    expect(stubbed.filter((seam) => !STUBBED[seam])).toEqual([]);
    const profile = await mkdtemp(join(tmpdir(), "yore-seams-stubs-"));
    const storage = createNativeStorage(profile);
    const shared = openSharedYoreStore(join(profile, "shared"), bunSqliteFileHost);
    // A Linux app starts where there is no session and no bus of one, too.
    const leaveSession = inSession();
    const release = bindStandaloneRoot(
      platform,
      storage,
      bunRealFileOperations(() => Promise.resolve(null)),
      shared.identity,
    );
    try {
      for (const seam of stubbed) {
        const reaches = STUBBED[seam];
        if (!reaches) throw new Error(`no probe for ${seam}`);
        for (const reach of reaches) {
          expect(await failure(reach)).toMatch(message);
        }
      }
    } finally {
      await release();
      leaveSession();
      shared.dispose();
      storage.dispose();
      await rm(profile, { recursive: true, force: true });
    }
  });

test("the browser entry's import graph never reaches a standalone app root", () => {
  const graph = inspectImportGraph({
    root: ROOT,
    entries: ["shell/main.ts"],
    forbidden: (name: string) =>
      ["macos-app", "ios-app", "linux-app"].some((each) =>
        name.startsWith(`shell/platforms/${each}/`),
      ),
    // Vendored code never imports the shell; its own graph is not ours to walk.
    trusted: (name: string) => name.startsWith("vendor/") || name.startsWith("node_modules/"),
  });
  expect(graph.files).toContain("shell/platforms/yoreos.ts");
  expect(graph.failures.filter((failure) => failure.includes("forbidden dependency"))).toEqual([]);
});
