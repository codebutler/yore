// End-to-end real-Worker tests for Stage 4a desktop apps (`usage`, `cards`,
// `help`, `viewer`) and their host-service proxies (#2703).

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
import { providePainterWorkers } from "../../../../gui/internal/painter-workers.ts";
import { bindMeshHost } from "../../../../gui/internal/mesh-host.ts";
import {
  bindPdfEngine,
  PdfOpenError,
  type PdfDocumentId,
  type PdfEngine,
} from "../../../../platform/pdf.ts";
import type {
  DrawingAppearance,
  DrawingFrame,
  DrawingSurfaceEvents,
  DrawingSurfaceSize,
  PainterWorkerHost,
} from "../../../../platform/drawing/thread.ts";
import type { MeshScene } from "../../../../platform/renderer/mesh-contract.ts";
import type { JsonValue } from "../../../../std/json-value.ts";
import { emit as busEmit, property as busProperty } from "../../../bus.ts";
import { setDialogWorkerTransport } from "../../../dialog/internal/transport.ts";
import type { AddressBookCard } from "../../../contacts/internal/model.ts";
import type { RosterEntry } from "../../../presence/internal/roster.ts";
import type { AppFactoryContext, AppWindowContext } from "../app-registry-types.ts";
import type { WindowManifest } from "../../../windows/internal/window-mount-contract.ts";
import type { WorkerAppMeta } from "../../../../gui/internal/app-worker-protocol.ts";
import { spawnAppWorker, type AppWorkerOptions } from "./app-worker-client.ts";
import { registerDesktopWorkerServiceHandlers } from "./worker-service-handlers.ts";
import { fixturePromise } from "../../../../std/testing/promise.ts";
import { required } from "../../../../std/testing/required.ts";
import {
  vfsAppDataFolder,
  vfsAppDataRoot,
  vfsFolder,
} from "../../../files/internal/vfs-folders.ts";

const USAGE_ENTRY = new URL("../../../../../apps/usage/index.ts", import.meta.url).href;
const CARDS_ENTRY = new URL("../../../../../apps/cards/index.ts", import.meta.url).href;
const HELP_ENTRY = new URL("../../../../../apps/help/index.ts", import.meta.url).href;
const VIEWER_ENTRY = new URL("../../../../../apps/viewer/index.ts", import.meta.url).href;

