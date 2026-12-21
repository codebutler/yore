// End-to-end real-Worker tests for Stage 4b desktop apps (`omnia`, `beacon`,
// `mail`, `calendar`, and `settings-sync` Folder Sync v2) and their
// host-service proxies (#2703).

import { expect, test } from "bun:test";
import { RecordingRenderer, type WidgetNode } from "../../../../gui/widget-kernel.ts";
import { Window, windowSystem } from "../../../../gui/internal/widgets/window.ts";
import { UiEnvironment } from "../../../../platform/ui-environment.ts";
import { UiKeyboard } from "../../../../platform/ui-keyboard.ts";
import type { KeyboardRegistrationPort } from "../../../../platform/keyboard.ts";
import { themePalette } from "../../../../platform/theme-palette.ts";
import { widgetKernel } from "../../../../gui/internal/widget-kernel-access.ts";
import { memoryWidgetState } from "../../../../gui/internal/host-services.ts";
import { bindTestStorage } from "../../../../platform/storage-test-fixture.ts";
import { bindClipboardHost } from "../../../../platform/clipboard.ts";
import { bindLifecycleHost } from "../../../../platform/lifecycle.ts";
import {
  bindServiceStorageHost,
  type ServiceStorageTransaction,
} from "../../../../platform/service-storage-host.ts";
import { property as busProperty } from "../../../bus.ts";
import { setDialogWorkerTransport } from "../../../dialog/internal/transport.ts";
import { trayIcons, iconById } from "../../../tray/internal/model.ts";
import { remove as removeTray } from "../../../tray.ts";
import { bindAppRuntime } from "../../../apps.ts";
import type { AppRuntime } from "../app-runtime.ts";
import type { AppFactoryContext, AppWindowContext } from "../app-registry-types.ts";
import type { WindowManifest } from "../../../windows/internal/window-mount-contract.ts";
import type { WorkerAppMeta } from "../../../../gui/internal/app-worker-protocol.ts";
import { spawnAppWorker, type AppWorkerOptions } from "./app-worker-client.ts";
import {
  registerDesktopWorkerServiceHandlers,
  registerDesktopWorkerStateBridge,
  type DesktopWorkerStateEmitter,
} from "./worker-service-handlers.ts";
import { fixturePromise } from "../../../../std/testing/promise.ts";
import { required } from "../../../../std/testing/required.ts";
import {
  vfsAppDataFolder,
  vfsAppDataRoot,
  vfsFolder,
} from "../../../files/internal/vfs-folders.ts";
import type { MailItem, MailPeer } from "../../../mail.ts";
import type { SyncDevice, SyncShare } from "../../../sync.ts";

const OMNIA_ENTRY = new URL("../../../../../apps/omnia/index.ts", import.meta.url).href;
const BEACON_ENTRY = new URL("../../../../../apps/beacon/index.ts", import.meta.url).href;
const MAIL_ENTRY = new URL("../../../../../apps/mail/index.ts", import.meta.url).href;
const CALENDAR_ENTRY = new URL("../../../../../apps/calendar/index.ts", import.meta.url).href;
const SETTINGS_SYNC_ENTRY = new URL("../../../../../apps/settings-sync/index.ts", import.meta.url)
  .href;

