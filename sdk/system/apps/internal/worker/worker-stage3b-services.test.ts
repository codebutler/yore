// End-to-end worker tests for Stage 3b Settings panels (`settings-display`,
// `settings-network`, `settings-yorenet`) and the bridged system bus + host
// service proxies (#2703). Every test spawns a real Bun Worker against a
// RecordingRenderer + fake desktop environment so protocol messages, bridged
// bus signals/properties, overlays, and RPCs all cross a real worker boundary.

import { expect, test } from "bun:test";
import { RecordingRenderer, type WidgetNode } from "../../../../gui/widget-kernel.ts";
import { Window, windowSystem } from "../../../../gui/internal/widgets/window.ts";
import { UiEnvironment } from "../../../../platform/ui-environment.ts";
import { UiKeyboard } from "../../../../platform/ui-keyboard.ts";
import type { KeyboardRegistrationPort } from "../../../../platform/keyboard.ts";
import { themePalette } from "../../../../platform/theme-palette.ts";
import { registerWindowEffects } from "../../../../platform/renderer/window-effects.ts";
import { coreMonoFont } from "../../../../platform/font-assets.ts";
import { widgetKernel } from "../../../../gui/internal/widget-kernel-access.ts";
import { memoryWidgetState } from "../../../../gui/internal/host-services.ts";
import { bindTestStorage } from "../../../../platform/storage-test-fixture.ts";
import { bindClipboardHost } from "../../../../platform/clipboard.ts";
import { emit as busEmit, on as busOn, property as busProperty } from "../../../bus.ts";
import { desktopPicture } from "../../../appearance.ts";
import { TOPIC_FX_CHANGED } from "../../../appearance/internal/window-effects.ts";
import { snapEnabled } from "../../../windows/internal/window-snap-prefs.ts";
import { setDialogWorkerTransport } from "../../../dialog/internal/transport.ts";
import { DEFAULT_CONFIG } from "../../../vnet/internal/config.ts";
import { appleTalkStatus } from "../../../appletalk.ts";
import { smbStatus } from "../../../smb.ts";
import type { AppFactoryContext, AppWindowContext } from "../app-registry-types.ts";
import type { WindowManifest } from "../../../windows/internal/window-mount-contract.ts";
import { spawnAppWorker, type AppWorkerOptions } from "./app-worker-client.ts";
import {
  registerDesktopWorkerServiceHandlers,
  registerDesktopWorkerStateBridge,
  type DesktopWorkerStateEmitter,
} from "./worker-service-handlers.ts";
import { fixturePromise } from "../../../../std/testing/promise.ts";
import { required, requiredProperty } from "../../../../std/testing/required.ts";
import {
  vfsAppDataFolder,
  vfsAppDataRoot,
  vfsFolder,
} from "../../../files/internal/vfs-folders.ts";
import type {
  WorkerRemoteDesktopState,
  WorkerVnetState,
  WorkerWebRequestLogEntry,
  WorkerWebRequestLogSnapshot,
} from "../../../../gui/internal/app-worker-protocol.ts";

const DISPLAY_ENTRY = new URL("../../../../../apps/settings-display/index.ts", import.meta.url)
  .href;
const NETWORK_ENTRY = new URL("../../../../../apps/settings-network/index.ts", import.meta.url)
  .href;
const YORENET_ENTRY = new URL("../../../../../apps/settings-yorenet/index.ts", import.meta.url)
  .href;

async function until(condition: () => boolean, ms = 15_000): Promise<void> {
  const started = Date.now();
  while (!condition()) {
    if (Date.now() - started > ms) throw new Error("condition not met in time");
    await new Promise((resolve) => setTimeout(resolve, 5));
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
    const t = widgetKernel(n).state.content.text;
    if (typeof t === "string" && t) parts.push(t);
    for (const child of n.childNodes) walk(child);
  };
  walk(node);
  return parts.join(" ").replace(/\s+/g, " ");
}

interface TestDesktop {
  readonly renderer: RecordingRenderer;
  readonly windows: Window[];
  readonly overlays: WidgetNode[];
  readonly openedApps: Array<{ id: string; args: unknown[] }>;
  readonly readUrls: string[];
  readonly context: AppFactoryContext;
  hasKeyboardGrab(): boolean;
  pressKey(key: string, code?: string): boolean;
  pressWidget(node: WidgetNode): void;
  toggleCheckbox(node: WidgetNode, checked: boolean): void;
  dispose(): void;
}