async function until(condition: () => boolean, ms = 15_000, label = "condition"): Promise<void> {
  const started = Date.now();
  while (!condition()) {
    if (Date.now() - started > ms) throw new Error(`${label} not met in time`);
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

interface FakeVfsEntry {
  readonly id?: string;
  readonly path: string;
  readonly name: string;
  readonly type: "folder" | "file" | "alias";
  readonly size?: number;
  readonly mime?: string;
  readonly modifiedAt?: number;
  readonly body?: string;
  readonly bytes?: Uint8Array;
}

interface TestDesktop {
  readonly renderer: RecordingRenderer;
  readonly windows: Window[];
  readonly context: AppFactoryContext;
  readonly watchHandlers: Set<(event: unknown) => void>;
  setColorScheme(mode: "light" | "dark"): void;
  pressWidget(node: WidgetNode): void;
  emitWatch(event: unknown): void;
  dispose(): void;
}

function createTestDesktop(
  app: string,
  options: {
    readonly files?: ReadonlyMap<string, FakeVfsEntry>;
    readonly dirs?: ReadonlyMap<string, readonly FakeVfsEntry[]>;
    readonly contentText?: ReadonlyMap<string, string>;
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
        rect: { left: 20, top: 40, width: 320, height: 240, right: 340, bottom: 280 },
      };
    }
    if (command.type === "canvas-surface") {
      if (command.action.type === "begin-drawing") {
        return {
          type: "canvas-drawing",
          target: { type: "drawing-command-stream", displayPaced: true },
        };
      }
      if (command.action.type === "transfer-to-worker") {
        return {
          type: "canvas-transfer",
          transfer: {
            type: "canvas-worker-transfer",
            width: command.action.width,
            height: command.action.height,
            displayPaced: true,
          },
        };
      }
    }
    return result;
  };

  let colorScheme: "light" | "dark" = "light";
  const prefListeners = new Set<() => void>();
  const keyboard = new UiKeyboard();
  const keyboardPort: KeyboardRegistrationPort = {
    push: (name, handler, opts) => keyboard.push(name, handler, opts),
    pushRoute: (name, factory, opts) => keyboard.pushRoute(name, factory, opts),
  };

  const windows: Window[] = [];
  const mounted = new Map<Window, { dispose(): void }>();
  const singletons = new Map<string, Window>();
  const instances = new Map<string, Window>();
  const beforeClose = new Map<Window, Set<() => void>>();
  const env = new UiEnvironment(
    {
      geometry: {
        read: () => ({ width: 1280, height: 800, scale: 1 }),
        subscribe: () => () => {},
      },
      preferences: {
        read: () => ({
          palette: themePalette(colorScheme),
          colorScheme,
          reducedMotion: false,
        }),
        subscribe: (listener) => {
          prefListeners.add(listener);
          return () => prefListeners.delete(listener);
        },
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
          }, 16);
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
      keyboard: keyboardPort,
      assets: {
        read: () => Promise.reject(new Error("No recording host assets")),
      },
      fonts: { ready: () => Promise.resolve() },
      links: { open: () => {} },
    },
    (rootNode) => {
      const tree = widgetKernel(rootNode).mount(renderer, undefined, env, {
        hostServices: { widgetState: memoryWidgetState() },
      });
      return {
        flush: () => {
          tree.flush();
        },
        unmount: () => {
          tree.dispose();
        },
        dispose: () => {
          tree.dispose();
        },
      };
    },
    () => {
      keyboard.dispose();
    },
  );

  const windowContext: AppWindowContext = {
    async mount(manifest: WindowManifest) {
      if (manifest.singleton) {
        const cached = singletons.get(manifest.app);
        if (cached && cached.lifecycle === "mounted") return cached;
      }
      if (manifest.instanceKey !== undefined) {
        const key = `${manifest.app}:${String(manifest.instanceKey)}`;
        const cached = instances.get(key);
        if (cached && cached.lifecycle === "mounted") return cached;
      }
      const win = new Window({
        frame: {
          name: manifest.title,
          label: manifest.label,
          minimized: manifest.minimized,
        },
      });
      const tree = widgetKernel(win).mount(renderer, undefined, env, {
        hostServices: { widgetState: memoryWidgetState() },
      });
      mounted.set(win, tree);
      windows.push(win);
      if (manifest.singleton) singletons.set(manifest.app, win);
      if (manifest.instanceKey !== undefined)
        instances.set(`${manifest.app}:${String(manifest.instanceKey)}`, win);
      win.own(() => {
        const index = windows.indexOf(win);
        if (index >= 0) windows.splice(index, 1);
        mounted.delete(win);
        if (singletons.get(manifest.app) === win) singletons.delete(manifest.app);
        if (manifest.instanceKey !== undefined) {
          const key = `${manifest.app}:${String(manifest.instanceKey)}`;
          if (instances.get(key) === win) instances.delete(key);
        }
      });
      await manifest.setup?.(win);
      tree.flush();
      return win;
    },
    windows: () => [...windows],
    frontmost: () => windows.at(-1) ?? null,
    show(win) {
      windowSystem(win).applyFrameState({ visible: true, minimized: false, active: true });
    },
    hide(win) {
      windowSystem(win).applyFrameState({ visible: false, minimized: true, active: false });
    },
    close(win) {
      for (const cb of beforeClose.get(win) ?? []) cb();
      windowSystem(win).applyFrameState({ closed: true, visible: false, active: false });
      mounted.get(win)?.dispose();
      return Promise.resolve(true);
    },
    onBeforeClose(win, cb) {
      let set = beforeClose.get(win);
      if (!set) beforeClose.set(win, (set = new Set()));
      set.add(cb);
      return () => {
        set.delete(cb);
      };
    },
  };

  const watchHandlers = new Set<(event: unknown) => void>();
  const fileMap = options.files ?? new Map<string, FakeVfsEntry>();
  const dirMap = options.dirs ?? new Map<string, readonly FakeVfsEntry[]>();
  const contentText = options.contentText ?? new Map<string, string>();

  const vfs = {
    folder: vfsFolder,
    appDataFolder: vfsAppDataFolder,
    appDataRoot: vfsAppDataRoot,
    stat: (path: string) => Promise.resolve(fileMap.get(path) ?? null),
    statById: (id: string) => {
      for (const entry of fileMap.values()) {
        if (entry.id === id) return Promise.resolve(entry);
      }
      return Promise.resolve(null);
    },
    list: (path: string) => Promise.resolve([...(dirMap.get(path) ?? [])]),
    readText: (path: string) => {
      const entry = fileMap.get(path);
      return Promise.resolve(entry?.body ?? "");
    },
    readBlob: (path: string) => {
      const entry = fileMap.get(path);
      if (!entry) return Promise.reject(new Error(`ENOENT: ${path}`));
      const bytes =
        entry.bytes ?? new TextEncoder().encode(entry.body ?? "x".repeat(entry.size ?? 0));
      return Promise.resolve(new Blob([bytes.slice()]));
    },
    readURL: (path: string) => Promise.resolve(`blob:test/${encodeURIComponent(path)}`),
    write: () => Promise.resolve({ id: "written" }),
    mkdir: () => Promise.resolve(undefined),
    watch: (_path: string, handler: (event: unknown) => void) => {
      watchHandlers.add(handler);
      return {
        cancel: () => {
          watchHandlers.delete(handler);
        },
      };
    },
  };

  const context: AppFactoryContext = {
    appId: app,
    program: { title: app, path: "", app, end: () => {} } as AppFactoryContext["program"],
    windows: windowContext,
    vfs: vfs as unknown as AppFactoryContext["vfs"],
    catalog: { list: () => [] },
    content: {
      readText: (path: string) => {
        const text = contentText.get(path);
        if (text === undefined) return Promise.reject(new Error(`missing content ${path}`));
        return Promise.resolve(text);
      },
    },
    urls: {
      openHttp: () => Promise.resolve({ disposition: "opened", target: "in-process-content" }),
    },
    lifecycle: { onSuspend: () => () => {} },
  };

  return {
    renderer,
    windows,
    context,
    watchHandlers,
    setColorScheme(mode) {
      colorScheme = mode;
      for (const listener of Array.from(prefListeners)) listener();
    },
    pressWidget(node) {
      widgetKernel(node).dispatchEvent({
        type: "press",
        id: node.id,
        pointerType: "mouse",
        button: 0,
        buttons: 1,
        clientX: 12,
        clientY: 12,
        bounds: { left: 0, top: 0, width: 80, height: 24 },
        modifiers: { ctrl: false, meta: false, alt: false, shift: false },
      } as Parameters<ReturnType<typeof widgetKernel>["dispatchEvent"]>[0]);
    },
    emitWatch(event) {
      for (const handler of Array.from(watchHandlers)) handler(event);
    },
    dispose() {
      for (const tree of Array.from(mounted.values())) tree.dispose();
      mounted.clear();
      env.dispose();
    },
  };
}

