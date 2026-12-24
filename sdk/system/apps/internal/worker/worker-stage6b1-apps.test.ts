// End-to-end real-Worker tests for Stage 6b-1 creative & developer studios
// (`brush`, `burst`, `scribe`, `wrench`) and their CanvasDrawing sync pixel
// bridge, VectorCanvas measure/rasterize, PdfExportHost.imageSources,
// CodeEditor + EditorChromeWidgets, Wren worker bootstrap + nested VM/checker
// workers, mountExistingWindow/Window.show, DocumentCfg templates/sources/help,
// and shared audio/url/droplet/history bridges (#2703).

import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  RecordingRenderer,
  type RenderResult,
  type WidgetNode,
} from "../../../../gui/widget-kernel.ts";
import { Window, windowSystem } from "../../../../gui/internal/widgets/window.ts";
import { UiEnvironment } from "../../../../platform/ui-environment.ts";
import type { KeyboardRegistrationPort } from "../../../../platform/keyboard.ts";
import { themePalette } from "../../../../platform/theme-palette.ts";
import { widgetKernel } from "../../../../gui/internal/widget-kernel-access.ts";
import { memoryWidgetState } from "../../../../gui/internal/host-services.ts";
import { bindTestStorage } from "../../../../platform/storage-test-fixture.ts";
import { bindClipboardHost } from "../../../../platform/clipboard.ts";
import { bindLifecycleHost } from "../../../../platform/lifecycle.ts";
import { bindCanvasImageHost } from "../../../../platform/canvas.ts";
import { pngDataUrlFromRgba } from "../../../../platform/pixels-png.ts";
import { bindAudioGraphHost, type AudioGraphHost } from "../../../../platform/audio.ts";
import { bindAppRuntime } from "../../../apps.ts";
import { bindFileSystem, type FileSystemHost } from "../../../files/internal/files-binding.ts";
import type { AppRuntime } from "../app-runtime.ts";
import type { AppFactoryContext, AppWindowContext } from "../app-registry-types.ts";
import type { WindowManifest } from "../../../windows/internal/window-mount-contract.ts";
import type { WorkerAppMeta } from "../../../../gui/internal/app-worker-protocol.ts";
import type { DocumentCfg } from "../../../documents/model.ts";
import {
  getWindowHistory,
  getWindowRevert,
} from "../../../windows/internal/window-policy-state.ts";
import { spawnAppWorker, type AppWorkerOptions } from "./app-worker-client.ts";
import {
  registerDesktopWorkerServiceHandlers,
  registerDesktopWorkerStateBridge,
} from "./worker-service-handlers.ts";
import { setPermissionsWorkerTransport } from "../../../scripting/internal/permissions.ts";
import { required } from "../../../../std/testing/required.ts";
import {
  vfsAppDataFolder,
  vfsAppDataRoot,
  vfsFolder,
} from "../../../files/internal/vfs-folders.ts";

const REPO_ROOT = resolve(import.meta.dir, "../../../../..");
const BRUSH_ENTRY = new URL("../../../../../apps/brush/index.ts", import.meta.url).href;
const BURST_ENTRY = new URL("../../../../../apps/burst/index.ts", import.meta.url).href;
const SCRIBE_ENTRY = new URL("../../../../../apps/scribe/index.ts", import.meta.url).href;
const WRENCH_ENTRY = new URL("../../../../../apps/wrench/index.ts", import.meta.url).href;
const WREN_BOOTSTRAP_URL = new URL("../../../../wren/bootstrap-worker-bindings.ts", import.meta.url)
  .href;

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
    const entries = (
      content as {
        readonly console?: { readonly entries?: ReadonlyArray<{ readonly text?: unknown }> };
      }
    ).console?.entries;
    if (entries) {
      for (const entry of entries) {
        if (typeof entry.text === "string" && entry.text) parts.push(entry.text);
      }
    }
    for (const child of n.childNodes) walk(child);
  };
  walk(node);
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

interface FakeVfsFile {
  id: string;
  path: string;
  name: string;
  type: string;
  creator?: string;
  body?: string;
  modifiedAt: number;
}

class MemoryDocVfs {
  readonly entries = new Map<string, FakeVfsFile>();
  readonly byId = new Map<string, FakeVfsFile>();
  #nextId = 1;

  constructor(initial: readonly Omit<FakeVfsFile, "id" | "modifiedAt">[] = []) {
    for (const entry of initial) this.#put(entry);
  }