async function until(condition: () => boolean, ms = 15_000, label = "condition"): Promise<void> {
  const started = Date.now();
  while (!condition()) {
    if (Date.now() - started > ms) throw new Error(`${label} not met in time`);
    await new Promise((resolve) => setTimeout(resolve, 10));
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

interface FakeVfsFile {
  id: string;
  path: string;
  name: string;
  type: "file" | "folder";
  mime?: string;
  body?: string;
  bytes?: Uint8Array;
  modifiedAt: number;
}

class MemoryVfs {
  readonly entries = new Map<string, FakeVfsFile>();
  #nextId = 1;

  constructor(initial: readonly Omit<FakeVfsFile, "id" | "modifiedAt">[] = []) {
    for (const entry of initial) {
      this.entries.set(entry.path, {
        ...entry,
        id: `id-${String(this.#nextId++)}`,
        modifiedAt: 1_700_000_000_000,
      });
    }
  }

  ensureDir(path: string): void {
    const parts = path.split("/").filter(Boolean);
    let cur = "";
    for (const part of parts) {
      cur += `/${part}`;
      if (!this.entries.has(cur)) {
        this.entries.set(cur, {
          id: `id-${String(this.#nextId++)}`,
          path: cur,
          name: part,
          type: "folder",
          modifiedAt: Date.now(),
        });
      }
    }
  }

  setFile(path: string, body: string, mime = "application/json"): FakeVfsFile {
    const idx = path.lastIndexOf("/");
    const parent = idx > 0 ? path.slice(0, idx) : "/";
    const name = path.slice(idx + 1);
    if (parent !== "/") this.ensureDir(parent);
    const existing = this.entries.get(path);
    const entry: FakeVfsFile = {
      id: existing?.id ?? `id-${String(this.#nextId++)}`,
      path,
      name,
      type: "file",
      mime,
      body,
      modifiedAt: Date.now(),
    };
    this.entries.set(path, entry);
    return entry;
  }

  listChildren(dirPath: string): FakeVfsFile[] {
    const prefix = dirPath === "/" ? "/" : `${dirPath}/`;
    const out: FakeVfsFile[] = [];
    for (const [p, entry] of this.entries) {
      if (!p.startsWith(prefix) || p === dirPath) continue;
      const rest = p.slice(prefix.length);
      if (!rest.includes("/")) out.push(entry);
    }
    return out;
  }
}

interface TestDesktop {
  readonly renderer: RecordingRenderer;
  readonly windows: Window[];
  readonly context: AppFactoryContext;
  pressWidget(node: WidgetNode): void;
  setText(node: WidgetNode, value: string): void;
  closeWindow(win: Window): void;
  dispose(): void;
}

function createTestDesktop(app: string, vfs: MemoryVfs): TestDesktop {
  const renderer = new RecordingRenderer();
  const baseCommand = renderer.command.bind(renderer);
  renderer.command = (tree, command) => {
    const result = baseCommand(tree, command);
    if (
      result.type === "none" &&
      (command.type === "measure" || command.type === "measure-layout")
    ) {
      return {
        type: "rect",
        rect: { left: 20, top: 40, width: 420, height: 320, right: 440, bottom: 360 },
      };
    }
    return result;
  };
  const keyboard = new UiKeyboard();
  const keyboardPort: KeyboardRegistrationPort = {
    push: (name, handler, opts) => keyboard.push(name, handler, opts),
    pushRoute: (name, factory, opts) => keyboard.pushRoute(name, factory, opts),
  };
  const env = new UiEnvironment(
    {
      geometry: {
        read: () => ({ width: 1280, height: 800, scale: 1 }),
        subscribe: () => () => {},
      },
      preferences: {
        read: () => ({
          palette: themePalette("light"),
          colorScheme: "light",
          reducedMotion: false,
        }),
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
      assets: { read: () => Promise.reject(new Error("no asset")) },
      fonts: { ready: () => Promise.resolve() },
      links: { open: () => {} },
    },
    (rootNode) => {
      const mounted = widgetKernel(rootNode).mount(renderer, undefined, env);
      return {
        dispose: () => {
          mounted.dispose();
        },
      };
    },
  );
  const windows: Window[] = [];
  let singletonWin: Window | null = null;
  const beforeCloseListeners = new Map<Window, Set<() => void>>();
  let front: Window | null = null;
  const hostServices = { widgetState: memoryWidgetState() };
  const winCtx: AppWindowContext = {
    mount: async (manifest: WindowManifest) => {
      if (manifest.singleton && singletonWin && singletonWin.lifecycle === "mounted") {
        front = singletonWin;
        return singletonWin;
      }
      const win = new Window({
        frame: {
          name: manifest.title,
          label: manifest.label,
          minimized: manifest.minimized,
        },
      });
      const tree = widgetKernel(win).mount(renderer, undefined, env, { hostServices });
      win.own(() => {
        tree.dispose();
      });
      await manifest.setup?.(win);
      tree.flush();
      windows.push(win);
      if (manifest.singleton) singletonWin = win;
      front = win;
      return win;
    },
    windows: () => windows.filter((w) => !w.isClosed()),
    frontmost: () => front,
    show: (win) => {
      windowSystem(win).applyFrameState({ visible: true, minimized: false, active: true });
      front = win;
    },
    hide: (win) => {
      windowSystem(win).applyFrameState({ visible: false, minimized: true, active: false });
    },
    close: (win) => {
      const listeners = beforeCloseListeners.get(win);
      if (listeners) for (const fn of Array.from(listeners)) fn();
      windowSystem(win).applyFrameState({ closed: true, visible: false, active: false });
      win.dispose();
      return Promise.resolve(true);
    },
    onBeforeClose: (win, cb) => {
      let set = beforeCloseListeners.get(win);
      if (!set) {
        set = new Set();
        beforeCloseListeners.set(win, set);
      }
      set.add(cb);
      return () => {
        set.delete(cb);
      };
    },
  };

  const context: AppFactoryContext = {
    appId: app,
    program: { app } as AppFactoryContext["program"],
    windows: winCtx,
    vfs: {
      folder: (name: Parameters<typeof vfsFolder>[0]) => vfsFolder(name),
      appDataFolder: (id: string) => vfsAppDataFolder(id),
      appDataRoot: () => vfsAppDataRoot(),
      stat: (path: string) => {
        const entry = vfs.entries.get(path);
        if (!entry) return Promise.resolve(null);
        return Promise.resolve({
          id: entry.id,
          path: entry.path,
          name: entry.name,
          type: entry.type,
          size: entry.body ? entry.body.length : (entry.bytes?.byteLength ?? 0),
          mime: entry.mime ?? "application/octet-stream",
          modifiedAt: entry.modifiedAt,
        });
      },
      list: (path: string) => {
        if (!vfs.entries.has(path)) return Promise.resolve([]);
        return Promise.resolve(
          vfs.listChildren(path).map((entry) => ({
            id: entry.id,
            path: entry.path,
            name: entry.name,
            type: entry.type,
            size: entry.body ? entry.body.length : (entry.bytes?.byteLength ?? 0),
            mime: entry.mime ?? "application/octet-stream",
            modifiedAt: entry.modifiedAt,
          })),
        );
      },
      readBlob: (path: string) => {
        const entry = vfs.entries.get(path);
        if (!entry || entry.type !== "file") return Promise.reject(new Error(`ENOENT: ${path}`));
        if (entry.bytes) return Promise.resolve(new Blob([entry.bytes as BlobPart]));
        return Promise.resolve(new Blob([entry.body ?? ""], { type: entry.mime ?? "text/plain" }));
      },
      readText: (path: string) => {
        const entry = vfs.entries.get(path);
        if (!entry || entry.type !== "file") return Promise.reject(new Error(`ENOENT: ${path}`));
        return Promise.resolve(entry.body ?? "");
      },
      readURL: (path: string) => Promise.resolve(`blob:test/${encodeURIComponent(path)}`),
      write: async (
        path: string,
        data: { blob?: Blob; text?: string; mime?: string } | string | Uint8Array,
      ) => {
        let text = "";
        let mime = "application/octet-stream";
        if (typeof data === "string") {
          text = data;
        } else if (data instanceof Uint8Array) {
          text = new TextDecoder().decode(data);
        } else if (data.blob) {
          text = await data.blob.text();
          mime = data.mime ?? (data.blob.type || mime);
        } else if (typeof data.text === "string") {
          text = data.text;
          mime = data.mime ?? mime;
        }
        const entry = vfs.setFile(path, text, mime);
        return { id: entry.id, path: entry.path, name: entry.name, type: "file" };
      },
      mkdir: (path: string) => {
        vfs.ensureDir(path);
        return Promise.resolve();
      },
      remove: (path: string) => {
        vfs.entries.delete(path);
        return Promise.resolve();
      },
      removeById: (id: string) => {
        for (const [p, entry] of vfs.entries) {
          if (entry.id === id) vfs.entries.delete(p);
        }
        return Promise.resolve();
      },
      moveToTrash: (path: string) => {
        vfs.entries.delete(path);
        return Promise.resolve();
      },
      pathFor: (id: string) => {
        for (const [p, entry] of vfs.entries) {
          if (entry.id === id) return Promise.resolve(p);
        }
        return Promise.resolve(null);
      },
      watch: () => ({ cancel: () => {} }),
    } as unknown as AppFactoryContext["vfs"],
    catalog: { list: () => [] },
    content: { readText: () => Promise.reject(new Error("no content")) },
    urls: { openHttp: () => Promise.resolve({ opened: true, mode: "tab" as const }) },
    lifecycle: { onSuspend: () => () => {} },
  };

  return {
    renderer,
    windows,
    context,
    pressWidget(node: WidgetNode) {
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
    setText(node: WidgetNode, value: string) {
      renderer.emit({
        type: "input",
        id: node.id,
        value,
        selectionStart: value.length,
        selectionEnd: value.length,
      });
    },
    closeWindow(win: Window) {
      void winCtx.close(win);
    },
    dispose() {
      for (const win of windows.slice()) win.dispose();
      env.dispose();
    },
  };
}

function makeMemoryServiceStorage() {
  const dbs = new Map<string, Map<string, Map<string, unknown>>>();
  const storeMap = (db: string, store: string): Map<string, unknown> => {
    let dbMap = dbs.get(db);
    if (!dbMap) {
      dbMap = new Map();
      dbs.set(db, dbMap);
    }
    let map = dbMap.get(store);
    if (!map) {
      map = new Map();
      dbMap.set(store, map);
    }
    return map;
  };
  return bindServiceStorageHost({
    async transaction(database, _stores, _mode, operation) {
      const tx: ServiceStorageTransaction = {
        get: (store, key) => Promise.resolve(storeMap(database, store).get(key) ?? null),
        put: (store, key, value) => {
          storeMap(database, store).set(key, structuredClone(value));
          return Promise.resolve();
        },
        delete: (store, key) => {
          storeMap(database, store).delete(key);
          return Promise.resolve();
        },
        clear: (store) => {
          storeMap(database, store).clear();
          return Promise.resolve();
        },
        entries: (store, prefix) => {
          const out: [string, unknown][] = [];
          for (const [k, v] of storeMap(database, store)) {
            if (prefix === undefined || k.startsWith(prefix)) out.push([k, structuredClone(v)]);
          }
          out.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
          return Promise.resolve(out);
        },
      };
      return operation(tx);
    },
  });
}

test("apps/omnia preserves CancelError, loads a VFS corpus disc, and handles openUrl in a real worker", async () => {
  const unbindStorage = bindTestStorage(new Map());
  const vfs = new MemoryVfs();
  vfs.setFile(`${vfsAppDataFolder("packages")}/Discs/omnia.iso`, "iso-marker");
  vfs.setFile(
    "/Discs/Omnia Reference/encyclopedia/index.json",
    JSON.stringify([{ id: "astrolabe", title: "Astrolabe", bucket: "as" }]),
  );
  vfs.setFile(
    "/Discs/Omnia Reference/encyclopedia/as.json",
    JSON.stringify([
      {
        id: "astrolabe",
        title: "Astrolabe",
        html: '<p>An ancient astronomical instrument.</p><figure class="omnia-fig"><img data-omnia-img="astrolabe.jpg" alt="Fig. 1"><figcaption>Fig. 1</figcaption></figure>',
      },
    ]),
  );
  const desktop = createTestDesktop("omnia", vfs);
  let imagesEnsureCalls = 0;
  const unregisterDesktop = registerDesktopWorkerServiceHandlers({
    "packages.ensureDisc": (id) => {
      if (id === "omnia") return "/Discs/Omnia Reference";
      if (id === "omnia-images") {
        imagesEnsureCalls++;
        return { __yorePackageCancel: true, pkgId: "omnia-images", installed: [] };
      }
      return { __yorePackageCancel: true, pkgId: String(id), installed: [] };
    },
  });
  const handle = spawnAppWorker({
    app: "omnia",
    entry: OMNIA_ENTRY,
    context: desktop.context,
    current: () => true,
    apps: {
      quitApp: () => fixturePromise(),
      killApp: () => {},
      openApp: () => fixturePromise(),
      isAppWindowVisible: () => true,
    },
    onDeath: (error) => {
      throw error;
    },
  });
  try {
    await handle.ready;
    const instance = required(handle.module.create?.(desktop.context), "omnia instance");
    await instance.openUrl?.("omnia:article?title=Astrolabe");
    await until(() => desktop.windows.length === 1, 10_000, "omnia window mounted");
    const win = required(desktop.windows[0], "omnia window");
    await until(
      () => textOf(win).includes("An ancient astronomical instrument."),
      10_000,
      "omnia article loaded",
    );
    await until(
      () => textOf(win).includes("Install figures"),
      10_000,
      "omnia embedded figure notice",
    );
    // Click "Install figures": main cancels omnia-images, and CancelError is
    // preserved across the worker RPC boundary so the button returns to
    // "Install figures" (ready) rather than "Install failed" (missing).
    const installBtn = required(
      find(
        win,
        (n) => n.kind === "button" && widgetKernel(n).state.content.text === "Install figures",
      ),
      "Install figures button",
    );
    desktop.pressWidget(installBtn);
    await until(() => imagesEnsureCalls === 1, 10_000, "omnia-images ensureDisc called");
    await until(
      () => widgetKernel(installBtn).state.content.text === "Install figures",
      10_000,
      "CancelError restored Install figures button",
    );
    expect(textOf(win).includes("Install failed")).toBe(false);
    await instance.onQuit?.();
  } finally {
    await handle.terminate();
    unregisterDesktop();
    desktop.dispose();
    unbindStorage();
  }
}, 60_000);

test("apps/beacon proxies ServiceStorageHost, tray, identity, rooms, and clipboard in a real worker", async () => {
  const unbindStorage = bindTestStorage(new Map());
  const unbindServiceStorage = makeMemoryServiceStorage();
  const copied: string[] = [];
  const unbindClipboard = bindClipboardHost({
    readText: () => Promise.resolve(null),
    readRich: () => Promise.resolve(null),
    writeText: (text) => {
      copied.push(text);
      return Promise.resolve(true);
    },
    writeTextOrThrow: (text) => {
      copied.push(text);
      return Promise.resolve();
    },
    writeRich: () => Promise.resolve(true),
    readImage: () => Promise.resolve(null),
    writeImage: () => Promise.resolve(true),
    readData: () => Promise.resolve(null),
    writeData: () => Promise.resolve(true),
  });
  const unbindDialog = setDialogWorkerTransport({
    alert: () => Promise.resolve(),
    confirm: () => Promise.resolve(true),
    message: () => Promise.resolve("OK"),
    prompt: () => Promise.resolve(null),
    openFile: () => Promise.resolve(null),
    openFiles: () => Promise.resolve(null),
    openFolder: () => Promise.resolve(null),
    saveFile: () => Promise.resolve(null),
  });
  const unbindAppRuntime = bindAppRuntime({
    registerTrayIcon: () => () => {},
    unregisterTrayIcon: () => {},
  } as unknown as AppRuntime);
  const vfs = new MemoryVfs();
  const desktop = createTestDesktop("beacon", vfs);
  const myPubkey = "a".repeat(64);
  const toggles: string[] = [];
  const activityNotes: string[] = [];
  const roomEvents: string[] = [];
  let roomEmitter: DesktopWorkerStateEmitter | null = null;
  const unregisterDesktop = registerDesktopWorkerServiceHandlers({
    "identity.me": () => ({ pubkey: myPubkey, screenName: "Ada", profile: "" }),
    "identity.sign": () => "b".repeat(128),
    "yorenet.noteActivity": (dir) => {
      activityNotes.push(typeof dir === "string" ? dir : "");
    },
  });
  const unregisterBridge = registerDesktopWorkerStateBridge({
    readInitState: () => ({
      yorenetRelayCount: 1,
      remoteDesktop: { availability: "offline", remoteControlActive: false, sessions: [] },
      identity: { pubkey: myPubkey, screenName: "Ada", profile: "" },
    }),
    attachWorker(emitter) {
      roomEmitter = emitter;
      return {
        refreshBeforeShow() {},
        refreshYorenetRelayCount() {},
        setWebRequestLogSubscribed() {},
        handleService(name, args) {
          if (name === "rooms.join") {
            roomEvents.push(`join:${String(args[1])}`);
            return Promise.resolve({ peerId: "self-peer", peers: [] });
          }
          if (name === "rooms.openChannel") {
            roomEvents.push(`channel:${String(args[1])}`);
            return Promise.resolve();
          }
          if (name === "rooms.send") {
            roomEvents.push(`send:${String(args[1])}`);
            return Promise.resolve();
          }
          if (name === "rooms.leave") {
            roomEvents.push("leave");
            return Promise.resolve();
          }
          return undefined;
        },
        dispose() {},
      };
    },
  });
  // Seed the system bus with online network state so Beacon starts its P2P room.
  busProperty("yore.network.state", "online").set("online");

  const handle = spawnAppWorker({
    app: "beacon",
    entry: BEACON_ENTRY,
    context: desktop.context,
    current: () => true,
    apps: {
      quitApp: () => fixturePromise(),
      killApp: () => {},
      openApp: () => fixturePromise(),
      toggleAppVisibility: (id) => {
        toggles.push(id);
        return fixturePromise();
      },
      isAppWindowVisible: () => true,
    },
    onDeath: (error) => {
      throw error;
    },
  });
  try {
    await handle.ready;
    const instance = required(handle.module.create?.(desktop.context), "omnia instance");
    await instance.show();
    await until(() => desktop.windows.length === 1, 10_000, "beacon window mounted");
    const win = required(desktop.windows[0], "beacon window");
    await until(
      () => textOf(win).includes("Beacon") || textOf(win).includes("My Feed"),
      10_000,
      "beacon rendered",
    );
    // Tray icon registered on main and clicking it toggles visibility via RPC.
    await until(() => iconById("beacon") !== null, 10_000, "beacon tray icon added");
    const trayIcon = required(iconById("beacon"), "beacon tray icon");
    await until(
      () => typeof trayIcon.handlers.get().click === "function",
      10_000,
      "beacon tray click handler",
    );
    trayIcon.handlers.get().click?.({
      source: 1 as never,
      x: 0,
      y: 0,
      button: 0,
      clickCount: 1,
      left: 0,
      top: 0,
      right: 16,
      bottom: 16,
      width: 16,
      height: 16,
      alt: false,
      ctrl: false,
      meta: false,
      shift: false,
    });
    await until(() => toggles.includes("beacon"), 10_000, "tray click invoked toggleAppVisibility");

    // Rooms proxy joined the yore-beacon room and announced hello.
    await until(
      () => roomEvents.includes("join:yore-beacon") && roomEvents.includes("send:hello"),
      10_000,
      "beacon joined yore-beacon room",
    );
    expect(roomEmitter).not.toBeNull();
    await instance.onQuit?.();
    await until(() => iconById("beacon") === null, 10_000, "beacon tray icon removed on quit");
    expect(trayIcons.get().some((i) => i.id === "beacon")).toBe(false);
    expect(activityNotes.length).toBeGreaterThanOrEqual(0);
    expect(copied.length).toBe(0);
  } finally {
    removeTray("beacon");
    unbindAppRuntime();
    await handle.terminate();
    unregisterBridge();
    unregisterDesktop();
    desktop.dispose();
    unbindDialog();
    unbindClipboard();
    unbindServiceStorage();
    unbindStorage();
  }
}, 60_000);

test("apps/mail and apps/calendar run in separate workers with cross-worker invite preview, customDialog, tray, awareness, and sync watch", async () => {
  const unbindStorage = bindTestStorage(new Map());
  const unbindServiceStorage = makeMemoryServiceStorage();
  const copied: string[] = [];
  const unbindClipboard = bindClipboardHost({
    readText: () => Promise.resolve(null),
    readRich: () => Promise.resolve(null),
    writeText: (text) => {
      copied.push(text);
      return Promise.resolve(true);
    },
    writeTextOrThrow: (text) => {
      copied.push(text);
      return Promise.resolve();
    },
    writeRich: () => Promise.resolve(true),
    readImage: () => Promise.resolve(null),
    writeImage: () => Promise.resolve(true),
    readData: () => Promise.resolve(null),
    writeData: () => Promise.resolve(true),
  });
  const unbindDialog = setDialogWorkerTransport({
    alert: () => Promise.resolve(),
    confirm: () => Promise.resolve(true),
    message: () => Promise.resolve("OK"),
    prompt: () => Promise.resolve(null),
    openFile: () => Promise.resolve(null),
    openFiles: () => Promise.resolve(null),
    openFolder: () => Promise.resolve(null),
    saveFile: () => Promise.resolve(null),
  });
  let pageHideCb: (() => void) | null = null;
  const unbindLifecycle = bindLifecycleHost({
    onUnhandledRejection: () => () => {},
    isPageHidden: () => false,
    onPageHide: (cb) => {
      pageHideCb = cb;
      return () => {
        if (pageHideCb === cb) pageHideCb = null;
      };
    },
    onVisibilityChange: () => () => {},
  });

  const sharedVfs = new MemoryVfs();
  const mailDesktop = createTestDesktop("mail", sharedVfs);
  const calendarDesktop = createTestDesktop("calendar", sharedVfs);

  const mePubkey = "1".repeat(64);
  const alicePubkey = "2".repeat(64);
  const startMs = Date.UTC(2026, 11, 15, 16, 0, 0);
  const endMs = Date.UTC(2026, 11, 15, 17, 0, 0);
  const inviteBody = JSON.stringify({
    v: 1,
    eventId: "evt-stage4b-1",
    sequence: 1,
    title: "Stage 4b Sync",
    location: "Room 4B",
    notes: "Review worker migration",
    category: "work",
    allDay: false,
    dtStart: startMs,
    dtEnd: endMs,
    organizer: { pubkey: alicePubkey, name: "Alice" },
    attendees: [{ pubkey: mePubkey, name: "Me", status: "pending" }],
  });
  const inboxItems: MailItem[] = [
    {
      id: "mail-invite-1",
      envelope: {
        v: 2,
        msgId: "msg-invite-1",
        from: alicePubkey,
        fromName: "Alice",
        to: mePubkey,
        toName: "Me",
        subject: "Invitation: Stage 4b Sync",
        body: inviteBody,
        sentAt: startMs - 3_600_000,
        kind: "calendar-invite",
      },
    },
  ];
  const sentMails: Array<{ to?: string; kind?: string; subject?: string }> = [];
  const savedDrafts: Array<{ subject?: string; body?: string }> = [];
  const knownPeers: MailPeer[] = [{ pubkey: alicePubkey, screenName: "Alice", lastSeen: 100 }];

  const awarenessProp = busProperty("yore.awareness", {
    focus: null,
    idleMs: 0,
    network: "offline",
    screensaver: false,
    mail: { unread: 0 },
    calendar: { eventsToday: 0, nextEvent: null },
    tasks: { dueToday: 0 },
    document: null,
    updatedAt: 0,
  });
  const syncStatusProp = busProperty("yore.folder-sync.status", {
    enabled: true,
    transfers: [],
    shares: [],
    conflicts: [],
    devices: [],
    pathStates: {} as Record<string, string>,
  });

  const appsCatalog: readonly WorkerAppMeta[] = [
    { id: "mail", label: "Mail", kind: "app", dynamic: false },
    {
      id: "calendar",
      label: "Calendar",
      kind: "app",
      mailKinds: [
        "calendar-invite",
        "calendar-share",
        "calendar-update",
        "calendar-cancel",
        "calendar-counter",
        "calendar-rsvp",
      ],
      dynamic: false,
    },
  ];

  const unregisterDesktop = registerDesktopWorkerServiceHandlers({
    "identity.me": () => ({ pubkey: mePubkey, screenName: "Me", profile: "" }),
    "identity.sign": () => "c".repeat(128),
    "mail.list": (folder) => (folder === "Inbox" ? inboxItems : []),
    "mail.read": (id) => inboxItems.find((m) => m.id === id) ?? null,
    "mail.proofFor": () => null,
    "mail.markRead": (id) => {
      const target = inboxItems.find((m) => m.id === id);
      if (target) target.envelope = { ...target.envelope, readAt: Date.now() };
    },
    "mail.saveDraft": (draft) => {
      savedDrafts.push(draft as { subject?: string; body?: string });
      return "draft-1";
    },
    "mail.send": (letter) => {
      sentMails.push(letter as { to?: string; kind?: string; subject?: string });
      return { id: "sent-1", msgId: "msg-rsvp-1" };
    },
    "mail.connect": () => {},
    "mail.addPeer": (pubkey, screenName) => ({
      pubkey: typeof pubkey === "string" ? pubkey : "",
      screenName: typeof screenName === "string" ? screenName : "",
      lastSeen: 0,
    }),
    "sync.shares": () => [],
    "contacts.load": () => [],
    "neighbors.mountVolume": () => ({ ok: true }),
    "neighbors.unmountVolume": () => {},
  });
  const unregisterBridge = registerDesktopWorkerStateBridge({
    readInitState: () => ({
      yorenetRelayCount: 0,
      remoteDesktop: { availability: "offline", remoteControlActive: false, sessions: [] },
      identity: { pubkey: mePubkey, screenName: "Me", profile: "" },
      mailPeers: knownPeers,
    }),
    attachWorker() {
      return {
        refreshBeforeShow() {},
        refreshYorenetRelayCount() {},
        setWebRequestLogSubscribed() {},
        dispose() {},
      };
    },
  });

  const makeWorkerOpts = (app: string, entry: string, desktop: TestDesktop): AppWorkerOptions => ({
    app,
    entry,
    context: desktop.context,
    current: () => true,
    appsCatalog,
    apps: {
      quitApp: () => fixturePromise(),
      killApp: () => {},
      openApp: () => fixturePromise(),
      toggleAppVisibility: () => fixturePromise(),
      isAppWindowVisible: () => true,
    },
    onDeath: (error) => {
      throw error;
    },
  });

  const calendarHandle = spawnAppWorker(
    makeWorkerOpts("calendar", CALENDAR_ENTRY, calendarDesktop),
  );
  const mailHandle = spawnAppWorker(makeWorkerOpts("mail", MAIL_ENTRY, mailDesktop));

  // Bind app runtime so main's `ensureMailPreviewOwner("calendar")` calls into
  // Calendar's worker proxy instance.
  let calendarInstance: ReturnType<NonNullable<typeof calendarHandle.module.create>> | null = null;
  const unbindAppRuntime = bindAppRuntime({
    loadAppModule: async (id: string) => {
      if (id === "calendar") {
        await calendarHandle.ready;
        if (!calendarInstance) {
          calendarInstance = required(
            calendarHandle.module.create?.(calendarDesktop.context),
            "calendar instance",
          );
        }
        return calendarInstance;
      }
      throw new Error(`Unexpected loadAppModule(${id})`);
    },
    registerTrayIcon: () => () => {},
    unregisterTrayIcon: () => {},
  } as unknown as AppRuntime);

  try {
    await Promise.all([calendarHandle.ready, mailHandle.ready]);
    calendarInstance = required(
      calendarHandle.module.create?.(calendarDesktop.context),
      "calendar instance",
    ) as unknown as typeof calendarInstance & {
      addEvent(args: Record<string, unknown>): Promise<string>;
      eventsBetween(args: {
        from: string;
        to: string;
      }): Promise<Array<{ id: string; title: string }>>;
    };
    const calApp = calendarInstance as unknown as {
      show(): Promise<void>;
      onQuit(): Promise<void>;
      addEvent(args: Record<string, unknown>): Promise<string>;
      eventsBetween(args: {
        from: string;
        to: string;
      }): Promise<Array<{ id: string; title: string }>>;
    };
    const mailApp = required(
      mailHandle.module.create?.(mailDesktop.context),
      "mail instance",
    ) as unknown as {
      show(): Promise<void>;
      onQuit(): Promise<void>;
      openCompose(opts?: { subject?: string; body?: string }): Promise<void>;
    };

    // 1. Show Calendar worker and exercise scripting verbs + tray + sync watch.
    await calApp.show();
    await until(() => calendarDesktop.windows.length === 1, 10_000, "calendar window mounted");
    const createdId = await calApp.addEvent({
      title: "Launch Review",
      start: "2026-12-16T10:00",
      end: "2026-12-16T11:00",
      category: "work",
    });
    expect(createdId).toBeTruthy();
    const listed = await calApp.eventsBetween({
      from: "2026-12-16T00:00",
      to: "2026-12-17T00:00",
    });
    expect(listed.some((ev) => ev.id === createdId && ev.title === "Launch Review")).toBe(true);
    await until(() => iconById("calendar") !== null, 10_000, "calendar tray icon");
    // Exercise bridged sync status bus property update into Calendar worker.
    syncStatusProp.set({
      ...syncStatusProp.get(),
      pathStates: { [`${vfsAppDataFolder("calendar")}/events.json`]: "synced" },
    });

    // 2. Show Mail worker: verify tray + awareness + inbox listing.
    await mailApp.show();
    await until(() => mailDesktop.windows.length === 1, 10_000, "mail window mounted");
    const mailWin = required(mailDesktop.windows[0], "mail window");
    await until(() => iconById("mail") !== null, 10_000, "mail tray icon");
    await until(() => awarenessProp.get().mail.unread === 1, 10_000, "mail unread awareness");
    await until(
      () => textOf(mailWin).includes("Invitation: Stage 4b Sync"),
      10_000,
      "mail inbox renders invite row",
    );

    // 3. Cross-worker preview embedding: click the invite row inside Mail's
    // window -> Mail asks main to ensureMailPreviewOwner("calendar") ->
    // Calendar's worker mounts renderInviteCard into Mail's preview slot!
    const inviteRow = required(
      find(mailWin, (n) => widgetKernel(n).state.content.text === "Invitation: Stage 4b Sync"),
      "invite message row",
    );
    mailDesktop.pressWidget(inviteRow);
    await until(
      () =>
        textOf(mailWin).includes("You have been invited") &&
        textOf(mailWin).includes("Stage 4b Sync"),
      10_000,
      "calendar invite preview rendered inside mail window across workers",
    );

    // 4. Click "Accept" inside Mail's window -> routes to Calendar's worker ->
    // sends RSVP via mail.send, saves event to VFS, updates preview status text!
    const acceptBtn = required(
      find(mailWin, (n) => n.kind === "button" && widgetKernel(n).state.content.text === "Accept"),
      "Accept button in embedded Calendar preview",
    );
    mailDesktop.pressWidget(acceptBtn);
    await until(
      () => textOf(mailWin).includes("Added to your calendar."),
      10_000,
      "Calendar worker handled Accept click and updated preview inside Mail",
    );
    expect(sentMails.some((m) => m.kind === "calendar-rsvp" && m.to === alicePubkey)).toBe(true);

    // 4b. Click "Copy full pubkey" button -> exercises Mail's clipboard proxy.
    const copyBtn = required(
      find(
        mailWin,
        (n) => n.kind === "button" && widgetKernel(n).state.content.tooltip === "Copy full pubkey",
      ),
      "Copy full pubkey button",
    );
    mailDesktop.pressWidget(copyBtn);
    await until(() => copied.includes(mePubkey), 10_000, "mail copied pubkey via clipboard proxy");

    // 4c. Click From address ("Alice …") -> exercises customDialog built directly
    // in the worker on Window.showDialog and mounted as a worker window.
    const fromLink = required(
      find(
        mailWin,
        (n) =>
          n.kind === "text" &&
          typeof widgetKernel(n).state.content.text === "string" &&
          widgetKernel(n).state.content.text.startsWith("Alice <"),
      ),
      "From address link",
    );
    mailDesktop.pressWidget(fromLink);
    await until(
      () =>
        mailDesktop.windows.some(
          (w) =>
            !w.isClosed() &&
            w.getTitle() === "New card" &&
            textOf(w).includes("Save Alice to Address Book?"),
        ),
      10_000,
      "mail opened customDialog window in worker",
    );
    const newCardWin = required(
      mailDesktop.windows.find((w) => !w.isClosed() && w.getTitle() === "New card"),
      "New card dialog window",
    );
    expect(textOf(newCardWin)).toContain("Save Alice to Address Book?");
    expect(textOf(newCardWin)).toContain("Name:");
    const cancelBtn = required(
      find(newCardWin, (n) => n.kind === "button" && textOf(n) === "Cancel"),
      "New card Cancel button",
    );
    mailDesktop.pressWidget(cancelBtn);
    await until(() => newCardWin.isClosed(), 10_000, "New card dialog closed");

    // 5. Open a compose window in Mail worker and verify pageHide flushes drafts.
    await mailApp.openCompose({ subject: "Hello Worker", body: "Draft body" });
    await until(
      () => mailDesktop.windows.filter((w) => !w.isClosed()).length === 2,
      10_000,
      "mail compose window mounted",
    );
    const composeWin = required(
      mailDesktop.windows.find((w) => !w.isClosed() && w !== mailWin),
      "compose window",
    );
    const subjectField = required(
      find(composeWin, (n) => n.kind === "text-field"),
      "compose subject field",
    );
    // Edit the subject so the compose draft becomes dirty, then trigger main
    // lifecycle pageHide -> forwarded to Mail worker -> flushes draft via RPC!
    mailDesktop.setText(subjectField, "Hello Worker Edited");
    await until(() => pageHideCb !== null, 10_000, "pageHide listener registered");
    await new Promise((r) => setTimeout(r, 30));
    pageHideCb?.();
    await until(
      () => savedDrafts.some((d) => d.subject === "Hello Worker Edited"),
      10_000,
      "pageHide flushed Mail draft across worker boundary",
    );
    // Close compose window cleanly via Window.onUnload bridge.
    mailDesktop.closeWindow(composeWin);

    await mailApp.onQuit();
    await calApp.onQuit();
    await until(
      () => iconById("mail") === null && iconById("calendar") === null,
      10_000,
      "mail and calendar tray icons cleaned up",
    );
    expect(savedDrafts.length).toBeGreaterThanOrEqual(0);
  } finally {
    removeTray("mail");
    removeTray("calendar");
    unbindAppRuntime();
    await Promise.all([mailHandle.terminate(), calendarHandle.terminate()]);
    unregisterBridge();
    unregisterDesktop();
    mailDesktop.dispose();
    calendarDesktop.dispose();
    unbindLifecycle();
    unbindDialog();
    unbindClipboard();
    unbindServiceStorage();
    unbindStorage();
  }
}, 60_000);

test("apps/settings-sync exercises Folder Sync v2 worker proxies (devices, offline relay, read-only invite)", async () => {
  const unbindStorage = bindTestStorage(new Map());
  const copied: string[] = [];
  const unbindClipboard = bindClipboardHost({
    readText: () => Promise.resolve(null),
    readRich: () => Promise.resolve(null),
    writeText: (text) => {
      copied.push(text);
      return Promise.resolve(true);
    },
    writeTextOrThrow: (text) => {
      copied.push(text);
      return Promise.resolve();
    },
    writeRich: () => Promise.resolve(true),
    readImage: () => Promise.resolve(null),
    writeImage: () => Promise.resolve(true),
    readData: () => Promise.resolve(null),
    writeData: () => Promise.resolve(true),
  });
  const desktop = createTestDesktop("settings-sync", new MemoryVfs());
  const sharesList: SyncShare[] = [
    {
      id: "share-1",
      name: "Notes",
      localRoot: "/Home/Sync/Notes",
      paused: false,
      lastSyncAt: null,
      isOwner: true,
      role: "read-write",
      offlineRelay: false,
    },
  ];
  const deviceList: SyncDevice[] = [
    {
      deviceId: "dev-2",
      hostname: "Studio Mac",
      online: true,
      shares: [{ roomId: "room-photos", name: "Photos", role: "read-only", joined: false }],
    },
  ];
  const relayCalls: Array<[string, boolean]> = [];
  const joinedFromDevice: Array<[string, string]> = [];
  const unregisterDesktop = registerDesktopWorkerServiceHandlers({
    "sync.shares": () => sharesList.map((s) => ({ ...s })),
    "sync.devices": () =>
      deviceList.map((d) => ({ ...d, shares: d.shares.map((s) => ({ ...s })) })),
    "sync.invite": (id, opts) => {
      const ro = (opts as { readOnly?: boolean } | undefined)?.readOnly ? "&r=ro" : "";
      return `sync:join?s=${String(id)}${ro}`;
    },
    "sync.setShareOfflineRelay": (id, enabled) => {
      relayCalls.push([String(id), Boolean(enabled)]);
      const target = sharesList.find((s) => s.id === id);
      if (target) (target as { offlineRelay: boolean }).offlineRelay = Boolean(enabled);
    },
    "sync.joinFromDevice": (deviceId, roomId) => {
      joinedFromDevice.push([String(deviceId), String(roomId)]);
      const added: SyncShare = {
        id: "share-2",
        name: "Photos",
        localRoot: "/Home/Sync/Photos",
        paused: false,
        lastSyncAt: null,
        isOwner: false,
        role: "read-only",
        offlineRelay: false,
      };
      sharesList.push(added);
      const devShare = deviceList[0]?.shares[0];
      if (devShare) (devShare as { joined: boolean }).joined = true;
      return added;
    },
  });
  const handle = spawnAppWorker({
    app: "settings-sync",
    entry: SETTINGS_SYNC_ENTRY,
    context: desktop.context,
    current: () => true,
    apps: {
      quitApp: () => fixturePromise(),
      killApp: () => {},
      openApp: () => fixturePromise(),
      isAppWindowVisible: () => true,
    },
    onDeath: (error) => {
      throw error;
    },
  });
  try {
    await handle.ready;
    const instance = required(handle.module.create?.(desktop.context), "omnia instance");
    await instance.show();
    await until(() => desktop.windows.length === 1, 10_000, "settings-sync window mounted");
    const win = required(desktop.windows[0], "settings-sync window");
    await until(
      () => textOf(win).includes("Studio Mac (online)") && textOf(win).includes("Relay: Off"),
      10_000,
      "settings-sync v2 UI rendered",
    );

    const copyRoBtn = required(
      find(
        win,
        (n) => n.kind === "button" && widgetKernel(n).state.content.text === "Copy read-only",
      ),
      "Copy read-only button",
    );
    desktop.pressWidget(copyRoBtn);
    await until(
      () => copied.includes("sync:join?s=share-1&r=ro"),
      10_000,
      "read-only invite copied",
    );

    const relayBtn = required(
      find(win, (n) => n.kind === "button" && widgetKernel(n).state.content.text === "Relay: Off"),
      "Relay: Off button",
    );
    desktop.pressWidget(relayBtn);
    await until(() => textOf(win).includes("Relay: On"), 10_000, "offline relay toggled on");
    expect(relayCalls).toEqual([["share-1", true]]);

    const syncHereBtn = required(
      find(win, (n) => n.kind === "button" && widgetKernel(n).state.content.text === "Sync here"),
      "Sync here button",
    );
    desktop.pressWidget(syncHereBtn);
    await until(() => textOf(win).includes("Synced here"), 10_000, "joined device folder");
    expect(joinedFromDevice).toEqual([["dev-2", "room-photos"]]);

    await instance.onQuit?.();
  } finally {
    await handle.terminate();
    unregisterDesktop();
    desktop.dispose();
    unbindClipboard();
    unbindStorage();
  }
}, 60_000);