function makeWorkerOptions(
  app: string,
  entry: string,
  desktop: TestDesktop,
  overrides: Partial<AppWorkerOptions> = {},
): AppWorkerOptions {
  return {
    app,
    entry,
    context: desktop.context,
    current: () => true,
    apps: {
      quitApp: () => Promise.resolve(),
      killApp: () => undefined,
      openApp: () => Promise.resolve(),
      isAppWindowVisible: () => desktop.windows.some((w) => !w.isMinimized()),
    },
    onDeath: (err) => {
      console.error(`[test:${app}] worker died:`, err);
    },
    ...overrides,
  };
}

// ── 1. Disk Usage (`apps/usage`) ─────────────────────────────────────────

test("apps/usage scans VFS, spawns painter worker, updates theme live, and cleans up", async () => {
  const unbindStorage = bindTestStorage(new Map());
  const docsPath = `${vfsFolder("home")}/Documents`;
  const filePath = `${docsPath}/report.txt`;
  const desktop = createTestDesktop("usage", {
    files: new Map<string, FakeVfsEntry>([
      [
        vfsFolder("home"),
        { path: vfsFolder("home"), name: "Home", type: "folder", modifiedAt: 1000 },
      ],
      [docsPath, { path: docsPath, name: "Documents", type: "folder", modifiedAt: 1000 }],
      [
        filePath,
        { path: filePath, name: "report.txt", type: "file", size: 4096, modifiedAt: 1000 },
      ],
    ]),
    dirs: new Map<string, readonly FakeVfsEntry[]>([
      [
        vfsFolder("home"),
        [{ path: docsPath, name: "Documents", type: "folder", modifiedAt: 1000 }],
      ],
      [
        docsPath,
        [{ path: filePath, name: "report.txt", type: "file", size: 4096, modifiedAt: 1000 }],
      ],
    ]),
  });

  const spawnedUrls: string[] = [];
  const postedFrames: JsonValue[] = [];
  const appearances: DrawingAppearance[] = [];
  const requestedFrames: DrawingFrame[] = [];
  let attachedSurface = false;
  let terminated = false;
  let surfaceEvents: DrawingSurfaceEvents | null = null;

  providePainterWorkers((url): PainterWorkerHost => {
    spawnedUrls.push(String(url));
    return {
      thread: {
        attach(_target, _size: DrawingSurfaceSize, appearance, events) {
          attachedSurface = true;
          appearances.push(appearance);
          surfaceEvents = events;
          return 1;
        },
        resize() {},
        picture() {},
        appearance(_surface, appearance) {
          appearances.push(appearance);
        },
        detach() {},
        frame(_surface, frame) {
          requestedFrames.push(frame);
          surfaceEvents?.committed();
          surfaceEvents?.idle();
        },
      },
      post(data) {
        postedFrames.push(data);
      },
      onMessage: () => () => {},
      onError: () => () => {},
      terminate() {
        terminated = true;
      },
    };
  });

  const handle = spawnAppWorker(makeWorkerOptions("usage", USAGE_ENTRY, desktop));
  try {
    await handle.ready;
    const app = handle.module.create(desktop.context);
    await app.show();

    await until(
      () => {
        const win = desktop.windows[0];
        return !!win && textOf(win).includes("Home Folder") && textOf(win).includes("4.0 KB");
      },
      4000,
      "usage scan rendered",
    );

    const win = required(desktop.windows[0], "usage window");
    expect(spawnedUrls.length).toBe(1);
    expect(spawnedUrls[0]).toContain("chart-worker.ts");

    // Simulate the canvas laying out so CanvasPainting attaches the surface.
    const canvas = required(
      find(win, (n) => n.kind === "canvas"),
      "sunburst canvas",
    );
    widgetKernel(canvas).dispatchEvent({
      type: "resize",
      id: canvas.id,
      width: 360,
      height: 360,
    });
    await until(
      () => attachedSurface && postedFrames.length > 0 && requestedFrames.length > 0,
      4000,
      "painter worker attached and painted",
    );

    // Flip main's color scheme to dark: verify preferences sync updates the painter worker.
    const beforeAppearances = appearances.length;
    desktop.setColorScheme("dark");
    await until(() => appearances.length > beforeAppearances, 4000, "dark mode appearance push");
    expect(appearances.at(-1)?.colorScheme).toBe("dark");

    await app.onQuit?.();
    await handle.terminate();
    expect(terminated).toBe(true);
  } finally {
    providePainterWorkers(null);
    await handle.terminate();
    desktop.dispose();
    unbindStorage();
  }
});