  #put(entry: Omit<FakeVfsFile, "id" | "modifiedAt">): FakeVfsFile {
    const existing = this.entries.get(entry.path);
    const full: FakeVfsFile = {
      ...entry,
      id: existing?.id ?? `inode-${String(this.#nextId++)}`,
      modifiedAt: Date.now(),
    };
    this.entries.set(full.path, full);
    this.byId.set(full.id, full);
    return full;
  }

  ensureDir(path: string): void {
    const parts = path.split("/").filter(Boolean);
    let cur = "";
    for (const part of parts) {
      cur += `/${part}`;
      if (!this.entries.has(cur)) this.#put({ path: cur, name: part, type: "folder" });
    }
  }

  setFile(path: string, record: { type?: string; creator?: string; body?: string }): FakeVfsFile {
    const idx = path.lastIndexOf("/");
    const parent = idx > 0 ? path.slice(0, idx) : "/";
    const name = path.slice(idx + 1);
    if (parent !== "/") this.ensureDir(parent);
    return this.#put({
      path,
      name,
      type: record.type ?? "file",
      ...(record.creator ? { creator: record.creator } : {}),
      ...(record.body !== undefined ? { body: record.body } : {}),
    });
  }

  listChildren(dirPath: string): FakeVfsFile[] {
    const prefix = dirPath === "/" ? "/" : `${dirPath}/`;
    const out: FakeVfsFile[] = [];
    for (const entry of this.entries.values()) {
      if (!entry.path.startsWith(prefix)) continue;
      const rest = entry.path.slice(prefix.length);
      if (!rest || rest.includes("/")) continue;
      out.push(entry);
    }
    return out;
  }

  asAppVfs(): AppFactoryContext["vfs"] {
    return {
      folder: (name: Parameters<typeof vfsFolder>[0]) => vfsFolder(name),
      appDataFolder: (app: string) => vfsAppDataFolder(app),
      appDataRoot: () => vfsAppDataRoot(),
      isWritablePath: (path: string) =>
        path === "/Home" ||
        path.startsWith("/Home/") ||
        path === "/Trash" ||
        path.startsWith("/Trash/"),
      isSharedPath: () => false,
      stat: (path: string) => {
        const found = this.entries.get(path);
        return Promise.resolve(found ? { ...found } : null);
      },
      statById: (id: string) => {
        const found = this.byId.get(id);
        return Promise.resolve(found ? { ...found } : null);
      },
      pathFor: (id: string) => Promise.resolve(this.byId.get(id)?.path ?? null),
      list: (path: string) => Promise.resolve(this.listChildren(path).map((e) => ({ ...e }))),
      mkdir: (path: string) => {
        this.ensureDir(path);
        return Promise.resolve({ ...this.entries.get(path) });
      },
      read: (path: string) => {
        const found = this.entries.get(path);
        if (!found) {
          return Promise.reject(Object.assign(new Error(`ENOENT: ${path}`), { code: "ENOENT" }));
        }
        return Promise.resolve({ ...found });
      },
      readById: (id: string) => {
        const found = this.byId.get(id);
        if (!found) {
          return Promise.reject(Object.assign(new Error(`ENOENT: ${id}`), { code: "ENOENT" }));
        }
        return Promise.resolve({ ...found });
      },
      readBlob: (path: string) => {
        const found = this.entries.get(path);
        if (!found) return Promise.resolve(null);
        return Promise.resolve(new Blob([found.body ?? ""], { type: "text/plain" }));
      },
      readURL: (path: string) => {
        const found = this.entries.get(path);
        return Promise.resolve(found?.body ?? "");
      },
      write: (path: string, record: { type?: string; creator?: string; body?: string }) =>
        Promise.resolve({ ...this.setFile(path, record) }),
      writeById: (id: string, record: { type?: string; creator?: string; body?: string }) => {
        const found = this.byId.get(id);
        if (!found) {
          return Promise.reject(Object.assign(new Error(`ENOENT: ${id}`), { code: "ENOENT" }));
        }
        const updated: FakeVfsFile = {
          ...found,
          ...(record.type ? { type: record.type } : {}),
          ...(record.creator ? { creator: record.creator } : {}),
          ...(record.body !== undefined ? { body: record.body } : {}),
          modifiedAt: Date.now(),
        };
        this.entries.set(found.path, updated);
        this.byId.set(id, updated);
        return Promise.resolve({ ...updated });
      },
      patchById: (id: string, patch: { body?: string }) => {
        const found = this.byId.get(id);
        if (!found) {
          return Promise.reject(Object.assign(new Error(`ENOENT: ${id}`), { code: "ENOENT" }));
        }
        const updated: FakeVfsFile = {
          ...found,
          ...(patch.body !== undefined ? { body: patch.body } : {}),
          modifiedAt: Date.now(),
        };
        this.entries.set(found.path, updated);
        this.byId.set(id, updated);
        return Promise.resolve({ ...updated });
      },
      move: (from: string, to: string) => {
        const found = this.entries.get(from);
        const code = !found ? "ENOENT" : this.entries.has(to) ? "EEXIST" : null;
        if (!found || code)
          return Promise.reject(Object.assign(new Error(`${String(code)}: ${to}`), { code }));
        const moved = { ...found, path: to, name: to.slice(to.lastIndexOf("/") + 1) };
        this.entries.delete(from);
        this.entries.set(to, moved);
        this.byId.set(moved.id, moved);
        return Promise.resolve({ ...moved });
      },
      remove: (path: string) => {
        const found = this.entries.get(path);
        if (found) {
          this.entries.delete(path);
          this.byId.delete(found.id);
        }
        return Promise.resolve();
      },
      moveToTrash: (path: string) => {
        const found = this.entries.get(path);
        if (found) {
          this.entries.delete(path);
          this.byId.delete(found.id);
        }
        return Promise.resolve();
      },
      watch: () => ({ cancel() {} }),
    } as unknown as AppFactoryContext["vfs"];
  }
}

