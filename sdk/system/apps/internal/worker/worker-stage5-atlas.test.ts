// End-to-end real-Worker tests for Stage 5 (`apps/atlas`):
// - WindowDocument / DocumentKind mounting (DocumentCfg, instanceKey, WindowHistory, WindowRevert)
// - Nested module worker (`route-worker.ts`) via `createModuleWorker` inside the app worker
// - Map Canvas painter-worker bridge (`map-worker.ts` and `ribbon-worker.ts`)
// - Synchronous SAB `vfs.isEjectable`
// - `wrenService` RPCs (`edition`, `find`, `route`, `pins`, `addPin`, `removePin`),
//   `YoreError` code propagation, `AbortSignal` cancellation, and bridged `yore.atlas.route` bus property
// - `openUrl("atlas:route?...")` multi-window open and `window-disposed` cleanup
// - Cross-process Mail preview (`atlas-directions`) mounting with `ribbon-worker.ts` (#2703).

import { expect, test } from "bun:test";
import { RecordingRenderer, type WidgetNode } from "../../../../gui/widget-kernel.ts";
import { Box } from "../../../../gui/internal/widgets/box.ts";
import { Window, windowSystem } from "../../../../gui/internal/widgets/window.ts";
import { UiEnvironment } from "../../../../platform/ui-environment.ts";
import type { KeyboardRegistrationPort } from "../../../../platform/keyboard.ts";
import { themePalette } from "../../../../platform/theme-palette.ts";
import { widgetKernel } from "../../../../gui/internal/widget-kernel-access.ts";
import { memoryWidgetState } from "../../../../gui/internal/host-services.ts";
import { providePainterWorkers } from "../../../../gui/internal/painter-workers.ts";
import { bindTestStorage } from "../../../../platform/storage-test-fixture.ts";
import { bindClipboardHost } from "../../../../platform/clipboard.ts";
import { bindLifecycleHost } from "../../../../platform/lifecycle.ts";
import { YoreError } from "../../../../std/errors.ts";
import { property as busProperty } from "../../../bus.ts";
import { bindAppRuntime } from "../../../apps.ts";
import { bindFileSystem, type FileSystemHost } from "../../../files/internal/files-binding.ts";
import { mountMainPreview } from "../../../mail/previews.ts";
import { setUrlsWorkerTransport } from "../../../urls/internal/transport.ts";
import {
  getWindowHistory,
  getWindowRevert,
} from "../../../windows/internal/window-policy-state.ts";
import type { AppRuntime } from "../app-runtime.ts";
import type { AppFactoryContext, AppWindowContext } from "../app-registry-types.ts";
import type { WindowManifest } from "../../../windows/internal/window-mount-contract.ts";
import type { WorkerAppMeta } from "../../../../gui/internal/app-worker-protocol.ts";
import type { DocumentCfg } from "../../../documents/model.ts";
import { spawnAppWorker, type AppWorkerOptions } from "./app-worker-client.ts";
import { registerDesktopWorkerServiceHandlers } from "./worker-service-handlers.ts";
import { required } from "../../../../std/testing/required.ts";
import {
  vfsAppDataFolder,
  vfsAppDataRoot,
  vfsFolder,
} from "../../../files/internal/vfs-folders.ts";
import type {
  AtlasPin,
  AtlasPlace,
  AtlasRoute,
  AtlasRouteOptions,
} from "../../../../../apps/atlas/wren.ts";
import { directionsMailBody } from "../../../../../apps/atlas/share-out.ts";
import { routeLink } from "../../../../../apps/atlas/links.ts";

const ATLAS_ENTRY = new URL("../../../../../apps/atlas/index.ts", import.meta.url).href;

interface AtlasWrenServiceProxy {
  edition(): Promise<string>;
  find(query: string, signal?: AbortSignal): Promise<AtlasPlace[]>;
  route(
    stops: readonly string[],
    options?: AtlasRouteOptions,
    signal?: AbortSignal,
  ): Promise<AtlasRoute>;
  pins(): Promise<AtlasPin[]>;
  addPin(lon: number, lat: number, label: string): Promise<AtlasPin>;
  removePin(id: string): Promise<void>;
}