// ── 2. Cards (`apps/cards`) ──────────────────────────────────────────────

test("apps/cards proxies contacts, live presence buddies, clipboard copy, and scripting RPCs", async () => {
  const unbindStorage = bindTestStorage(new Map());
  const clipboardWrites: string[] = [];
  const unbindClipboard = bindClipboardHost({
    readText: () => Promise.resolve(null),
    readRich: () => Promise.resolve(null),
    writeText: (text) => {
      clipboardWrites.push(text);
      return Promise.resolve(true);
    },
    writeTextOrThrow: (text) => {
      clipboardWrites.push(text);
      return Promise.resolve();
    },
    readImage: () => Promise.resolve(null),
    writeImage: () => Promise.resolve(false),
  });

  const ALICE_PK = "a".repeat(64);
  let storedCards: AddressBookCard[] = [
    {
      id: "card-alice",
      title: "Alice",
      body: "Protocol engineer",
      buddiesPubkey: ALICE_PK,
    },
  ];
  const unbindDesktop = registerDesktopWorkerServiceHandlers({
    "contacts.load": () => Promise.resolve(storedCards.map((c) => ({ ...c }))),
    "contacts.save": (cards) => {
      storedCards = (cards as AddressBookCard[]).map((c) => ({ ...c }));
      busEmit("yore.address-book.changed", undefined);
      return Promise.resolve();
    },
    "contacts.upsert": (card) => {
      const next = {
        id: "card-upserted",
        title: "",
        body: "",
        ...(card as Partial<AddressBookCard>),
      };
      storedCards.push(next);
      return Promise.resolve(next);
    },
    "contacts.remove": (id) => {
      storedCards = storedCards.filter((c) => c.id !== id);
      return Promise.resolve();
    },
  });

  const buddies = busProperty<RosterEntry[]>("yore.presence.buddies", []);
  buddies.set([]);

  const desktop = createTestDesktop("cards");
  const handle = spawnAppWorker(makeWorkerOptions("cards", CARDS_ENTRY, desktop));
  try {
    await handle.ready;
    const app = handle.module.create(desktop.context) as unknown as {
      show(): Promise<void>;
      addContact(args: { name: string; body?: string; buddiesPubkey?: string }): Promise<string>;
      openContact(args: { pubkey: string }): Promise<string | null>;
    };
    await app.show();

    await until(
      () => {
        const win = desktop.windows[0];
        return !!win && textOf(win).includes("Alice");
      },
      3000,
      "cards Alice loaded",
    );

    const win = required(desktop.windows[0], "cards window");
    // Copy Buzz pubkey should route through sdk/system/clipboard.ts → main clipboard host.
    const copyBuzzBtn = required(
      find(win, (n) => n.kind === "button" && textOf(n) === "Copy Buzz"),
      "Copy Buzz button",
    );
    desktop.pressWidget(copyBuzzBtn);
    await until(() => clipboardWrites.includes(ALICE_PK), 3000, "clipboard write ALICE_PK");
    expect(clipboardWrites).toContain(ALICE_PK);

    // Push live presence update over the bridged bus; Alice's badge light should flip to success token.
    buddies.set([
      {
        pubkey: ALICE_PK,
        ecdhPubkey: ALICE_PK,
        screenName: "Alice",
        status: "available",
        awayMsg: "",
        profile: "",
        rooms: [],
        nowPlaying: "",
        playingGame: "",
        meetingUntil: 0,
        meetingLabel: "",
        ts: Date.now(),
        peerId: "peer-alice",
      },
    ]);
    busEmit("yore.buzz.presence.changed", undefined);
    await until(
      () =>
        find(win, (n) => {
          const bg = widgetKernel(n).state.paint.background as { token?: string } | undefined;
          return bg?.token === "success";
        }) !== null,
      3000,
      "online badge success color",
    );

    // Scripting RPCs (`addContact`, `openContact`) run across the worker boundary and persist via contacts.save.
    const BOB_PK = "b".repeat(64);
    const bobId = await app.addContact({
      name: "Bob",
      body: "Systems",
      buddiesPubkey: BOB_PK,
    });
    expect(typeof bobId).toBe("string");
    await until(() => storedCards.some((c) => c.title === "Bob"), 3000, "Bob saved");
    const foundId = await app.openContact({ pubkey: BOB_PK });
    expect(foundId).toBe(bobId);
  } finally {
    buddies.set([]);
    await handle.terminate();
    desktop.dispose();
    unbindDesktop();
    unbindClipboard();
    unbindStorage();
  }
});