class Stage6b1Renderer extends RecordingRenderer {
  readonly surfaceBacking = new Map<
    number,
    { width: number; height: number; rgba: Uint8ClampedArray }
  >();
  readonly vectorRasterCalls: Array<{ scale: number }> = [];

  override command(
    tree: Parameters<RecordingRenderer["command"]>[0],
    cmd: Parameters<RecordingRenderer["command"]>[1],
  ): RenderResult {
    if (cmd.type === "measure" || cmd.type === "measure-layout") {
      this.commands.push(cmd);
      return {
        type: "rect",
        rect: { left: 0, top: 0, width: 640, height: 480, right: 640, bottom: 480 },
      };
    }
    if (cmd.type === "canvas-surface") {
      const action = cmd.action;
      if (action.type === "set-backing") {
        this.surfaceBacking.set(cmd.id, {
          width: action.width,
          height: action.height,
          rgba: new Uint8ClampedArray(action.width * action.height * 4),
        });
        return super.command(tree, cmd);
      }
      if (action.type === "write-pixels") {
        const cur = this.surfaceBacking.get(cmd.id) ?? {
          width: action.pixels.width,
          height: action.pixels.height,
          rgba: new Uint8ClampedArray(action.pixels.width * action.pixels.height * 4),
        };
        cur.rgba.set(action.pixels.data.subarray(0, cur.rgba.length));
        this.surfaceBacking.set(cmd.id, cur);
        return super.command(tree, cmd);
      }
      if (action.type === "read-pixels") {
        this.commands.push(cmd);
        const cur = this.surfaceBacking.get(cmd.id);
        const w = action.width;
        const h = action.height;
        const data =
          cur && cur.width === w && cur.height === h
            ? new Uint8ClampedArray(cur.rgba)
            : new Uint8ClampedArray(w * h * 4);
        return { type: "canvas-pixels", pixels: { width: w, height: h, data } };
      }
      if (action.type === "decode-image") {
        this.commands.push(cmd);
        const w = 16;
        const h = 16;
        const rgba = new Uint8ClampedArray(w * h * 4);
        rgba[0] = 0x33;
        rgba[1] = 0x66;
        rgba[2] = 0x99;
        rgba[3] = 0xff;
        this.surfaceBacking.set(cmd.id, { width: w, height: h, rgba });
        return { type: "canvas-size", width: w, height: h };
      }
      if (action.type === "encode-png") {
        this.commands.push(cmd);
        const cur = this.surfaceBacking.get(cmd.id);
        const w = cur?.width ?? 2;
        const h = cur?.height ?? 2;
        const dataUrl = pngDataUrlFromRgba(w, h, cur?.rgba ?? new Uint8ClampedArray(w * h * 4));
        const base64 = dataUrl.split(",")[1] ?? "";
        const raw = atob(base64);
        const bytes = new Uint8Array(raw.length);
        for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
        return { type: "canvas-bytes", bytes };
      }
    }
    if (cmd.type === "vector-canvas") {
      this.commands.push(cmd);
      if (cmd.action.type === "measure") {
        return { type: "vector-canvas-measure", bounds: { x: 10, y: 12, width: 80, height: 40 } };
      }
      if (cmd.action.type === "rasterize") {
        this.vectorRasterCalls.push({ scale: cmd.action.scale });
        return {
          type: "vector-canvas-png",
          bytes: Promise.resolve(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
        };
      }
    }
    return super.command(tree, cmd);
  }
}

function createDesktop(vfs: MemoryDocVfs) {
  const renderer = new Stage6b1Renderer();
  const keyboardPort: KeyboardRegistrationPort = {
    push: () => () => {},
    clear: () => {},
  };
  const hostServices = { widgetState: memoryWidgetState() };
  const environment: UiEnvironment = new UiEnvironment(
    {
      palette: themePalette("light"),
      geometry: {
        read: () => ({ width: 1280, height: 800, scale: 1 }),
        subscribe: () => () => {},
      },
      preferences: {
        read: () => ({ colorScheme: "light", reducedMotion: false }),
        subscribe: () => () => {},
      },
      scheduler: {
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
          const id = setTimeout(() => {
            cb(performance.now());
          }, 0);
          return () => {
            clearTimeout(id);
          };
        },
        delay: (ms, cb) => {
          const id = setTimeout(cb, ms);
          return () => {
            clearTimeout(id);
          };
        },
      },
      keyboard: keyboardPort,
      assets: {
        read: async (assetPath: string) => {
          const bytes = await readFile(resolve(REPO_ROOT, assetPath));
          return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        },
      },
      fonts: { ready: () => Promise.resolve() },
      links: { open: () => {} },
    },
    (rootNode) => {
      const mounted = widgetKernel(rootNode).mount(renderer, undefined, environment);
      return {
        dispose: () => {
          mounted.dispose();
        },
      };
    },
  );