async function until(
  condition: () => boolean | Promise<boolean>,
  ms = 20_000,
  label = "condition",
): Promise<void> {
  const started = Date.now();
  while (!(await condition())) {
    if (Date.now() - started > ms) throw new Error(`${label} not met in time`);
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

function find(node: WidgetNode, pred: (node: WidgetNode) => boolean): WidgetNode | null {
  if (pred(node)) return node;
  for (const child of node.childNodes) {
    const found = find(child, pred);
    if (found) return found;
  }
  return null;
}

function textOf(node: WidgetNode): string {
  const parts: string[] = [];
  const walk = (n: WidgetNode): void => {
    const content = widgetKernel(n).state.content;
    if (typeof content.text === "string" && content.text) parts.push(content.text);
    const runs = (content as { readonly runs?: ReadonlyArray<{ readonly text?: unknown }> }).runs;
    if (runs) {
      for (const run of runs) {
        if (typeof run.text === "string" && run.text) parts.push(run.text);
      }
    }
    for (const child of n.childNodes) walk(child);
  };
  walk(node);
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

interface FakeVfsEntry {
  id: string;
  path: string;
  name: string;
  type: string;
  body?: unknown;
  creator?: string;
  modifiedAt: number;
}

class MemoryVfs {
  readonly entries = new Map<string, FakeVfsEntry>();
  readonly byId = new Map<string, FakeVfsEntry>();
  readonly ejectable = new Set<string>();
  readonly watchers = new Set<{ path: string; fn: (event: unknown) => void }>();
  #nextId = 1;

  ensureDir(path: string): void {
    const parts = path.split("/").filter(Boolean);
    let cur = "";
    for (const part of parts) {
      cur += `/${part}`;
      if (!this.entries.has(cur)) {
        const entry: FakeVfsEntry = {
          id: `id-${String(this.#nextId++)}`,
          path: cur,
          name: part,
          type: "folder",
          modifiedAt: Date.now(),
        };
        this.entries.set(cur, entry);
        this.byId.set(entry.id, entry);
      }
    }
  }

  writeRecord(path: string, record: Record<string, unknown>): FakeVfsEntry {
    const parent = path.slice(0, path.lastIndexOf("/")) || "/";
    if (parent !== "/") this.ensureDir(parent);
    const prev = this.entries.get(path);
    const id = prev?.id ?? `id-${String(this.#nextId++)}`;
    const entry: FakeVfsEntry = {
      id,
      path,
      name: path.slice(path.lastIndexOf("/") + 1),
      type: typeof record.type === "string" ? record.type : (prev?.type ?? "file"),
      body: "body" in record ? record.body : prev?.body,
      creator: typeof record.creator === "string" ? record.creator : prev?.creator,
      modifiedAt: Date.now(),
    };
    this.entries.set(path, entry);
    this.byId.set(id, entry);
    return entry;
  }

  asAppVfs() {
    return {
      folder: (name: Parameters<typeof vfsFolder>[0]) => vfsFolder(name),
      appDataFolder: (id: string) => vfsAppDataFolder(id),
      appDataRoot: () => vfsAppDataRoot(),
      isWritablePath: (path: string) =>
        path === "/Home" || path.startsWith("/Home/") || path.startsWith("/Trash/"),
      isSharedPath: () => false,
      isEjectable: (path: string) => this.ejectable.has(path),
      stat: (path: string) => {
        const entry = this.entries.get(path);
        return Promise.resolve(entry ? { ...entry } : null);
      },
      list: (path: string) => {
        const prefix = path.endsWith("/") ? path : `${path}/`;
        const out: FakeVfsEntry[] = [];
        for (const entry of this.entries.values()) {
          if (!entry.path.startsWith(prefix)) continue;
          const rest = entry.path.slice(prefix.length);
          if (rest && !rest.includes("/")) out.push({ ...entry });
        }
        return Promise.resolve(out);
      },
      read: (path: string) => {
        const entry = this.entries.get(path);
        if (!entry) return Promise.reject(new Error(`ENOENT: ${path}`));
        return Promise.resolve({ ...entry });
      },
      readById: (id: string) => {
        const entry = this.byId.get(id);
        if (!entry) return Promise.reject(new Error(`ENOENT: ${id}`));
        return Promise.resolve({ ...entry });
      },
      readBlob: (path: string) => {
        const entry = this.entries.get(path);
        if (!entry) return Promise.reject(new Error(`ENOENT: ${path}`));
        const text = typeof entry.body === "string" ? entry.body : JSON.stringify(entry.body ?? {});
        return Promise.resolve(new Blob([text]));
      },
      readURL: (path: string) => Promise.resolve(`blob:test:${path}`),
      write: (path: string, record: Record<string, unknown>) => {
        const entry = this.writeRecord(path, record);
        return Promise.resolve({ ...entry });
      },
      writeById: (id: string, record: Record<string, unknown>) => {
        const prev = this.byId.get(id);
        if (!prev) return Promise.reject(new Error(`ENOENT: ${id}`));
        const entry = this.writeRecord(prev.path, record);
        return Promise.resolve({ ...entry });
      },
      pathFor: (id: string) => Promise.resolve(this.byId.get(id)?.path ?? null),
      mkdir: (path: string) => {
        this.ensureDir(path);
        return Promise.resolve();
      },
      move: (from: string, to: string) => {
        const entry = this.entries.get(from);
        const code = !entry ? "ENOENT" : this.entries.has(to) ? "EEXIST" : null;
        if (!entry || code)
          return Promise.reject(Object.assign(new Error(`${String(code)}: ${to}`), { code }));
        const moved = { ...entry, path: to, name: to.slice(to.lastIndexOf("/") + 1) };
        this.entries.delete(from);
        this.entries.set(to, moved);
        this.byId.set(moved.id, moved);
        return Promise.resolve({ ...moved });
      },
      remove: (path: string) => {
        const entry = this.entries.get(path);
        if (entry) {
          this.entries.delete(path);
          this.byId.delete(entry.id);
        }
        return Promise.resolve();
      },
      moveToTrash: (path: string) => {
        const entry = this.entries.get(path);
        if (entry) {
          this.entries.delete(path);
          this.byId.delete(entry.id);
        }
        return Promise.resolve();
      },
      listVersionsById: () => Promise.resolve([]),
      watch: (path: string, fn: (event: unknown) => void) => {
        const sub = { path, fn };
        this.watchers.add(sub);
        return {
          cancel: () => {
            this.watchers.delete(sub);
          },
        };
      },
    };
  }
}

function createTestDesktop(appId: string, vfs: MemoryVfs) {
  const renderer = new RecordingRenderer();
  const keyboard: KeyboardRegistrationPort = {
    push: () => () => {},
    pushRoute: () => () => {},
  };
  const env = new UiEnvironment(
    {
      geometry: { read: () => ({ width: 1280, height: 800, scale: 1 }), subscribe: () => () => {} },
      preferences: {
        read: () => ({
          palette: themePalette("light"),
          colorScheme: "light",
          reducedMotion: false,
        }),
        subscribe: () => () => {},
      },
      scheduler: {
        now: () => performance.now(),
        microtask: (cb) => {
          let active = true;
          queueMicrotask(() => {
            if (active) cb();
          });
          return () => {
            active = false;
          };
        },
        frame: (cb) => {
          const timer = setTimeout(() => {
            cb(performance.now());
          }, 8);
          return () => {
            clearTimeout(timer);
          };
        },
        delay: (ms, cb) => {
          const timer = setTimeout(cb, ms);
          return () => {
            clearTimeout(timer);
          };
        },
      },
      keyboard,
      assets: { read: () => Promise.reject(new Error("No recording host assets")) },
      fonts: { ready: () => Promise.resolve() },
      links: { open: () => {} },
    },
    (root, owner) => {
      const mounted = widgetKernel(root).mount(renderer, "overlay", owner, {
        widgetState: memoryWidgetState(),
      });
      return {
        flush: () => {
          mounted.flush();
        },
        unmount: () => {
          mounted.unmount();
        },
        dispose: () => {
          mounted.unmount();
        },
      };
    },
  );
  const windows: Window[] = [];
  const docCfgs = new Map<Window, DocumentCfg>();
  const mounts = new Map<Window, ReturnType<Window["mount"]>>();
  let front: Window | null = null;
  const windowContext: AppWindowContext = {
    mount: async (manifest: WindowManifest) => {
      const win = new Window({
        frame: {
          name: manifest.title,
          label: manifest.label,
          noResize: manifest.noResize,
          noMaximize: manifest.noMaximize,
          noMinimize: manifest.noMinimize,
          noClose: manifest.noClose,
          utility: manifest.utility,
          compact: manifest.compact,
          minimized: manifest.minimized,
        },
      });
      const mounted = widgetKernel(win).mount(
        renderer,
        `${appId}-${String(windows.length + 1)}`,
        env,
        { widgetState: memoryWidgetState() },
      );
      windowSystem(win).configure({
        app: manifest.app,
        ...(manifest.instanceKey !== undefined ? { instanceKey: manifest.instanceKey } : {}),
      });
      if (manifest.document && "app" in manifest.document) {
        docCfgs.set(win, manifest.document);
      }
      windows.push(win);
      mounts.set(win, mounted);
      windowSystem(win).applyFrameState({ visible: false, active: false, minimized: false });
      win.own(() => {
        const idx = windows.indexOf(win);
        if (idx >= 0) windows.splice(idx, 1);
        mounts.delete(win);
        docCfgs.delete(win);
        if (front === win) front = windows.at(-1) ?? null;
      });
      await manifest.setup?.(win);
      mounted.flush();
      return win;
    },
    windows: () => [...windows],
    frontmost: () => front,
    show: (win) => {
      if (front && front !== win && front.lifecycle === "mounted") {
        windowSystem(front).applyFrameState({ active: false });
      }
      front = win;
      windowSystem(win).applyFrameState({ visible: true, active: true, minimized: false });
    },
    hide: (win) => {
      windowSystem(win).applyFrameState({ visible: false, active: false });
    },
    close: (win) => {
      win.dispose();
      return Promise.resolve(true);
    },
    onBeforeClose: () => () => {},
  };
  const appsCatalog: readonly WorkerAppMeta[] = [
    { id: "atlas", label: "Atlas", kind: "app", mailKinds: ["atlas-directions"], dynamic: false },
    { id: "mail", label: "Mail", kind: "app", dynamic: false },
    { id: "calendar", label: "Calendar", kind: "app", dynamic: false },
  ];
  const context: AppFactoryContext = {
    appId,
    program: {
      title: appId,
      path: "",
      app: appId,
      end: () => {},
    } as unknown as AppFactoryContext["program"],
    windows: windowContext,
    vfs: vfs.asAppVfs() as unknown as AppFactoryContext["vfs"],
    catalog: { list: () => [] },
    content: { readText: () => Promise.resolve("") },
    urls: { openHttp: () => Promise.resolve(false) },
    lifecycle: { onSuspend: () => () => {} },
  };
  return {
    env,
    renderer,
    context,
    windows,
    docCfgs,
    mounts,
    appsCatalog,
    pressWidget: (node: WidgetNode) => {
      renderer.emit({
        type: "press",
        id: node.id,
        pointerId: 1,
        button: 0,
        clickCount: 1,
        x: 10,
        y: 10,
        bounds: { left: 0, top: 0, width: 80, height: 24, right: 80, bottom: 24 },
        modifiers: { alt: false, ctrl: false, meta: false, shift: false },
      });
    },
    dispose: () => {
      for (const win of windows.slice()) win.dispose();
      env.dispose();
    },
  };
}

test("Stage 5: apps/atlas runs in a real worker with nested route-worker, DocumentKind, wrenService, and Mail preview", async () => {
  const local = new Map<string, string>();
  const unbindStorage = bindTestStorage(local);
  const unbindClipboard = bindClipboardHost({
    readText: () => Promise.resolve(null),
    readRich: () => Promise.resolve(null),
    writeText: () => Promise.resolve(true),
    writeTextOrThrow: () => Promise.resolve(),
    writeRich: () => Promise.resolve(true),
    readImage: () => Promise.resolve(null),
    writeImage: () => Promise.resolve(true),
    readData: () => Promise.resolve(null),
    writeData: () => Promise.resolve(true),
  });
  const unbindLifecycle = bindLifecycleHost({
    onUnhandledRejection: () => () => {},
    isPageHidden: () => false,
    onPageHide: () => () => {},
    onVisibilityChange: () => () => {},
  });
  const spawnedPainters: Array<{ url: string; messages: unknown[] }> = [];
  providePainterWorkers((url) => {
    const rec = { url: String(url), messages: [] as unknown[] };
    spawnedPainters.push(rec);
    return {
      thread: {
        attach: (_transfer, _size, _appearance, events) => {
          queueMicrotask(() => {
            events.idle();
          });
          return 1;
        },
        resize: () => {},
        picture: () => {},
        appearance: () => {},
        detach: () => {},
        frame: () => {},
      },
      post: (data) => {
        rec.messages.push(data);
      },
      onMessage: () => () => {},
      onError: () => () => {},
      terminate: () => {},
    };
  });
  const vfs = new MemoryVfs();
  const unbindFs = bindFileSystem(vfs.asAppVfs() as unknown as FileSystemHost);
  const desktop = createTestDesktop("atlas", vfs);
  const unbindRuntime = bindAppRuntime({
    APPS: { atlas: { label: "Atlas", kind: "app", mailKinds: ["atlas-directions"] } },
  } as unknown as AppRuntime);
  const dispatchedUrls: string[] = [];
  const unbindUrls = setUrlsWorkerTransport({
    dispatchUrl: (raw) => {
      dispatchedUrls.push(raw);
      return Promise.resolve(true);
    },
    openWebUrl: () => Promise.reject(new Error("unexpected openWebUrl")),
    openLinkUrl: () => Promise.reject(new Error("unexpected openLinkUrl")),
  });
  const unregisterDesktop = registerDesktopWorkerServiceHandlers({
    "packages.list": () => [],
    "packages.ensureDisc": () => Promise.reject(new Error("unexpected ensureDisc")),
    "urls.dispatchUrl": (raw) => {
      dispatchedUrls.push(String(raw));
      return true;
    },
  });

  const shownRouteProp = busProperty<AtlasRoute | null>("yore.atlas.route", null);
  shownRouteProp.set(null);

  const workerOptions: AppWorkerOptions = {
    app: "atlas",
    entry: ATLAS_ENTRY,
    context: desktop.context,
    appsCatalog: desktop.appsCatalog,
    current: () => true,
    apps: {
      quitApp: () => Promise.resolve(),
      killApp: () => {},
      openApp: () => Promise.resolve(),
      isAppWindowVisible: () => desktop.windows.length > 0,
    },
    onDeath: (error) => {
      throw error;
    },
  };
  const handle = spawnAppWorker(workerOptions);

  try {
    await handle.ready;
    const instance = required(handle.module.create?.(desktop.context), "atlas proxy instance");
    const wrenService = required(
      instance.wrenService as AtlasWrenServiceProxy | undefined,
      "atlas wrenService proxy",
    );

    // 1. Launch Atlas: WindowDocument mounts with DocumentCfg, instanceKey, history & revert.
    await instance.show();
    await until(() => desktop.windows.length === 1, 15_000, "atlas window mounted");
    const win1 = required(desktop.windows[0], "atlas window 1");
    expect(desktop.docCfgs.get(win1)?.type).toBe("trip");
    expect(windowSystem(win1).instanceKey()).toBeTruthy();

    await until(
      () =>
        win1.command("atlas.zoom-in") !== null &&
        win1.command("atlas.print") !== null &&
        win1.command("document.share") !== null,
      10_000,
      "atlas window commands mirrored",
    );
    await until(
      () => getWindowHistory(win1) !== null && getWindowRevert(win1) !== null,
      10_000,
      "atlas WindowDocument history and revert mirrored",
    );
    await until(
      () => spawnedPainters.some((p) => p.url.endsWith("/map-worker.ts")),
      10_000,
      "map painter worker spawned",
    );

    // 2. wrenService over the real worker boundary (exercises nested route-worker.ts!).
    expect(await wrenService.edition()).toBe("base");
    const found = await wrenService.find("Denver");
    expect(found.some((place) => place.name === "Denver" && place.kind === "city")).toBe(true);

    const planned = await wrenService.route(["Denver, CO", "Cheyenne, WY"]);
    expect(planned.edition).toBe("base");
    expect(planned.miles).toBeGreaterThan(80);
    expect(planned.miles).toBeLessThan(130);
    expect(planned.steps.length).toBeGreaterThanOrEqual(2);

    // Pushpins through wrenService mutate the trip and update WindowHistory!
    expect(await wrenService.pins()).toEqual([]);
    const pin = await wrenService.addPin(-104.99, 39.74, "Union Station");
    expect(pin.label).toBe("Union Station");
    expect((await wrenService.pins()).map((p) => p.id)).toEqual([pin.id]);
    await until(
      () => getWindowHistory(win1)?.canUndo() === true,
      10_000,
      "WindowHistory canUndo mirrored after addPin",
    );
    await wrenService.removePin(pin.id);
    expect(await wrenService.pins()).toEqual([]);

    // YoreError codes and AbortSignal cancellation cross cleanly!
    const missingErr = await wrenService.removePin("no-such-pin").catch((e: unknown) => e);
    expect(missingErr).toBeInstanceOf(YoreError);
    expect((missingErr as YoreError).code).toBe("NOT_FOUND");

    const aborted = new AbortController();
    aborted.abort();
    const cancelErr = await wrenService.find("Denver", aborted.signal).catch((e: unknown) => e);
    expect(cancelErr).toBeInstanceOf(YoreError);
    expect((cancelErr as YoreError).code).toBe("CANCELLED");

    // 3. openUrl("atlas:route?...") opens a second window and publishes shownRoute on the bus.
    const openedLink = await instance.openUrl?.("atlas:route?from=Denver,+CO&to=Cheyenne,+WY");
    expect(openedLink).toBe(true);
    await until(() => desktop.windows.length === 2, 15_000, "second atlas window opened");
    await until(
      () => (shownRouteProp.get()?.miles ?? 0) > 80,
      15_000,
      "yore.atlas.route bus property published from worker",
    );

    // Closing window 2 disposes its worker-side mirror without disturbing window 1.
    const win2 = required(desktop.windows[1], "atlas window 2");
    win2.dispose();
    await until(() => desktop.windows.length === 1, 10_000, "window 2 disposed");
    expect(await wrenService.edition()).toBe("base");

    // 4. Cross-process Mail preview ("atlas-directions") renders ribbon + Open in Atlas button.
    const registerMailPreviews = (instance as { registerMailPreviews?: () => Promise<void> })
      .registerMailPreviews;
    expect(typeof registerMailPreviews).toBe("function");
    await registerMailPreviews?.();

    const hostSlot = new Box();
    const hostMount = widgetKernel(hostSlot).mount(
      desktop.renderer,
      "mail-preview-host",
      desktop.env,
      { widgetState: memoryWidgetState() },
    );
    const mailBody = directionsMailBody({
      title: "Directions: Denver, CO → Cheyenne, WY",
      summary: ["101 mi · 1 h 35 m est.", "Arrive Tue 9:35 AM · 1 day", "4.0 gal"],
      stops: ["Denver, CO", "Cheyenne, WY"],
      steps: [],
      legs: [0],
      roundTrip: false,
      link: required(
        routeLink([
          { kind: "query", query: "Denver, CO" },
          { kind: "query", query: "Cheyenne, WY" },
        ]),
        "canonical routeLink",
      ),
    });
    const unmountPreview = mountMainPreview(hostSlot, "atlas-directions", { body: mailBody });
    expect(unmountPreview).not.toBeNull();
    await until(
      () => textOf(hostSlot).includes("Denver, CO") && textOf(hostSlot).includes("Open in Atlas"),
      10_000,
      "atlas-directions mail preview mounted",
    );
    await until(
      () => spawnedPainters.some((p) => p.url.endsWith("/ribbon-worker.ts")),
      10_000,
      "ribbon painter worker spawned for mail preview",
    );
    const openBtn = required(
      find(hostSlot, (n) => n.kind === "button" && textOf(n).includes("Open in Atlas")),
      "Open in Atlas button in mail preview",
    );
    hostMount.flush();
    desktop.pressWidget(openBtn);
    await until(
      () => dispatchedUrls.some((u) => u.startsWith("atlas:route?")),
      10_000,
      "Open in Atlas button dispatched route link",
    );
    unmountPreview?.();
    hostMount.unmount();

    // 5. Clean teardown.
    await instance.onQuit?.();
  } finally {
    await handle.terminate();
    unregisterDesktop();
    unbindUrls();
    unbindRuntime();
    desktop.dispose();
    unbindFs();
    providePainterWorkers(null);
    unbindLifecycle();
    unbindClipboard();
    unbindStorage();
  }
}, 60_000);