function createTestDesktop(
  app: string,
  options: {
    readonly existingPaths?: ReadonlySet<string>;
  } = {},
): TestDesktop {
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
        rect: { left: 20, top: 40, width: 246, height: 140, right: 266, bottom: 180 },
      };
    }
    return result;
  };
  const windows: Window[] = [];
  const overlays: WidgetNode[] = [];
  const openedApps: Array<{ id: string; args: unknown[] }> = [];
  const readUrls: string[] = [];
  const keyboard = new UiKeyboard();
  let activeRegistrations = 0;

  const wrappedKeyboard: KeyboardRegistrationPort = {
    push(name, handler, opts) {
      activeRegistrations++;
      const release = keyboard.push(name, handler, opts);
      return () => {
        activeRegistrations--;
        release();
      };
    },
    pushRoute(name, factory, opts) {
      activeRegistrations++;
      const release = keyboard.pushRoute(name, factory, opts);
      return () => {
        activeRegistrations--;
        release();
      };
    },
  };

  const env = new UiEnvironment(
    {
      geometry: {
        read: () => ({ width: 1024, height: 768, scale: 1 }),
        subscribe: () => () => {},
      },
      preferences: {
        read: () => ({
          palette: themePalette("dark"),
          colorScheme: "dark",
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
      keyboard: wrappedKeyboard,
      assets: {
        read: () => Promise.reject(new Error("No test assets")),
      },
      fonts: { ready: () => Promise.resolve() },
      links: { open: () => {} },
    },
    (rootNode, environment, options) => {
      const mount = widgetKernel(rootNode).mount(renderer, "desktop", environment, options);
      const isOverlay = !(rootNode instanceof Window);
      if (isOverlay) overlays.push(rootNode);
      const removeOverlay = (): void => {
        if (!isOverlay) return;
        const i = overlays.indexOf(rootNode);
        if (i >= 0) overlays.splice(i, 1);
      };
      return {
        flush: () => {
          mount.flush();
        },
        unmount: () => {
          removeOverlay();
          mount.unmount();
        },
        dispose: () => {
          removeOverlay();
          mount.dispose();
        },
      };
    },
    () => {
      keyboard.dispose();
    },
  );
  env.attachHostServices({ widgetState: memoryWidgetState() });

  const winCtx: AppWindowContext = {
    mount: async (manifest: WindowManifest) => {
      const existing = manifest.singleton ? windows[0] : undefined;
      if (existing) return existing;
      const win = new Window({ frame: { name: manifest.title } });
      const mounted = env.mount(win, { surface: "desktop" });
      windowSystem(win).reveal(false);
      windows.push(win);
      await manifest.setup?.(win);
      win.own(() => {
        const i = windows.indexOf(win);
        if (i >= 0) windows.splice(i, 1);
        mounted.dispose();
      });
      return win;
    },
    windows: () => [...windows],
    frontmost: () => windows.at(-1) ?? null,
    show: (win) => {
      windowSystem(win).applyFrameState({ visible: true, minimized: false, active: true });
    },
    hide: (win) => {
      windowSystem(win).applyFrameState({ visible: false, minimized: true, active: false });
    },
    close: (win) =>
      fixturePromise(() => {
        win.dispose();
        return true;
      }),
    onBeforeClose: () => () => {},
  };

  const context = {
    appId: app,
    program: { title: app, path: "", app, end: () => {} },
    windows: winCtx,
    vfs: {
      folder: (name: Parameters<typeof vfsFolder>[0]) => vfsFolder(name),
      appDataFolder: (id: string) => vfsAppDataFolder(id),
      appDataRoot: () => vfsAppDataRoot(),
      stat: (path: string) =>
        fixturePromise(() =>
          options.existingPaths && !options.existingPaths.has(path)
            ? null
            : { path, name: path.split("/").pop() ?? path, type: "file" },
        ),
      list: () => fixturePromise(() => []),
      readURL: (path: string) =>
        fixturePromise(() => {
          readUrls.push(path);
          return `blob:test/${encodeURIComponent(path)}`;
        }),
    },
    catalog: { list: () => [] },
    content: { readText: () => Promise.reject(new Error("no content")) },
    urls: { openHttp: () => fixturePromise(() => ({ ok: true as const })) },
    lifecycle: { onSuspend: () => () => {} },
  } as unknown as AppFactoryContext;

  return {
    renderer,
    windows,
    overlays,
    openedApps,
    readUrls,
    context,
    hasKeyboardGrab: () => activeRegistrations > 0,
    pressKey(key, code = key) {
      const result = keyboard.dispatch({
        key,
        code,
        keyCode: 0,
        location: 0,
        repeat: false,
        composing: false,
        kind: "down",
        ctrl: false,
        meta: false,
        alt: false,
        shift: false,
        inText: false,
        inLocalControl: false,
        inMultilineText: false,
        preventDefault() {},
        consume() {},
      });
      return result.propagation === "stop";
    },
    pressWidget(node) {
      let rootNode = node;
      while (rootNode.parent) rootNode = rootNode.parent;
      const tree = renderer.mounts.find((m) => m.root.id === rootNode.id) ?? renderer.mounts.at(-1);
      renderer.emit(
        {
          type: "press",
          id: node.id,
          button: 0,
          clientX: 10,
          clientY: 10,
          clickCount: 1,
          bounds: { left: 10, top: 10, width: 100, height: 24, right: 110, bottom: 34 },
          modifiers: { shift: false, alt: false, ctrl: false, meta: false },
        },
        tree,
      );
    },
    toggleCheckbox(node, checked) {
      let rootNode = node;
      while (rootNode.parent) rootNode = rootNode.parent;
      const tree = renderer.mounts.find((m) => m.root.id === rootNode.id) ?? renderer.mounts.at(-1);
      renderer.emit({ type: "change", id: node.id, checked }, tree);
    },
    dispose() {
      for (const win of windows.slice()) win.dispose();
      env.dispose();
    },
  };
}

function defaultApps(
  openedApps?: Array<{ id: string; args: unknown[] }>,
): AppWorkerOptions["apps"] {
  return {
    quitApp: () => fixturePromise(() => {}),
    killApp: () => {},
    openApp: (id, ...args) =>
      fixturePromise(() => {
        openedApps?.push({ id, args });
      }),
    isAppWindowVisible: () => true,
  };
}

test("settings-display bridges desktopPicture, fx bus, snap, effectsAvailable, typography RPC, popover, and Image.file", async () => {
  const values = new Map<string, string>();
  const storage = bindTestStorage(values);
  const desktop = createTestDesktop("settings-display");
  const releaseEffects = registerWindowEffects({
    sheet: () => fixturePromise(() => false),
    hostsEnabled: () => true,
    flip: (_w, _t, _d, done) => {
      done();
    },
    genieMinimize: () => fixturePromise(() => false),
    genieRestore: () => fixturePromise(() => false),
    dissolve: () => {},
    reveal: () => fixturePromise(() => false),
    morphResize: (_w, apply) =>
      fixturePromise(() => {
        apply();
      }),
    wobble: () => null,
  });

  // Seed desktopPicture on main's bus BEFORE spawning the worker.
  desktopPicture.set({ path: "/System/Pictures/Earthrise.jpg", fit: "fill" });
  const fxEvents: unknown[] = [];
  const offFx = busOn(TOPIC_FX_CHANGED, (payload) => {
    fxEvents.push(payload);
  });

  const handle = spawnAppWorker({
    app: "settings-display",
    entry: DISPLAY_ENTRY,
    context: desktop.context,
    current: () => true,
    apps: defaultApps(),
    onDeath: (err) => {
      console.error("worker died:", err);
    },
  });

  try {
    await handle.ready;
    const app = requiredProperty(handle.module, "create", "display create").create(desktop.context);
    await requiredProperty(app, "show", "display show").show();

    await until(() => desktop.windows.length === 1 && textOf(desktop.windows[0]).includes("Theme"));
    const win = desktop.windows[0];

    // 1. Click "Green" accent swatch -> persisted to main storage.
    const greenSwatch = required(
      find(win, (n) => widgetKernel(n).state.semantics.label === "Green"),
      "Green accent swatch",
    );
    desktop.pressWidget(greenSwatch);
    await until(() => values.get("yore.accent") === "green");
    expect(values.get("yore.accent")).toBe("green");

    // 2. Open Terminal font picker popover and change font via Select overlay -> main coreMonoFont updates.
    const termFontBtn = required(
      find(win, (n) => widgetKernel(n).state.semantics.label === "Choose terminal font"),
      "Terminal font picker button",
    );
    desktop.pressWidget(termFontBtn);
    await until(
      () =>
        desktop.overlays.length === 1 &&
        textOf(desktop.overlays[0]).includes("Aa Bb") &&
        !widgetKernel(desktop.overlays[0]).state.semantics.inert,
    );
    const popover = desktop.overlays[0];
    // DesktopArea is mirrored into the worker, so Popover.#place() uses real workArea bounds.
    const popLayout = widgetKernel(popover).state.layout;
    expect(popLayout.maxWidth?.unit === "px" ? popLayout.maxWidth.value : 0).toBeGreaterThan(100);
    expect(popLayout.maxHeight?.unit === "px" ? popLayout.maxHeight.value : 0).toBeGreaterThan(100);
    const fontSelect = required(
      find(popover, (n) => widgetKernel(n).state.semantics.role === "button"),
      "Font family select inside popover",
    );
    desktop.pressWidget(fontSelect);
    // The worker posts the menu's overlay and its keyboard grab as two
    // messages, and the popover's grab (Escape only) is already here, so
    // "a grab exists" does not mean the menu's keys are forwarded yet. Press
    // until the grab claims the key: an unclaimed press reaches nothing.
    await until(() => desktop.overlays.length === 2 && desktop.hasKeyboardGrab());
    await until(() => desktop.pressKey("ArrowDown"));
    expect(desktop.pressKey("Enter")).toBe(true);
    await until(() => values.get("yore.monospaceFont") !== undefined);
    expect(coreMonoFont()).toBe(values.get("yore.monospaceFont"));

    // Close popover with Escape before switching tabs.
    desktop.pressKey("Escape");
    await until(() => desktop.overlays.length === 0);

    // 3. Switch to Desktop tab -> sees seeded desktopPicture + Image.file resolves readURL.
    const desktopTab = required(
      find(
        win,
        (n) => widgetKernel(n).state.semantics.role === "tab" && textOf(n).trim() === "Desktop",
      ),
      "Desktop tab",
    );
    desktop.pressWidget(desktopTab);
    await until(() => desktop.readUrls.includes("/System/Pictures/Earthrise.jpg"));
    const previewImg = required(
      find(
        win,
        (n) =>
          n.kind === "image" &&
          widgetKernel(n).state.content.imageSource ===
            "blob:test/%2FSystem%2FPictures%2FEarthrise.jpg",
      ),
      "Desktop picture preview image",
    );
    expect(widgetKernel(previewImg).state.content.imageSource).toBe(
      "blob:test/%2FSystem%2FPictures%2FEarthrise.jpg",
    );

    // 4. Switch to Windows tab -> effectsAvailable=true (no unsupported note), UI sounds emits bus signal, snap updates main snapEnabled().
    const windowsTab = required(
      find(
        win,
        (n) => widgetKernel(n).state.semantics.role === "tab" && textOf(n).trim() === "Windows",
      ),
      "Windows tab",
    );
    desktop.pressWidget(windowsTab);
    await until(() => textOf(win).includes("Snap windows to grid"));
    expect(textOf(win)).not.toContain("can't draw windows as textures");

    const uiSoundsBox = required(
      find(win, (n) => n.kind === "checkbox" && textOf(n).includes("UI sounds")),
      "UI sounds checkbox",
    );
    desktop.toggleCheckbox(uiSoundsBox, true);
    await until(() => fxEvents.length > 0);
    expect(fxEvents[0]).toEqual({ name: "uiSounds", on: true });

    const snapBox = required(
      find(win, (n) => n.kind === "checkbox" && textOf(n).includes("Snap windows to grid")),
      "Snap checkbox",
    );
    expect(snapEnabled()).toBe(true);
    desktop.toggleCheckbox(snapBox, false);
    await until(() => !snapEnabled());
    expect(snapEnabled()).toBe(false);
  } finally {
    await handle.terminate();
    offFx();
    desktopPicture.set(null);
    releaseEffects();
    desktop.dispose();
    storage();
  }
}, 60_000);

test("settings-network bridges vnet state, TOPIC_VNET_STATE bus signal, setConfig/disable RPCs, and write-clipboard", async () => {
  const storage = bindTestStorage();
  const desktop = createTestDesktop("settings-network");

  let currentConfig = { ...DEFAULT_CONFIG };
  let currentStatus: Record<string, unknown> = {
    enabled: true,
    gateway: "10.0.2.1",
    gateway6: "fdcb:0:0:2::1",
    prefix6: "fdcb:0:0:2::/64",
    gateway6Auto: true,
    identityAddress: null,
    dhcpServerEnabled: true,
    routerAdvertisementsEnabled: true,
    wan6: "fdcb:0:0:2::2",
    cidr: "10.0.2.1/24",
    ports: [{ id: "port-1", mac: "52:54:00:00:00:11", attached: true, waiting: false }],
    hostStation: null,
    services: [
      { protocol: "tcp", port: 80, label: "Web Site", listening: true },
      { protocol: "tcp", port: 25, label: "mail smtp", listening: true },
      { protocol: "tcp", port: 587, label: "mail smtp", listening: true },
    ],
    leases: [],
    wan: null,
    wanError: null,
    yore6: null,
  };
  const vnetCalls: string[] = [];
  const writeStopChecks: string[] = [];

  const releaseHandlers = registerDesktopWorkerServiceHandlers({
    "vnet.setConfig": (next) => {
      vnetCalls.push("setConfig");
      currentConfig = { ...(next as typeof DEFAULT_CONFIG) };
      return { config: currentConfig, status: currentStatus };
    },
    "vnet.disable": () => {
      vnetCalls.push("disable");
      currentStatus = { ...currentStatus, enabled: false, gateway: null };
      busEmit("vnet:state", currentStatus);
      return { config: currentConfig, status: currentStatus };
    },
    "vnet.enable": () => {
      vnetCalls.push("enable");
      currentStatus = { ...currentStatus, enabled: true, gateway: "10.0.2.1" };
      busEmit("vnet:state", currentStatus);
      return { config: currentConfig, status: currentStatus };
    },
    "vnet.applyWanPrefs": () => {
      vnetCalls.push("applyWanPrefs");
      return { error: null, state: { config: currentConfig, status: currentStatus } };
    },
    "appletalk.confirmWritesStop": (action) => {
      writeStopChecks.push(`appletalk:${String(action)}`);
      return true;
    },
    "smb.confirmWritesStop": (action) => {
      writeStopChecks.push(`smb:${String(action)}`);
      return true;
    },
  });

  const releaseBridge = registerDesktopWorkerStateBridge({
    readInitState: () => ({
      vnet: { config: currentConfig, status: currentStatus } satisfies WorkerVnetState,
      yorenetRelayCount: 0,
      remoteDesktop: { availability: "offline", remoteControlActive: false, sessions: [] },
    }),
    attachWorker: () => ({
      refreshBeforeShow() {},
      refreshYorenetRelayCount() {},
      setWebRequestLogSubscribed() {},
      dispose() {},
    }),
  });

  const handle = spawnAppWorker({
    app: "settings-network",
    entry: NETWORK_ENTRY,
    context: desktop.context,
    current: () => true,
    apps: defaultApps(),
    onDeath: (err) => {
      console.error("worker died:", err);
    },
  });

  try {
    await handle.ready;
    const app = requiredProperty(handle.module, "create", "network create").create(desktop.context);
    await requiredProperty(app, "show", "network show").show();

    await until(
      () => desktop.windows.length === 1 && textOf(desktop.windows[0]).includes("Gateway 10.0.2.1"),
    );
    const win = desktop.windows[0];
    expect(textOf(win)).toContain("1 port, 0 leases");

    // 1. Main emits TOPIC_VNET_STATE -> worker updates its status bar live via bridged bus!
    currentStatus = {
      ...currentStatus,
      leases: [{ ip: "10.0.2.50", mac: "52:54:00:00:00:11", hostname: "linux-vm" }],
    };
    busEmit("vnet:state", currentStatus);
    await until(() => textOf(win).includes("1 port, 1 lease"));

    // 2. Click Apply -> validates and calls vnet.setConfig RPC.
    const applyBtn = required(
      find(
        win,
        (n) => widgetKernel(n).state.semantics.role === "button" && textOf(n).trim() === "Apply",
      ),
      "Apply button",
    );
    desktop.pressWidget(applyBtn);
    await until(() => vnetCalls.includes("setConfig") && textOf(win).includes("Saved."));

    // 3. Switch to Services tab and click Copy -> ShadowTree forwards write-clipboard command.
    const servicesTab = required(
      find(
        win,
        (n) => widgetKernel(n).state.semantics.role === "tab" && textOf(n).trim() === "Services",
      ),
      "Services tab",
    );
    desktop.pressWidget(servicesTab);
    await until(() => textOf(win).includes("Web Site"));
    expect(textOf(win)).toContain("10.0.2.1:25");
    expect(textOf(win)).toContain("10.0.2.1:587");
    const copyBtn = required(
      find(
        win,
        (n) => widgetKernel(n).state.semantics.role === "button" && textOf(n).trim() === "Copy",
      ),
      "Copy button",
    );
    desktop.pressWidget(copyBtn);
    await until(() =>
      desktop.renderer.commands.some(
        (cmd) => cmd.type === "write-clipboard" && cmd.text === "[fdcb:0:0:2::1]:80",
      ),
    );

    // 4. Switch back to General and disable virtual network -> checks AppleTalk/SMB then disables.
    const generalTab = required(
      find(
        win,
        (n) => widgetKernel(n).state.semantics.role === "tab" && textOf(n).trim() === "General",
      ),
      "General tab",
    );
    desktop.pressWidget(generalTab);
    await until(() => textOf(win).includes("Enable virtual network"));
    const enableBox = required(
      find(win, (n) => n.kind === "checkbox"),
      "Enable virtual network checkbox",
    );
    desktop.toggleCheckbox(enableBox, false);
    await until(
      () => vnetCalls.includes("disable") && textOf(win).includes("Virtual network disabled"),
    );
    expect(writeStopChecks).toEqual(["appletalk:Turn Network Off", "smb:Turn Network Off"]);
  } finally {
    await handle.terminate();
    releaseBridge();
    releaseHandlers();
    desktop.dispose();
    storage();
  }
}, 60_000);

test("settings-yorenet bridges fabric/sharing/remote-desktop/web services, openUrl tabs, and desktopEnvironment menu overlay", async () => {
  const storage = bindTestStorage();
  const desktop = createTestDesktop("settings-yorenet");
  const copied: string[] = [];
  const releaseClipboard = bindClipboardHost({
    readText: () => fixturePromise(() => null),
    readRich: () => fixturePromise(() => null),
    writeText: (text) =>
      fixturePromise(() => {
        copied.push(text);
        return true;
      }),
    writeTextOrThrow: (text) =>
      fixturePromise(() => {
        copied.push(text);
      }),
    readImage: () => fixturePromise(() => null),
    writeImage: () => fixturePromise(() => false),
  });
  const releaseDialogs = setDialogWorkerTransport({
    alert: () => fixturePromise(() => {}),
    confirm: () => fixturePromise(() => true),
    message: () => fixturePromise(() => null),
    prompt: () => fixturePromise(() => null),
    openFile: () => fixturePromise(() => null),
    openFiles: () => fixturePromise(() => null),
    openFolder: () => fixturePromise(() => "/Home/Photos"),
    saveFile: () => fixturePromise(() => null),
  });

  // Main-side bus properties that YoreNet panel subscribes to.
  const netStateProp = busProperty<"offline" | "connecting" | "online">(
    "yore.network.state",
    "offline",
  );
  const peerStatsProp = busProperty("yore.network.peer-stats", {
    peerCount: 0,
    roomCount: 0,
    txBytes: 0,
    rxBytes: 0,
    txMsgs: 0,
    rxMsgs: 0,
  });
  const remoteEnabledProp = busProperty("yore.remoteDesktop.enabled", false);
  netStateProp.set("offline");
  remoteEnabledProp.set(false);
  appleTalkStatus.set({
    state: "serving",
    serverName: "my-yore-box",
    address: null,
    volumes: ["Shared"],
    macs: [],
  });
  smbStatus.set({
    state: "off",
    serverName: null,
    address: null,
    shares: [],
    clients: [],
  });

  let relayCount = 0;
  let sharedPaths = ["/Shared"];
  let computerName = "my-yore-box";
  let remoteState: WorkerRemoteDesktopState = {
    availability: "ready",
    remoteControlActive: false,
    sessions: [],
  };
  const webLogEntries: WorkerWebRequestLogEntry[] = [];
  const stateEmitterRef: { current: DesktopWorkerStateEmitter | null } = { current: null };
  const webLogSnapshot = (): WorkerWebRequestLogSnapshot => ({
    log: [...webLogEntries],
    stats: {
      total: webLogEntries.length,
      last: webLogEntries.at(-1) ?? null,
      peerCount: 1,
    },
  });
  let connectCalls = 0;
  const kvStore: Record<string, unknown> = { greeting: "hello" };

  const releaseHandlers = registerDesktopWorkerServiceHandlers({
    "yorenet.ensureOnline": () => {
      connectCalls++;
      relayCount = 3;
      stateEmitterRef.current?.pushYorenetRelayCount(relayCount);
      netStateProp.set("online");
      peerStatsProp.set({
        peerCount: 2,
        roomCount: 1,
        txBytes: 2048,
        rxBytes: 4096,
        txMsgs: 4,
        rxMsgs: 6,
      });
    },
    "yorenet.disconnect": () => {
      relayCount = 0;
      stateEmitterRef.current?.pushYorenetRelayCount(0);
      netStateProp.set("offline");
    },
    "nostr.account": () => ({
      pubkey: "a".repeat(64),
      npub: "npub1testyorenetworkeridentity",
      mock: true,
    }),
    "neighbors.getIdentity": () => ({
      pubkey: "a".repeat(64),
      hostname: computerName,
      sharedPaths,
      sharingEnabled: true,
    }),
    "neighbors.getSharedPaths": () => [...sharedPaths],
    "neighbors.getSharingEnabled": () => true,
    "sharing.setComputerName": (name) => {
      computerName = String(name).trim();
      return "saved";
    },
    "sharing.shareFolder": (path) => {
      sharedPaths = [...sharedPaths, String(path)];
      return "added";
    },
    "appletalk.confirmWritesStop": () => true,
    "smb.confirmWritesStop": () => true,
    "remoteDesktop.setEnabled": (on) => {
      if (remoteState.remoteControlActive) return false;
      remoteEnabledProp.set(Boolean(on));
      return true;
    },
    "remoteDesktop.createInvite": () => "porthole:join?key=aaa&invite=tok123",
    "webStorage.kvSnapshot": () => ({ ...kvStore }),
    "webStorage.kvVersionedKeys": () => ["greeting"],
    "webStorage.kvVersions": () => [{ ts: 1700000000000, value: "prior-greeting" }],
    "webStorage.kvRestore": (k, v) => {
      kvStore[String(k)] = v;
      busEmit("yore.netweb.kv.changed", { key: k });
    },
    "webLog.clear": () => {
      webLogEntries.length = 0;
    },
  });

  const releaseBridge = registerDesktopWorkerStateBridge({
    readInitState: () => ({
      yorenetRelayCount: relayCount,
      remoteDesktop: remoteState,
      webRequestLog: webLogSnapshot(),
    }),
    attachWorker: (emitter) => {
      stateEmitterRef.current = emitter;
      return {
        refreshBeforeShow() {
          emitter.pushYorenetRelayCount(relayCount);
          emitter.pushRemoteDesktopState(remoteState);
        },
        refreshYorenetRelayCount() {
          emitter.pushYorenetRelayCount(relayCount);
        },
        setWebRequestLogSubscribed(active) {
          if (active) emitter.pushWebRequestLog(webLogSnapshot(), null, false);
        },
        dispose() {
          if (stateEmitterRef.current === emitter) stateEmitterRef.current = null;
        },
      };
    },
  });

  const handle = spawnAppWorker({
    app: "settings-yorenet",
    entry: YORENET_ENTRY,
    context: desktop.context,
    current: () => true,
    apps: defaultApps(desktop.openedApps),
    onDeath: (err) => {
      console.error("worker died:", err);
    },
  });

  try {
    await handle.ready;
    const app = requiredProperty(handle.module, "create", "yorenet create").create(desktop.context);
    await requiredProperty(app, "show", "yorenet show").show();

    await until(
      () =>
        desktop.windows.length === 1 &&
        textOf(desktop.windows[0]).includes("npub1testyorenetworkeridentity"),
    );
    const win = desktop.windows[0];
    expect(textOf(win)).toContain("Fabric offline");

    // 1. Click Connect -> yorenet.ensureOnline RPC -> bridged bus updates fabric state + relay count + status bar.
    const connectBtn = required(
      find(
        win,
        (n) => widgetKernel(n).state.semantics.role === "button" && textOf(n).trim() === "Connect",
      ),
      "Connect button",
    );
    desktop.pressWidget(connectBtn);
    await until(
      () =>
        connectCalls === 1 &&
        textOf(win).includes("Online — 3 signaling relays") &&
        textOf(win).includes("2 peers"),
    );

    // 2. openUrl("settings-yorenet:sharing") -> File Sharing tab shows AppleTalk status & shares folder via dialog RPC.
    await app.openUrl?.("settings-yorenet:sharing");
    await until(() => textOf(win).includes("serving 1 volume"));
    const addFolderBtn = required(
      find(
        win,
        (n) =>
          widgetKernel(n).state.semantics.role === "button" && textOf(n).includes("Add Folder"),
      ),
      "Add Folder button",
    );
    desktop.pressWidget(addFolderBtn);
    await until(() => textOf(win).includes("/Home/Photos"));

    // 3. openUrl("settings-yorenet:web") -> live request log push updates Overview stats, Live KV opens history menu overlay!
    await app.openUrl?.("settings-yorenet:web");
    await until(() => textOf(win).includes("Total requests"));
    const logEntry: WorkerWebRequestLogEntry = {
      time: Date.now(),
      peer: "peer12345678",
      kind: "GET",
      path: "/index.md",
      ok: true,
      ms: 4,
    };
    webLogEntries.push(logEntry);
    stateEmitterRef.current?.pushWebRequestLog(webLogSnapshot(), logEntry, true);
    await until(() => textOf(win).includes("Total requests 1"));

    // Switch to Live KV sub-view and open History menu (uses desktopEnvironment() -> worker overlay!).
    const kvTab = required(
      find(win, (n) => textOf(n).trim() === "Live KV"),
      "Live KV segment",
    );
    desktop.pressWidget(kvTab);
    await until(() => textOf(win).includes("greeting") && textOf(win).includes("hello"));
    const historyBtn = required(
      find(win, (n) => widgetKernel(n).state.content.tooltip === "History"),
      "KV History button",
    );
    desktop.pressWidget(historyBtn);
    await until(
      () => desktop.overlays.length === 1 && textOf(desktop.overlays[0]).includes("prior-greeting"),
    );
    // The menu's keyboard grab is a message of its own, after the overlay's.
    await until(() => desktop.pressKey("Escape"));
    await until(() => desktop.overlays.length === 0);

    // 4. openUrl("settings-yorenet:remote") -> copies invite via RPC + clipboard, reflects availability push.
    await app.openUrl?.("settings-yorenet:remote");
    await until(() => textOf(win).includes("Copy 10-minute invite link"));
    const inviteBtn = required(
      find(
        win,
        (n) =>
          widgetKernel(n).state.semantics.role === "button" &&
          textOf(n).includes("Copy 10-minute invite link"),
      ),
      "Copy invite button",
    );
    desktop.pressWidget(inviteBtn);
    await until(() => copied.includes("porthole:join?key=aaa&invite=tok123"));

    // Push remote-desktop availability change from main -> worker status copy updates live.
    remoteState = {
      availability: "screensaver",
      remoteControlActive: true,
      sessions: [],
    };
    stateEmitterRef.current?.pushRemoteDesktopState(remoteState);
    // Turn on remoteDesktopEnabled on main so remoteStatusText renders availability reason.
    remoteEnabledProp.set(true);
    await until(() => textOf(win).includes("paused while the screensaver is active"));

    // While remoteControlActive is true, toggling Remote Desktop sharing from the worker is refused.
    const remoteCheckbox = required(
      find(
        win,
        (n) =>
          n.kind === "checkbox" &&
          widgetKernel(n).state.content.tooltip === "Allow Remote Desktop requests",
      ),
      "Remote Desktop enabled checkbox",
    );
    desktop.toggleCheckbox(remoteCheckbox, false);
    await new Promise((r) => setTimeout(r, 80));
    expect(remoteEnabledProp.get()).toBe(true);
  } finally {
    await handle.terminate();
    netStateProp.set("offline");
    remoteEnabledProp.set(false);
    releaseBridge();
    releaseHandlers();
    releaseDialogs();
    releaseClipboard();
    desktop.dispose();
    storage();
  }
}, 60_000);