// ── 3. Help (`apps/help`) ────────────────────────────────────────────────

test("apps/help mirrors APPS verbs/help catalog, loads sdk-index via assets.read, and renders CodeEditor embeds", async () => {
  const unbindStorage = bindTestStorage(new Map());
  const appsCatalog: readonly WorkerAppMeta[] = [
    {
      id: "usage",
      label: "Disk Usage",
      kind: "app",
      category: "accessories",
      description: "Analyze disk usage.",
      help: "apps/usage/help.md",
      dynamic: false,
    },
    {
      id: "cards",
      label: "Cards",
      kind: "app",
      category: "personal",
      description: "Address book of contact cards.",
      help: "apps/cards/help.md",
      verbs: {
        addContact: {
          description: "Add a new contact card.",
          args: { name: { type: "string" } },
          returns: { type: "string" },
        },
      },
      dynamic: false,
    },
  ];

  const fakeSdkIndex = JSON.stringify({ version: 2, areas: [] });
  const contentText = new Map<string, string>([
    ["vendor/wren-docs/src/wren_core.c", ""],
    ["vendor/wren-docs/src/wren_core.wren", ""],
    ["vendor/wren-docs/src/wren_opt_random.wren", ""],
    ["vendor/wren-docs/src/wren_opt_meta.wren", ""],
    [
      "apps/usage/help.md",
      "# Disk Usage\n\nInspect folder sizes.\n\n```ts\nconst total = 42;\n```\n",
    ],
  ]);

  const desktop = createTestDesktop("help", { contentText });
  const handle = spawnAppWorker(
    makeWorkerOptions("help", HELP_ENTRY, desktop, {
      appsCatalog,
      readAsset: (path) => {
        if (path === "apps/help/sdk-index.json") {
          return Promise.resolve(new TextEncoder().encode(fakeSdkIndex));
        }
        return Promise.reject(new Error(`unexpected asset ${path}`));
      },
    }),
  );

  try {
    await handle.ready;
    const app = handle.module.create(desktop.context) as unknown as {
      show(opts?: { app?: string; topic?: string }): Promise<void>;
    };

    await app.show();
    await until(() => {
      const win = desktop.windows[0];
      return !!win && textOf(win).includes("Welcome to the help center");
    });

    // Scripting Reference is generated from mirrored APPS verbs metadata.
    await app.show({ topic: "scripting-ref" });
    await until(() => {
      const win = desktop.windows[0];
      return !!win && textOf(win).includes("addContact(name)");
    });

    // Deep-link into an app's help page with a TypeScript CodeEditor embed.
    await app.show({ app: "usage" });
    await until(() => {
      const win = desktop.windows[0];
      return (
        !!win &&
        textOf(win).includes("Inspect folder sizes.") &&
        find(win, (n) => n.kind === "code-editor") !== null
      );
    });
  } finally {
    await handle.terminate();
    desktop.dispose();
    unbindStorage();
  }
});