  const mountedWindows: Window[] = [];
  const windowDocs = new Map<Window, DocumentCfg>();
  const instances = new Map<string, Window>();
  const beforeCloseByWindow = new Map<Window, Set<() => void>>();

  const windowContext: AppWindowContext = {
    async mount(manifest: WindowManifest) {
      const key =
        manifest.instanceKey !== undefined
          ? `${manifest.app}:${String(manifest.instanceKey)}`
          : null;
      if (key && instances.has(key)) return required(instances.get(key), "cached instance");
      const win = new Window({
        frame: {
          name: manifest.title,
          label: manifest.label,
          minimized: manifest.minimized,
        },
      });
      const tree = widgetKernel(win).mount(renderer, undefined, environment, { hostServices });
      win.own(() => {
        tree.dispose();
      });
      windowSystem(win).configure({
        app: manifest.app,
        ...(manifest.instanceKey !== undefined ? { instanceKey: manifest.instanceKey } : {}),
      });
      mountedWindows.push(win);
      if (key) instances.set(key, win);
      if (manifest.document) windowDocs.set(win, manifest.document as DocumentCfg);
      await manifest.setup?.(win);
      tree.flush();
      win.own(() => {
        const idx = mountedWindows.indexOf(win);
        if (idx >= 0) mountedWindows.splice(idx, 1);
        if (key && instances.get(key) === win) instances.delete(key);
        windowDocs.delete(win);
        beforeCloseByWindow.delete(win);
      });
      return win;
    },
    windows: () => [...mountedWindows],
    frontmost: () => mountedWindows[mountedWindows.length - 1] ?? null,
    show: (win) => {
      for (const other of mountedWindows) {
        if (other !== win && !other.isClosed()) {
          windowSystem(other).applyFrameState({ active: false });
        }
      }
      windowSystem(win).applyFrameState({ minimized: false, visible: true, active: true });
    },
    hide: (win) => {
      windowSystem(win).applyFrameState({ minimized: true, visible: false, active: false });
    },
    close: async (win) => {
      const cfg = windowDocs.get(win);
      await cfg?.save?.(win);
      await cfg?.beforeClose?.(win, { discards: false });
      for (const cb of Array.from(beforeCloseByWindow.get(win) ?? [])) cb();
      windowSystem(win).applyFrameState({ closed: true, visible: false, active: false });
      win.dispose();
      return true;
    },
    onBeforeClose: (win, cb) => {
      let set = beforeCloseByWindow.get(win);
      if (!set) {
        set = new Set();
        beforeCloseByWindow.set(win, set);
      }
      set.add(cb);
      return () => {
        set.delete(cb);
      };
    },
  };

  const context: AppFactoryContext = {
    appId: "test",
    program: {
      title: "test",
      path: "",
      app: "test",
      end: () => {},
    } as AppFactoryContext["program"],
    windows: windowContext,
    vfs: vfs.asAppVfs(),
    catalog: { list: () => [] },
    content: { readText: () => Promise.resolve("") },
    urls: { openHttp: () => Promise.resolve() },
    lifecycle: { onSuspend: () => () => {} },
  };

  return {
    renderer,
    environment,
    context,
    mountedWindows,
    windowDocs,
    dispose() {
      for (const win of mountedWindows.slice()) {
        try {
          win.dispose();
        } catch {
          /* ignore */
        }
      }
      environment.dispose();
    },
  };
}

function makeAppsRuntime(
  desktop: ReturnType<typeof createDesktop>,
  openedApps: Array<{ id: string; args: unknown[] }> = [],
): AppWorkerOptions["apps"] {
  return {
    quitApp: () => Promise.resolve(),
    killApp: () => {},
    openApp: (id, ...args) => {
      openedApps.push({ id, args });
      return Promise.resolve();
    },
    toggleAppVisibility: () => Promise.resolve(),
    isAppWindowVisible: () => desktop.mountedWindows.some((w) => !w.isMinimized() && !w.isClosed()),
  };
}

const STAGE6B1_CATALOG: readonly WorkerAppMeta[] = [
  { id: "brush", label: "Brush", kind: "app", category: "studio", dynamic: false },
  { id: "burst", label: "Burst", kind: "app", category: "studio", dynamic: false },
  { id: "scribe", label: "Scribe", kind: "app", category: "system", dynamic: false },
  { id: "wrench", label: "Wrench", kind: "app", category: "studio", dynamic: false },
  { id: "help", label: "Help", kind: "app", category: "system", dynamic: false },
];