// ── 4. Viewer (`apps/viewer`) — PDF + password + followById + OBJ MeshView ──

test("apps/viewer runs PDF (password prompt + followById watch) and OBJ MeshView in a real worker", async () => {
  const unbindStorage = bindTestStorage(new Map());
  const pdfPath = "/Home/Documents/sample.pdf";
  const objPath = "/Home/Models/cube.obj";
  const objText = "v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n";

  const desktop = createTestDesktop("viewer", {
    files: new Map<string, FakeVfsEntry>([
      [
        pdfPath,
        {
          id: "inode-pdf-1",
          path: pdfPath,
          name: "sample.pdf",
          type: "file",
          mime: "application/pdf",
          bytes: new Uint8Array([0x25, 0x50, 0x44, 0x46]),
        },
      ],
      [
        objPath,
        {
          id: "inode-obj-1",
          path: objPath,
          name: "cube.obj",
          type: "file",
          mime: "model/obj",
          body: objText,
        },
      ],
    ]),
  });

  // Fake password prompt returning "secret" on first request.
  const promptMessages: string[] = [];
  const unbindDialog = setDialogWorkerTransport({
    alert: () => Promise.resolve(),
    confirm: () => Promise.resolve(true),
    message: () => Promise.resolve(null),
    prompt: (message) => {
      promptMessages.push(message);
      return Promise.resolve("secret");
    },
    openFile: () => Promise.resolve(null),
    openFiles: () => Promise.resolve(null),
    openFolder: () => Promise.resolve(null),
    saveFile: () => Promise.resolve(null),
  });

  // Fake PDF engine requiring password "secret", then returning 3 pages.
  let closedPdfDocs = 0;
  const fakePdfEngine: PdfEngine = {
    async open(_bytes, openOpts) {
      const pw = await openOpts.password(false);
      if (pw !== "secret") throw new PdfOpenError("password", "Wrong password");
      return {
        id: 77 as PdfDocumentId,
        pageSizes: [
          { width: 612, height: 792 },
          { width: 612, height: 792 },
          { width: 612, height: 792 },
        ],
        outline: () => Promise.resolve([{ title: "Chapter 1", page: 0, children: [] }]),
        pageText: (page) => Promise.resolve(`Page ${String(page + 1)} text`),
        close() {
          closedPdfDocs++;
        },
      };
    },
    rasterize: () =>
      Promise.resolve({ width: 1, height: 1, data: new Uint8ClampedArray([255, 255, 255, 255]) }),
    textRuns: () => Promise.resolve([]),
  };
  const unbindPdf = bindPdfEngine(fakePdfEngine);

  // Fake 3D mesh host capturing OBJ scenes and disposal.
  const meshScenes: MeshScene[] = [];
  let meshDisposed = false;
  const unbindMesh = bindMeshHost((_transfer, scene) => {
    meshScenes.push(scene);
    return {
      update(next) {
        meshScenes.push(next);
      },
      resize() {},
      frameDue() {},
      run() {},
      dispose() {
        meshDisposed = true;
      },
    };
  });

  const handle = spawnAppWorker(makeWorkerOptions("viewer", VIEWER_ENTRY, desktop));
  try {
    await handle.ready;
    const app = handle.module.create(desktop.context);

    // Open PDF → password round-trip → 3 pages loaded + toolbar updated to "of 3".
    await app.openFile?.({ path: pdfPath });
    const toolbarText = (win: Window) =>
      win
        .toolbarItems()
        .map((item) => {
          const content = item.getContent();
          return content ? textOf(content) : "";
        })
        .join(" ");
    await until(
      () => {
        const win = desktop.windows[0];
        return !!win && toolbarText(win).includes("of 3");
      },
      3000,
      "pdf loaded with 3 pages",
    );
    expect(promptMessages.length).toBe(1);
    expect(desktop.watchHandlers.size).toBeGreaterThan(0);

    // Click Contents tab to verify the PDF outline ("Chapter 1") crossed from main's PdfEngine.
    const pdfWin = required(desktop.windows[0], "pdf window");
    const contentsTab = required(
      find(
        pdfWin,
        (n) => textOf(n) === "Contents" && widgetKernel(n).state.interactions.press === true,
      ),
      "Contents tab",
    );
    desktop.pressWidget(contentsTab);
    await until(() => textOf(pdfWin).includes("Chapter 1"), 3000, "pdf outline Chapter 1");

    // followById rename event via vfs.watch updates the window title.
    desktop.emitWatch({ kind: "move", id: "inode-pdf-1", to: "/Home/Documents/renamed.pdf" });
    await until(() => desktop.windows[0]?.getTitle() === "renamed.pdf", 3000, "pdf renamed title");

    // Open OBJ → MeshView transfers canvas to main's mesh host with OBJ source.
    await app.openFile?.({ path: objPath });
    await until(
      () => desktop.windows.length === 2 && meshScenes.some((s) => "obj" in s.geometry),
      3000,
      "obj mesh created",
    );
    const objWin = required(desktop.windows[1], "obj window");
    expect(textOf(objWin)).toContain("cube.obj");
    const objScene = meshScenes.find((s) => "obj" in s.geometry);
    expect(objScene && "obj" in objScene.geometry ? objScene.geometry.obj : "").toContain(
      "f 1 2 3",
    );

    // followById remove event closes the PDF window and disposes its PDF doc.
    desktop.emitWatch({ kind: "remove", id: "inode-pdf-1" });
    await until(() => desktop.windows.length === 1, 3000, "pdf window closed on remove");

    await fixturePromise(() => handle.terminate());
    expect(closedPdfDocs).toBeGreaterThanOrEqual(1);
    expect(meshDisposed).toBe(true);
    expect(desktop.watchHandlers.size).toBe(0);
  } finally {
    await handle.terminate();
    desktop.dispose();
    unbindMesh();
    unbindPdf();
    unbindDialog();
    unbindStorage();
  }
});