test("apps/brush runs in a real worker: CanvasDrawing sync pixel bridge, history/revert, PNG & PDF export", async () => {
  const samplePng = pngDataUrlFromRgba(4, 4, new Uint8ClampedArray(4 * 4 * 4).fill(200));
  const vfs = new MemoryDocVfs([
    { path: "/Home", name: "Home", type: "folder" },
    { path: "/Home/Documents", name: "Documents", type: "folder" },
    { path: "/Home/Documents/Brush", name: "Brush", type: "folder" },
    {
      path: "/Home/Documents/Brush/sketch.png",
      name: "sketch.png",
      type: "image",
      creator: "brush",
      body: samplePng,
    },
  ]);
  const desktop = createDesktop(vfs);
  const unbindStorage = bindTestStorage(new Map());
  const unbindLife = bindLifecycleHost({
    onUnhandledRejection: () => () => {},
    isPageHidden: () => false,
    onPageHide: () => () => {},
    onVisibilityChange: () => () => {},
  });
  const unbindClip = bindClipboardHost({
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
  const unbindVfs = bindFileSystem(vfs.asAppVfs() as unknown as FileSystemHost);
  const unbindApps = bindAppRuntime({ APPS: {} } as unknown as AppRuntime);

  const deaths: Error[] = [];
  const handle = spawnAppWorker({
    app: "brush",
    label: "Brush",
    entry: BRUSH_ENTRY,
    context: { ...desktop.context, appId: "brush" },
    current: () => true,
    apps: makeAppsRuntime(desktop),
    appsCatalog: STAGE6B1_CATALOG,
    onDeath: (error) => {
      deaths.push(error);
    },
  });

  try {
    await handle.ready;
    const mod = handle.module.create(desktop.context);
    await mod.openFile?.({
      path: "/Home/Documents/Brush/sketch.png",
      name: "sketch.png",
      type: "image",
      body: samplePng,
    });

    await until(() => desktop.mountedWindows.length === 1, 15_000, "brush window mounted");
    const win = required(desktop.mountedWindows[0], "brush window");
    await until(
      () => find(win, (n) => n.kind === "canvas") !== null,
      15_000,
      "brush canvas widget mounted",
    );
    // Verify CanvasDrawing set-backing / decode-image / read-pixels commands crossed cleanly.
    await until(
      () =>
        desktop.renderer.commands.some(
          (c) => c.type === "canvas-surface" && c.action.type === "set-backing",
        ),
      10_000,
      "brush canvas backing initialized",
    );

    await until(() => getWindowHistory(win) !== null, 10_000, "brush WindowHistory mirrored");
    await until(() => getWindowRevert(win) !== null, 10_000, "brush WindowRevert mirrored");

    // Exercise DocumentCfg PNG + PDF export (PDF routes through real PdfExportHost.imageSources!).
    const docCfg = required(desktop.windowDocs.get(win), "brush document config");
    const exporter = required(docCfg.exporter, "brush exporter");
    const pngExport = await exporter.build(win, "png");
    expect(pngExport).toBeTruthy();

    const prevCanvas = (globalThis as { HTMLCanvasElement?: unknown }).HTMLCanvasElement;
    if (prevCanvas === undefined) {
      (globalThis as { HTMLCanvasElement?: unknown }).HTMLCanvasElement =
        function HTMLCanvasStub() {};
    }
    try {
      const pdfExport = await exporter.build(win, "pdf");
      expect(pdfExport).toBeInstanceOf(Blob);
      expect(
        new TextDecoder().decode(await (pdfExport as Blob).arrayBuffer()).startsWith("%PDF-"),
      ).toBe(true);
    } finally {
      if (prevCanvas === undefined) {
        delete (globalThis as { HTMLCanvasElement?: unknown }).HTMLCanvasElement;
      }
    }

    await mod.onQuit?.();
    await handle.terminate();
    expect(deaths).toEqual([]);
  } finally {
    await handle.terminate();
    desktop.dispose();
    unbindApps();
    unbindVfs();
    unbindClip();
    unbindLife();
    unbindStorage();
  }
}, 30_000);

test("apps/burst runs in a real worker: VectorCanvas, measureImage, History host, SVG & PNG export", async () => {
  const burstDoc = JSON.stringify({
    version: 1,
    width: 320,
    height: 240,
    background: "#ffffff",
    layers: [
      {
        id: "layer-1",
        name: "Layer 1",
        visible: true,
        locked: false,
        opacity: 1,
        objects: [
          {
            id: "rect-1",
            kind: "rect",
            name: "Rect 1",
            x: 20,
            y: 20,
            w: 100,
            h: 60,
            fill: { type: "solid", color: "#336699" },
          },
        ],
      },
    ],
  });
  const vfs = new MemoryDocVfs([
    { path: "/Home", name: "Home", type: "folder" },
    { path: "/Home/Documents", name: "Documents", type: "folder" },
    { path: "/Home/Documents/Burst", name: "Burst", type: "folder" },
    {
      path: "/Home/Documents/Burst/logo.burst",
      name: "logo.burst",
      type: "burst",
      creator: "burst",
      body: burstDoc,
    },
  ]);
  const desktop = createDesktop(vfs);
  const unbindStorage = bindTestStorage(new Map());
  const unbindLife = bindLifecycleHost({
    onUnhandledRejection: () => () => {},
    isPageHidden: () => false,
    onPageHide: () => () => {},
    onVisibilityChange: () => () => {},
  });
  const unbindClip = bindClipboardHost({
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
  const unbindCanvasImage = bindCanvasImageHost({
    dataUrlFromPixels: (p) => pngDataUrlFromRgba(p.width, p.height, p.data),
    measureImage: () => Promise.resolve({ width: 64, height: 64 }),
  });
  const unbindVfs = bindFileSystem(vfs.asAppVfs() as unknown as FileSystemHost);
  const unbindApps = bindAppRuntime({ APPS: {} } as unknown as AppRuntime);

  const deaths: Error[] = [];
  const handle = spawnAppWorker({
    app: "burst",
    label: "Burst",
    entry: BURST_ENTRY,
    context: { ...desktop.context, appId: "burst" },
    current: () => true,
    apps: makeAppsRuntime(desktop),
    appsCatalog: STAGE6B1_CATALOG,
    onDeath: (error) => {
      deaths.push(error);
    },
  });

  try {
    await handle.ready;
    const mod = handle.module.create(desktop.context);
    await mod.openFile?.({
      path: "/Home/Documents/Burst/logo.burst",
      name: "logo.burst",
      type: "burst",
      body: burstDoc,
    });

    await until(() => desktop.mountedWindows.length === 1, 15_000, "burst window mounted");
    const win = required(desktop.mountedWindows[0], "burst window");
    await until(
      () => find(win, (n) => n.kind === "vector-canvas") !== null,
      15_000,
      "burst vector-canvas mounted",
    );
    await until(() => getWindowHistory(win) !== null, 10_000, "burst WindowHistory mirrored");

    // Exercise DocumentCfg SVG + PNG export (PNG goes through VectorCanvas async rasterize!).
    const docCfg = required(desktop.windowDocs.get(win), "burst document config");
    const exporter = required(docCfg.exporter, "burst exporter");
    const svgExport = await exporter.build(win, "svg");
    expect(svgExport).toBeTruthy();

    const pngExport = await exporter.build(win, "png");
    expect(pngExport).toBeTruthy();
    expect(desktop.renderer.vectorRasterCalls.length).toBeGreaterThanOrEqual(1);

    await mod.onQuit?.();
    await handle.terminate();
    expect(deaths).toEqual([]);
  } finally {
    await handle.terminate();
    desktop.dispose();
    unbindApps();
    unbindVfs();
    unbindCanvasImage();
    unbindClip();
    unbindLife();
    unbindStorage();
  }
}, 30_000);

test("apps/scribe runs in a real worker: Wren bindings bootstrap, Run VM + Screen/Audio bridges, droplets", async () => {
  const scriptSource = [
    'import "system/audio" for Audio',
    'import "system/screen" for Screen',
    "Audio.beep()",
    'System.print("scribe-ok:" + Screen.width().toString)',
  ].join("\n");
  const vfs = new MemoryDocVfs([
    { path: "/Home", name: "Home", type: "folder" },
    { path: "/Home/Documents", name: "Documents", type: "folder" },
    { path: "/Home/Documents/Scribe", name: "Scribe", type: "folder" },
    {
      path: "/Home/Documents/Scribe/hello.wren",
      name: "hello.wren",
      type: "wren",
      creator: "scribe",
      body: scriptSource,
    },
  ]);
  const desktop = createDesktop(vfs);
  const unbindStorage = bindTestStorage(new Map());
  const unbindLife = bindLifecycleHost({
    onUnhandledRejection: () => () => {},
    isPageHidden: () => false,
    onPageHide: () => () => {},
    onVisibilityChange: () => () => {},
  });
  const unbindClip = bindClipboardHost({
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
  const playedTones: unknown[] = [];
  const unbindAudio = bindAudioGraphHost({
    ensure: () => {},
    setGain: () => {},
    state: () => "running",
    prime: () => true,
    resume: () => Promise.resolve(),
    hasAnalysers: () => false,
    frequency: () => null,
    wave: () => null,
    now: () => 0,
    sampleRate: () => 44100,
    outputLatency: () => 0,
    workletLatency: () => 0,
    playPcm: (clip) => {
      playedTones.push(clip);
    },
    createPlayer: () => {
      throw new Error("unused");
    },
    playEncoded: () => Promise.reject(new Error("unused")),
    createMixBus: () => {
      throw new Error("unused");
    },
    createDacToneBus: () => {
      throw new Error("unused");
    },
    createStream: () => {
      throw new Error("unused");
    },
    loadSharedWorkletModule: () => Promise.resolve(),
  } satisfies AudioGraphHost);
  const dropletCalls: string[] = [];
  const unbindDesktopHandlers = registerDesktopWorkerServiceHandlers({
    "droplets.saveAsDroplet": (inode) => {
      dropletCalls.push(String(inode));
      return "/Home/Applications/hello.wap";
    },
    "droplets.noteScriptEdited": async (...args) => {
      const { noteScriptEdited } = await import("../../../scripting.ts");
      await noteScriptEdited(...(args as Parameters<typeof noteScriptEdited>));
    },
    "droplets.wasWrittenHere": async (source) => {
      const { wasWrittenHere } = await import("../../../scripting.ts");
      return wasWrittenHere(source as Parameters<typeof wasWrittenHere>[0]);
    },
    "audio.beep": async (opts) => {
      const { beep } = await import("../../../audio.ts");
      beep((opts as Parameters<typeof beep>[0] | undefined) ?? {});
    },
    "audio.tone": async (opts) => {
      const { tone } = await import("../../../audio.ts");
      tone((opts as Parameters<typeof tone>[0] | undefined) ?? {});
    },
  });
  const unbindVfs = bindFileSystem(vfs.asAppVfs() as unknown as FileSystemHost);
  const unbindApps = bindAppRuntime({ APPS: {} } as unknown as AppRuntime);

  const deaths: Error[] = [];
  const handle = spawnAppWorker({
    app: "scribe",
    label: "Scribe",
    entry: SCRIBE_ENTRY,
    wren: true,
    wrenBootstrapUrl: WREN_BOOTSTRAP_URL,
    context: { ...desktop.context, appId: "scribe" },
    current: () => true,
    apps: makeAppsRuntime(desktop),
    appsCatalog: STAGE6B1_CATALOG,
    readAsset: async (assetPath) => {
      const bytes = await readFile(resolve(REPO_ROOT, assetPath));
      return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    },
    onDeath: (error) => {
      deaths.push(error);
    },
  });

  try {
    await handle.ready;
    const mod = handle.module.create(desktop.context);
    await mod.openFile?.({
      path: "/Home/Documents/Scribe/hello.wren",
      name: "hello.wren",
      type: "wren",
      body: scriptSource,
    });

    await until(() => desktop.mountedWindows.length === 1, 15_000, "scribe window mounted");
    const win = required(desktop.mountedWindows[0], "scribe window");
    await until(
      () => find(win, (n) => n.kind === "code-editor") !== null,
      15_000,
      "scribe code-editor mounted",
    );

    // Run the script via its mirrored window command!
    await until(() => win.command("scribe.run") !== null, 10_000, "scribe.run command mirrored");
    required(win.command("scribe.run"), "scribe.run command").run();

    // Verify nested Wren VM ran, Screen.width() returned 1280, and stdout appeared in Console.
    await until(
      () => textOf(win).includes("scribe-ok:1280"),
      8_000,
      `scribe Wren stdout in console (saw: ${textOf(win)})`,
    ).catch((err: unknown) => {
      throw new Error(`${String(err)} | final text: ${textOf(win)}`);
    });
    await until(() => playedTones.length >= 1, 5_000, "Audio.beep() forwarded to main audio host");

    await mod.onQuit?.();
    await handle.terminate();
    expect(deaths).toEqual([]);
  } finally {
    await handle.terminate();
    desktop.dispose();
    unbindApps();
    unbindVfs();
    unbindDesktopHandlers();
    unbindAudio();
    unbindClip();
    unbindLife();
    unbindStorage();
  }
}, 40_000);

test("apps/wrench runs in a real worker: DocumentCfg templates/sources/help, scripting verbs, and running Form mount", async () => {
  const vfs = new MemoryDocVfs([
    { path: "/Home", name: "Home", type: "folder" },
    { path: "/Home/Documents", name: "Documents", type: "folder" },
    { path: "/Home/Applications", name: "Applications", type: "folder" },
  ]);
  const desktop = createDesktop(vfs);
  const unbindStorage = bindTestStorage(new Map());
  const unbindLife = bindLifecycleHost({
    onUnhandledRejection: () => () => {},
    isPageHidden: () => false,
    onPageHide: () => () => {},
    onVisibilityChange: () => () => {},
  });
  const unbindClip = bindClipboardHost({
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
  const unbindBridge = registerDesktopWorkerStateBridge({
    readInitState: () => ({
      yorenetRelayCount: 0,
      remoteDesktop: { availability: "offline", remoteControlActive: false, sessions: [] },
      wrenBootstrapUrl: WREN_BOOTSTRAP_URL,
    }),
    attachWorker: () => ({
      refreshBeforeShow: () => {},
      refreshYorenetRelayCount: () => {},
      setWebRequestLogSubscribed: () => {},
      dispose: () => {},
    }),
  });
  const unbindVfs = bindFileSystem(vfs.asAppVfs() as unknown as FileSystemHost);
  const unbindApps = bindAppRuntime({ APPS: {} } as unknown as AppRuntime);
  const openedApps: Array<{ id: string; args: unknown[] }> = [];

  // The desktop's saved answers: none. (The worker asks the desktop for them.)
  const unbindAnswers = setPermissionsWorkerTransport({
    loadPermissions: () => Promise.resolve([]),
    setPermission: () => Promise.resolve(),
  });
  // As the desktop answers them (boot-services-full.ts).
  const unbindDesktopHandlers = registerDesktopWorkerServiceHandlers({
    "droplets.noteScriptEdited": async (...args) => {
      const { noteScriptEdited } = await import("../../../scripting.ts");
      await noteScriptEdited(...(args as Parameters<typeof noteScriptEdited>));
    },
    "droplets.wasWrittenHere": async (source) => {
      const { wasWrittenHere } = await import("../../../scripting.ts");
      return wasWrittenHere(source as Parameters<typeof wasWrittenHere>[0]);
    },
  });

  const deaths: Error[] = [];
  const handle = spawnAppWorker({
    app: "wrench",
    label: "Wrench",
    entry: WRENCH_ENTRY,
    wren: true,
    context: { ...desktop.context, appId: "wrench" },
    current: () => true,
    apps: makeAppsRuntime(desktop, openedApps),
    appsCatalog: STAGE6B1_CATALOG,
    readAsset: async (assetPath) => {
      const bytes = await readFile(resolve(REPO_ROOT, assetPath));
      return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    },
    onDeath: (error) => {
      deaths.push(error);
    },
  });

  try {
    await handle.ready;
    const wrench = handle.module.create(desktop.context) as unknown as {
      newProject(): Promise<string>;
      openPath(args: { path: string }): Promise<string>;
      content(): Promise<string>;
      save(): Promise<void>;
      addControl(args: { type: string; name?: string }): Promise<string>;
      setProperty(args: { object?: string; property: string; value: unknown }): Promise<void>;
      insertCode(args: { code: string; into?: string; line?: number }): Promise<number>;
      startProject(): Promise<void>;
      endProject(): Promise<void>;
      onQuit(): Promise<void>;
    };

    const projectPath = await wrench.newProject();
    expect(projectPath).toContain("wrench");
    await until(() => desktop.mountedWindows.length === 1, 15_000, "wrench IDE window mounted");
    const ideWin = required(desktop.mountedWindows[0], "wrench IDE window");

    // Verify DocumentCfg templates, sources, and help crossed worker ↔ main.
    const docCfg = required(desktop.windowDocs.get(ideWin), "wrench DocumentCfg");
    const templates = required(docCfg.templates, "wrench templates");
    expect(templates.length > 0).toBe(true);
    const formTemplate = required(
      templates.find((t) => t.id === "form" || t.title.toLowerCase().includes("form")) ??
        templates[0],
      "wrench form template",
    );
    const draftBodyFn = required(formTemplate.draftBody, "wrench template draftBody");
    const templateRecord = (await draftBodyFn()) as {
      type?: string;
      creator?: string;
      body?: string;
    };
    expect(templateRecord.body).toBeTruthy();
    const sources = required(docCfg.sources, "wrench sources");
    expect(sources.length > 0).toBe(true);
    const firstSource = required(sources[0], "wrench first source");
    const listedSources = await firstSource.list();
    expect(Array.isArray(listedSources)).toBe(true);

    // Open a Form App project (from the template) so it has a default Form run target.
    vfs.setFile("/Home/Documents/Demo.wrench", {
      type: "wrench",
      creator: "wrench",
      body: templateRecord.body ?? "",
    });
    await wrench.openPath({ path: "/Home/Documents/Demo.wrench" });
    await until(() => desktop.mountedWindows.length === 2, 15_000, "wrench Demo window mounted");
    const demoWin = required(desktop.mountedWindows[1], "wrench Demo window");

    // Exercise scripting verb methods asynchronously over worker RPC on the frontmost project.
    const added = await wrench.addControl({ type: "Button", name: "runBtn" });
    expect(added).toBe("runBtn");
    await wrench.setProperty({ object: "runBtn", property: "text", value: "Go!" });
    const insertedLine = await wrench.insertCode({ code: "  // stage6b1-worker-test" });
    expect(insertedLine).toBeGreaterThan(0);

    const docJson = await wrench.content();
    expect(docJson).toContain("runBtn");
    expect(docJson).toContain("Go!");
    expect(docJson).toContain("stage6b1-worker-test");
    await wrench.save();

    // What a script put in is asked about; here the user has written the same.
    const { noteScriptEdited } = await import("../../../scripting.ts");
    await noteScriptEdited("answered", "", docJson);

    // Run the project (F5): Form should mount a new window via mountBuiltWindow -> mountExistingWindow!
    await wrench.startProject();
    await until(
      () => desktop.mountedWindows.length >= 3,
      20_000,
      "wrench running Form window mounted",
    );
    const formWin = required(
      desktop.mountedWindows.find((w) => w !== ideWin && w !== demoWin),
      "wrench running Form window",
    );
    await until(() => textOf(formWin).includes("Go!"), 10_000, "running Form shows Button text");

    await wrench.endProject();
    await until(
      () => desktop.mountedWindows.length === 2,
      10_000,
      "running Form closed on endProject",
    );

    await wrench.onQuit();
    await handle.terminate();
    expect(deaths).toEqual([]);
  } finally {
    await handle.terminate();
    desktop.dispose();
    unbindDesktopHandlers();
    unbindAnswers();
    unbindApps();
    unbindVfs();
    unbindBridge();
    unbindClip();
    unbindLife();
    unbindStorage();
  }
}, 45_000);
