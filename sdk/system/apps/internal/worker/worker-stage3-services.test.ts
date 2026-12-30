// End-to-end worker tests for Glyphs (promoted off workerOptIn) and the
// Stage 3 Settings panels + host-service proxies (#2703). Every test spawns a
// real Bun Worker against a RecordingRenderer + fake desktop environment so
// protocol messages, overlay mounts, keyboard grabs, and RPC proxies all run
// across a real worker boundary.

import { YoreError } from "../../../../std/errors.ts";
import { afterEach, expect, test } from "bun:test";
import { RecordingRenderer, type WidgetNode } from "../../../../gui/widget-kernel.ts";
import { closeAllMenus } from "../../../../gui/internal/menu-engine.ts";
import { Window, windowSystem } from "../../../../gui/internal/widgets/window.ts";
import { UiEnvironment } from "../../../../platform/ui-environment.ts";
import { UiKeyboard } from "../../../../platform/ui-keyboard.ts";
import type { KeyboardRegistrationPort } from "../../../../platform/keyboard.ts";
import { themePalette } from "../../../../platform/theme-palette.ts";
import { widgetKernel } from "../../../../gui/internal/widget-kernel-access.ts";
import { memoryWidgetState } from "../../../../gui/internal/host-services.ts";
import { bindTestStorage } from "../../../../platform/storage-test-fixture.ts";
import { bindPageHost } from "../../../../platform/lifecycle.ts";
import { bindClipboardHost } from "../../../../platform/clipboard.ts";
import { bindStoragePersistence } from "../../../storage.ts";
import type { SyncShare } from "../../../sync.ts";
import {
  bindSpeechAudio,
  type SpeechAudio,
  type SpeechPlayback,
} from "../../../../platform/speech.ts";
import { setDialogWorkerTransport } from "../../../dialog/internal/transport.ts";
import { setPermissionsWorkerTransport } from "../../../scripting/internal/permissions.ts";
import { setScreensaverWorkerTransport } from "../../../screensaver/internal/policy.ts";
import type { AppFactoryContext, AppWindowContext } from "../app-registry-types.ts";
import type { WindowManifest } from "../../../windows/internal/window-mount-contract.ts";
import { spawnAppWorker, type AppWorkerOptions } from "./app-worker-client.ts";
import { registerDesktopWorkerServiceHandlers } from "./worker-service-handlers.ts";
import { fixturePromise } from "../../../../std/testing/promise.ts";
import { required, requiredProperty } from "../../../../std/testing/required.ts";
import {
  vfsAppDataFolder,
  vfsAppDataRoot,
  vfsFolder,
} from "../../../files/internal/vfs-folders.ts";

const FIXTURE_ENTRY = new URL("./app-worker.fixture.ts", import.meta.url).href;
const GLYPHS_ENTRY = new URL("../../../../../apps/glyphs/index.ts", import.meta.url).href;
const SECURITY_ENTRY = new URL("../../../../../apps/settings-security/index.ts", import.meta.url)
  .href;
const SCREENSAVER_ENTRY = new URL(
  "../../../../../apps/settings-screensaver/index.ts",
  import.meta.url,
).href;
const PACKAGES_ENTRY = new URL("../../../../../apps/settings-packages/index.ts", import.meta.url)
  .href;
const SYNC_ENTRY = new URL("../../../../../apps/settings-sync/index.ts", import.meta.url).href;
const SPEECH_ENTRY = new URL("../../../../../apps/settings-speech/index.ts", import.meta.url).href;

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
  readonly openedLinks: string[];
  readonly context: AppFactoryContext;
  readonly environment: UiEnvironment;
  hasKeyboardGrab(): boolean;
  /** Whether a worker's open overlay has a claim on keys. */
  overlayHasKeys(): boolean;
  pressKey(key: string, code?: string): boolean;
  releaseKey(key: string): void;
  /** The keys that got past every menu, to the rest of the desktop. */
  readonly typed: readonly string[];
  pressWidget(node: WidgetNode): void;
  dispose(): void;
}

function createTestDesktop(app: string): TestDesktop {
  const renderer = new RecordingRenderer();
  const windows: Window[] = [];
  const overlays: WidgetNode[] = [];
  const openedLinks: string[] = [];
  const keyboard = new UiKeyboard();
  const typed: string[] = [];
  keyboard.push(
    "another-window",
    (event) => {
      if (event.kind === "down") typed.push(event.key);
      return undefined;
    },
    { tier: "global" },
  );
  let activeRegistrations = 0;
  let overlayGrabs = 0;

  const sendKey = (kind: "down" | "up", key: string, code: string): boolean =>
    keyboard.dispatch({
      kind,
      key,
      code,
      keyCode: 0,
      location: 0,
      alt: false,
      ctrl: false,
      meta: false,
      shift: false,
      repeat: false,
      composing: false,
      inText: false,
      inLocalControl: false,
      inMultilineText: false,
      consume() {},
      preventDefault() {},
    }).propagation === "stop";

  // Delegate KeyboardRegistrationPort so tests can wait deterministically for
  // the worker's transient keyboard grab (`keyboard.push`) to arrive on main.
  const wrappedKeyboard: KeyboardRegistrationPort = {
    push(name, handler, options) {
      activeRegistrations++;
      if (name === "worker-overlay") overlayGrabs++;
      const release = keyboard.push(name, handler, options);
      return () => {
        activeRegistrations--;
        if (name === "worker-overlay") overlayGrabs--;
        release();
      };
    },
    pushRoute(name, factory, options) {
      activeRegistrations++;
      const release = keyboard.pushRoute(name, factory, options);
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
          const id = setTimeout(() => {
            cb();
          }, ms);
          return () => {
            clearTimeout(id);
          };
        },
      },
      assets: {
        read: () => fixturePromise(() => new Uint8Array()),
      },
      fonts: {
        ready: () => fixturePromise(() => undefined),
      },
      keyboard: wrappedKeyboard,
      links: {
        open: (href) => {
          openedLinks.push(href);
        },
      },
    },
    (root, environment, options) => {
      const mount = widgetKernel(root).mount(renderer, "desktop", environment, options);
      const isOverlay = !(root instanceof Window);
      if (isOverlay) overlays.push(root);
      const removeOverlay = (): void => {
        if (!isOverlay) return;
        const idx = overlays.indexOf(root);
        if (idx >= 0) overlays.splice(idx, 1);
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
  );
  env.attachHostServices({ widgetState: memoryWidgetState() });

  const windowContext: AppWindowContext = {
    async mount(manifest: WindowManifest) {
      const existing = windows.find((w) => w.getTitle() === manifest.title);
      if (existing && manifest.singleton) return existing;
      const win = new Window({
        frame: { name: manifest.title, noResize: manifest.noResize, utility: manifest.utility },
      });
      const mount = env.mount(win, { surface: "desktop" });
      windowSystem(win).reveal(false);
      windows.push(win);
      await manifest.setup?.(win);
      win.own(() => {
        const idx = windows.indexOf(win);
        if (idx >= 0) windows.splice(idx, 1);
        mount.dispose();
      });
      return win;
    },
    windows: () => windows.slice(),
    frontmost: () => windows[0] ?? null,
    show(win) {
      windowSystem(win).applyFrameState({ visible: true, minimized: false });
    },
    hide(win) {
      windowSystem(win).applyFrameState({ minimized: true });
    },
    close(win) {
      const idx = windows.indexOf(win);
      if (idx >= 0) windows.splice(idx, 1);
      win.dispose();
      return fixturePromise(() => true);
    },
    onBeforeClose: () => () => {},
  };

  const context: AppFactoryContext = {
    appId: app,
    windows: windowContext,
    vfs: {
      folder: vfsFolder,
      appDataFolder: vfsAppDataFolder,
      appDataRoot: vfsAppDataRoot,
      list: () => fixturePromise(() => []),
      write: () => fixturePromise(() => ({})),
      remove: () => fixturePromise(() => undefined),
      readText: () => fixturePromise(() => ""),
      readBytes: () => fixturePromise(() => new Uint8Array()),
      stat: () => fixturePromise(() => null),
      exists: () => fixturePromise(() => false),
      mkdir: () => fixturePromise(() => undefined),
    } as unknown as AppFactoryContext["vfs"],
    catalog: { list: () => [] },
    content: {
      readText: () => fixturePromise(() => ""),
    },
    urls: {
      openHttp: () =>
        fixturePromise(() => ({ disposition: "delegated", target: "external-os" }) as const),
    },
    lifecycle: { onSuspend: () => () => {} },
  };

  return {
    renderer,
    windows,
    overlays,
    openedLinks,
    context,
    environment: env,
    typed,
    hasKeyboardGrab: () => activeRegistrations > 0,
    overlayHasKeys: () => overlayGrabs > 0,
    pressKey: (key: string, code = key) => sendKey("down", key, code),
    releaseKey(key: string) {
      sendKey("up", key, key);
    },
    pressWidget(node: WidgetNode) {
      renderer.emit({
        type: "press",
        id: node.id,
        button: 0,
        clientX: 10,
        clientY: 10,
        clickCount: 1,
        bounds: { left: 0, top: 0, right: 80, bottom: 24, width: 80, height: 24 },
        modifiers: { shift: false, alt: false, ctrl: false, meta: false },
      });
    },
    dispose() {
      env.dispose();
      keyboard.dispose();
    },
  };
}

function defaultApps(): AppWorkerOptions["apps"] {
  return {
    quitApp: () => fixturePromise(() => {}),
    killApp: () => {},
    openApp: () => fixturePromise(() => {}),
    isAppWindowVisible: () => false,
  };
}

/** What the tests that have not ended leave to undo. */
const ends = new Set<() => Promise<void>>();

/** Undoes what a test set up, once: when it calls this at its end, or after it
 *  when it ran out of time, so that the next one starts from nothing. */
function atEnd(undo: () => Promise<void>): () => Promise<void> {
  const end = async () => {
    if (ends.delete(end)) await undo();
  };
  ends.add(end);
  return end;
}
afterEach(async () => {
  for (const end of ends) await end();
});

test("Glyphs runs in a real worker, loads icon corpus via assets.read, filters, and parks/unparks", async () => {
  const storage = bindTestStorage();
  const desktop = createTestDesktop("glyphs");
  const readPaths: string[] = [];
  const encoder = new TextEncoder();
  const manifest = {
    yore: ["alpha.svg", "arrow-left.svg"],
    yoremoji: ["smile.svg"],
  };
  const yoremojiMap = { "😀": "smile.svg" };

  const handle = spawnAppWorker({
    app: "glyphs",
    entry: GLYPHS_ENTRY,
    frameMailbox: true,
    context: desktop.context,
    current: () => true,
    apps: defaultApps(),
    onDeath: (err) => {
      console.error("worker died:", err);
    },
    readAsset: (path) =>
      fixturePromise(() => {
        readPaths.push(path);
        if (path.endsWith("manifest.json")) return encoder.encode(JSON.stringify(manifest));
        if (path.endsWith("emoji-map.json")) return encoder.encode(JSON.stringify(yoremojiMap));
        if (path.endsWith("attribution.json")) return encoder.encode("{}");
        return encoder.encode("<svg/>");
      }),
  });

  const end = atEnd(async () => {
    await handle.terminate();
    desktop.dispose();
    storage();
  });
  try {
    await handle.ready;
    const app = requiredProperty(handle.module, "create", "glyphs create").create(desktop.context);
    await requiredProperty(app, "show", "glyphs show").show();

    // Wait for the corpus to load via assets.read RPC and populate the sidebar counts.
    await until(
      () => desktop.windows.length === 1 && textOf(desktop.windows[0]).includes("3 icons"),
    );
    expect(readPaths).toContain("img/icons/manifest.json");
    expect(readPaths).toContain("img/icons/yore/yoremoji/emoji-map.json");
    expect(readPaths).toContain("img/icons/noun-project/attribution.json");

    // Verify statusbar and sidebar counts reflect all 3 icons.
    const win = desktop.windows[0];
    expect(textOf(win)).toContain("all sets · 3 icons");

    // Filter via the search input in the window toolbar.
    const findSearchInput = (): WidgetNode | null => {
      const content = win.toolbarItems()[0]?.getContent();
      return content ? find(content, (n) => n.kind === "text-field") : null;
    };
    await until(() => findSearchInput() !== null);
    const inputNode = required(findSearchInput(), "search input");
    desktop.renderer.emit({
      type: "input",
      id: inputNode.id,
      value: "arrow",
    });
    await until(() => textOf(win).includes("1 of 3 icons"));
    expect(textOf(win)).toContain("1 of 3 icons");

    // Park and unpark (simulating window hide/show).
    app.hide?.();
    await new Promise((r) => setTimeout(r, 30));
    await requiredProperty(app, "show", "glyphs reshow").show();
    await until(() => textOf(win).includes("1 of 3 icons"));
  } finally {
    await end();
  }
}, 60_000);

test("settings-security mirrors APPS metadata, loads permissions, and edits via Select overlay", async () => {
  const storage = bindTestStorage();
  const desktop = createTestDesktop("settings-security");
  const saved = new Map<string, "always" | "never">([["glyphs", "always"]]);
  const releasePerms = setPermissionsWorkerTransport({
    loadPermissions: () =>
      fixturePromise(() => Array.from(saved.entries()).map(([appId, value]) => ({ appId, value }))),
    setPermission: (key, value) =>
      fixturePromise(() => {
        if (value === "ask") saved.delete(key);
        else saved.set(key, value);
      }),
  });

  const handle = spawnAppWorker({
    app: "settings-security",
    menuAnswerMs: 15_000,
    entry: SECURITY_ENTRY,
    context: desktop.context,
    current: () => true,
    apps: defaultApps(),
    appsCatalog: [
      { id: "glyphs", label: "Glyphs", icon: "grid", kind: "app", category: "utilities" },
    ],
    onDeath: (err) => {
      console.error("worker died:", err);
    },
  });

  const end = atEnd(async () => {
    await handle.terminate();
    releasePerms();
    desktop.dispose();
    storage();
  });
  try {
    await handle.ready;
    const app = requiredProperty(handle.module, "create", "security create").create(
      desktop.context,
    );
    await requiredProperty(app, "show", "security show").show();

    await until(
      () => desktop.windows.length === 1 && textOf(desktop.windows[0]).includes("Glyphs"),
    );

    // Click the "Always" Select trigger to open the floating menu overlay.
    const win = desktop.windows[0];
    const selectTrigger = required(
      find(
        win,
        (n) => widgetKernel(n).state.semantics.role === "button" && textOf(n).trim() === "Always",
      ),
      "Always select trigger",
    );
    desktop.pressWidget(selectTrigger);

    // Overlay mounts and grabs keyboard focus.
    await until(() => desktop.overlays.length === 1 && desktop.hasKeyboardGrab());
    expect(textOf(desktop.overlays[0])).toContain("Ask");

    // Navigate twice (Always -> Never -> Ask) and press Enter via keyboard-grab.
    expect(desktop.pressKey("ArrowDown")).toBe(true);
    expect(desktop.pressKey("ArrowDown")).toBe(true);
    expect(desktop.pressKey("Enter")).toBe(true);

    // Overlay disposes and permission is forgotten through permissions.set RPC.
    await until(
      () =>
        desktop.overlays.length === 0 && !saved.has("glyphs") && !textOf(win).includes("Glyphs"),
    );
    expect(saved.size).toBe(0);
  } finally {
    await end();
  }
}, 60_000);

test("settings-screensaver mirrors eligibleSavers, PageHost saver=0, and persists config via RPC", async () => {
  const storage = bindTestStorage();
  const releasePage = bindPageHost({
    search: () => "?saver=0",
    origin: () => "http://localhost:8703",
    href: () => "http://localhost:8703/?saver=0",
    isAutomated: () => false,
    reload: () => {},
    replaceUrl: () => {},
    onFault: () => () => {},
  });
  const desktop = createTestDesktop("settings-screensaver");
  const configCalls: unknown[] = [];
  const previewCalls: unknown[] = [];
  const releaseSaver = setScreensaverWorkerTransport({
    getConfig: () => ({
      timeoutSec: 120,
      enabled: { "bouncing-logo": true, pipes: true },
      locks: true,
    }),
    setConfig: (patch) => {
      configCalls.push(patch);
    },
    previewSaver: (id) => {
      previewCalls.push(id);
      return false;
    },
    activateSaver: () => {},
    lockScreen: () => {},
    allowSaver: () => Promise.resolve(true),
  });

  const handle = spawnAppWorker({
    app: "settings-screensaver",
    menuAnswerMs: 15_000,
    entry: SCREENSAVER_ENTRY,
    context: desktop.context,
    current: () => true,
    apps: defaultApps(),
    appsCatalog: [
      { id: "bouncing-logo", label: "Bouncing Logo", icon: "bolt", kind: "screensaver" },
      { id: "pipes", label: "Pipes", icon: "pipe", kind: "screensaver" },
    ],
    eligibleSavers: ["bouncing-logo", "pipes"],
    onDeath: (err) => {
      console.error("worker died:", err);
    },
  });

  const end = atEnd(async () => {
    await handle.terminate();
    releaseSaver();
    releasePage();
    desktop.dispose();
    storage();
  });
  try {
    await handle.ready;
    const app = requiredProperty(handle.module, "create", "screensaver create").create(
      desktop.context,
    );
    await requiredProperty(app, "show", "screensaver show").show();

    await until(
      () =>
        desktop.windows.length === 1 &&
        textOf(desktop.windows[0]).includes("Bouncing Logo") &&
        textOf(desktop.windows[0]).includes("Pipes"),
    );
    const win = desktop.windows[0];

    // Preview button is disabled because PageHost reports ?saver=0.
    const previewBtn = required(
      find(
        win,
        (n) => widgetKernel(n).state.semantics.role === "button" && textOf(n).trim() === "Preview",
      ),
      "Preview button",
    );
    expect(widgetKernel(previewBtn).state.control.enabled).toBe(false);

    // Open the timeout Select ("2 minutes") and pick "5 minutes" via keyboard grab.
    const timeoutSelect = required(
      find(
        win,
        (n) =>
          widgetKernel(n).state.semantics.role === "button" && textOf(n).trim() === "2 minutes",
      ),
      "2 minutes select",
    );
    desktop.pressWidget(timeoutSelect);
    await until(() => desktop.overlays.length === 1 && desktop.hasKeyboardGrab());
    desktop.pressKey("ArrowDown");
    desktop.pressKey("Enter");
    await until(() => configCalls.length > 0 && desktop.overlays.length === 0);
    expect(configCalls[0]).toEqual({ timeoutSec: 300 });
    expect(previewCalls).toHaveLength(0);
  } finally {
    await end();
  }
}, 60_000);

test("settings-packages proxies packages.list/install/remove, storage persistence, and parented confirmDialog", async () => {
  const storage = bindTestStorage();
  const desktop = createTestDesktop("settings-packages");
  let isPersisted = false;
  let persistRequested = 0;
  const releasePersist = bindStoragePersistence({
    persisted: () => fixturePromise(() => isPersisted),
    persist: () =>
      fixturePromise(() => {
        persistRequested++;
        isPersisted = true;
        return true;
      }),
  });

  let installed = true;
  const removedIds: string[] = [];
  const confirmParents: Array<Window | undefined> = [];
  const releaseDialogs = setDialogWorkerTransport({
    alert: () => fixturePromise(() => undefined),
    confirm: (_msg, opts) =>
      fixturePromise(() => {
        confirmParents.push(opts.parent);
        return true;
      }),
    message: () => fixturePromise(() => null),
    prompt: () => fixturePromise(() => null),
    openFile: () => fixturePromise(() => null),
    openFiles: () => fixturePromise(() => null),
    openFolder: () => fixturePromise(() => null),
    saveFile: () => fixturePromise(() => null),
  });

  const releaseDesktopServices = registerDesktopWorkerServiceHandlers({
    "packages.list": () =>
      fixturePromise(() => [
        {
          id: "sample-disc",
          title: "Sample Disc",
          icon: "disc",
          kind: "iso",
          bytes: 60_000,
          version: "1",
          state: installed ? "current" : "missing",
          unavailableReason: null,
          published: true,
          installedVersion: installed ? "1" : null,
          owner: null,
          ownerTitle: "—",
          running: false,
        },
      ]),
    "packages.install": () =>
      fixturePromise(() => {
        installed = true;
        return true;
      }),
    "packages.remove": (id, told) =>
      fixturePromise(() => {
        // (Main answers with the question; the app asks it on its own window.)
        if (!told) return { title: "Sample Disc", kind: "disc", bytes: 60_000, use: null };
        removedIds.push(id as string);
        installed = false;
        return true;
      }),
  });

  const handle = spawnAppWorker({
    app: "settings-packages",
    entry: PACKAGES_ENTRY,
    context: desktop.context,
    current: () => true,
    apps: defaultApps(),
    onDeath: (err) => {
      console.error("worker died:", err);
    },
  });

  const end = atEnd(async () => {
    await handle.terminate();
    releaseDesktopServices();
    releaseDialogs();
    releasePersist();
    desktop.dispose();
    storage();
  });
  try {
    await handle.ready;
    const app = requiredProperty(handle.module, "create", "packages create").create(
      desktop.context,
    );
    await requiredProperty(app, "show", "packages show").show();

    await until(
      () =>
        desktop.windows.length === 1 &&
        textOf(desktop.windows[0]).includes("Sample Disc") &&
        textOf(desktop.windows[0]).includes("Remove"),
    );
    const win = desktop.windows[0];

    // Click "Protect My Files" to invoke storage.persist RPC.
    const keepBtn = required(
      find(
        win,
        (n) =>
          widgetKernel(n).state.semantics.role === "button" &&
          textOf(n).includes("Protect My Files"),
      ),
      "storage protection button",
    );
    const storageBand = required(
      find(win, (n) => n.childNodes.includes(keepBtn)),
      "storage protection lines",
    );
    const bandHidden = () => widgetKernel(storageBand).state.layout.hidden === true;
    await until(() => !bandHidden());
    desktop.pressWidget(keepBtn);
    await until(() => persistRequested === 1);
    // Protected files, like all files on a real disk, leave nothing to say.
    await until(bandHidden);

    // Click "Remove" to trigger parented confirmDialog + packages.remove RPC.
    const removeBtn = required(
      find(
        win,
        (n) => widgetKernel(n).state.semantics.role === "button" && textOf(n).trim() === "Remove",
      ),
      "Remove button",
    );
    desktop.pressWidget(removeBtn);
    await until(() => removedIds.includes("sample-disc") && textOf(win).includes("Install"));
    expect(confirmParents).toEqual([win]);
  } finally {
    await end();
  }
}, 60_000);

test("settings-sync proxies sync.*, promptDialog, openFolderDialog, clipboard, and string openUrl", async () => {
  const storage = bindTestStorage();
  const desktop = createTestDesktop("settings-sync");
  const copied: string[] = [];
  const releaseClipboard = bindClipboardHost({
    readText: () => fixturePromise(() => null),
    writeText: (text) =>
      fixturePromise(() => {
        copied.push(text);
        return true;
      }),
    writeTextOrThrow: (text) =>
      fixturePromise(() => {
        copied.push(text);
      }),
    readRich: () => fixturePromise(() => null),
    readImage: () => fixturePromise(() => null),
    writeImage: () => fixturePromise(() => false),
  });

  const promptParents: Array<Window | undefined> = [];
  const alerts: string[] = [];
  // Each is cancelled the first time.
  const names = [null, "Project Sync"];
  const folders = [null, "/Home", "/Home/Documents/Project"];
  const folderParents: unknown[] = [];
  const leaveAnswers = [false, true];
  const releaseDialogs = setDialogWorkerTransport({
    alert: (message) =>
      fixturePromise(() => {
        alerts.push(message);
      }),
    confirm: (message) =>
      fixturePromise(() => (message.startsWith("Leave ") ? (leaveAnswers.shift() ?? false) : true)),
    message: () => fixturePromise(() => null),
    prompt: (_msg, opts) =>
      fixturePromise(() => {
        promptParents.push(opts.parent);
        return names.shift() ?? null;
      }),
    openFile: () => fixturePromise(() => null),
    openFiles: () => fixturePromise(() => null),
    openFolder: (opts) =>
      fixturePromise(() => {
        folderParents.push(opts.parent);
        return folders.shift() ?? null;
      }),
    saveFile: () => fixturePromise(() => null),
  });

  const sharesList: Array<{ -readonly [K in keyof SyncShare]: SyncShare[K] }> = [];
  const created: unknown[] = [];
  const joinedLinks: string[] = [];
  const left: unknown[] = [];
  const relayToggles: Array<{ id: string; enabled: boolean }> = [];
  const deviceJoins: Array<{ deviceId: string; roomId: string }> = [];
  const releaseDesktopServices = registerDesktopWorkerServiceHandlers({
    "sync.shares": () => fixturePromise(() => [...sharesList]),
    "sync.createShare": (name, opts) =>
      fixturePromise(() => {
        const input = {
          name: name as string,
          localRoot:
            (opts as { localRoot?: string } | undefined)?.localRoot ?? `/Home/Sync/${String(name)}`,
        };
        created.push(input);
        const entry = {
          id: created.length === 1 ? "share-1" : "share-existing",
          name: input.name,
          localRoot: input.localRoot,
          paused: false,
          online: true,
          lastSyncAt: null,
          isOwner: true,
          role: "read-write",
          offlineRelay: false,
          question: null,
          problems: [],
        };
        sharesList.push(entry);
        return entry;
      }),
    "sync.invite": (id, opts) =>
      fixturePromise(() =>
        (opts as { readOnly?: boolean } | undefined)?.readOnly
          ? `sync:join?s=${String(id)}&k=secret&r=ro`
          : `sync:join?s=${String(id)}&k=secret`,
      ),
    "sync.joinShare": (link) =>
      fixturePromise(() => {
        if (String(link).includes("s=overlaps"))
          throw new YoreError("/Home/Sync overlaps /Home, which is synced already", "EEXIST");
        joinedLinks.push(link as string);
        const entry = {
          id: "share-2",
          name: "Joined Share",
          localRoot: "/Home/Joined",
          paused: false,
          online: true,
          lastSyncAt: null,
          isOwner: false,
          role: "read-write",
          offlineRelay: false,
          question: null,
          problems: [],
        };
        sharesList.push(entry);
        return entry;
      }),
    "sync.leaveShare": (id) =>
      fixturePromise(() => {
        left.push(id);
        sharesList.splice(
          sharesList.findIndex((s) => s.id === id),
          1,
        );
      }),
    "sync.setSharePaused": () => fixturePromise(() => undefined),
    "sync.setShareOfflineRelay": (id, enabled) =>
      fixturePromise(() => {
        relayToggles.push({ id: id as string, enabled: enabled as boolean });
        const found = sharesList.find((s) => s.id === id);
        if (found) found.offlineRelay = enabled as boolean;
      }),
    "sync.devices": () =>
      fixturePromise(() => [
        {
          deviceId: "dev-studio",
          hostname: "Studio Mac",
          online: true,
          shares: [
            {
              roomId: "room-studio-notes",
              name: "Studio Notes",
              role: "read-write",
              joined: deviceJoins.some((j) => j.roomId === "room-studio-notes"),
            },
          ],
        },
      ]),
    "sync.joinFromDevice": (deviceId, roomId) =>
      fixturePromise(() => {
        deviceJoins.push({ deviceId: deviceId as string, roomId: roomId as string });
        const entry = {
          id: "share-3",
          name: "Studio Notes",
          localRoot: "/Home/Sync/Studio Notes",
          paused: false,
          online: true,
          lastSyncAt: null,
          isOwner: true,
          role: "read-write",
          offlineRelay: false,
          question: null,
          problems: [],
        };
        sharesList.push(entry);
        return entry;
      }),
  });

  const handle = spawnAppWorker({
    app: "settings-sync",
    entry: SYNC_ENTRY,
    context: desktop.context,
    current: () => true,
    apps: defaultApps(),
    onDeath: (err) => {
      console.error("worker died:", err);
    },
  });

  const end = atEnd(async () => {
    await handle.terminate();
    releaseDesktopServices();
    releaseDialogs();
    releaseClipboard();
    desktop.dispose();
    storage();
  });
  try {
    await handle.ready;
    const app = requiredProperty(handle.module, "create", "sync create").create(desktop.context);
    await requiredProperty(app, "show", "sync show").show();

    await until(
      () =>
        desktop.windows.length === 1 && textOf(desktop.windows[0]).includes("New synced folder"),
    );
    const win = desktop.windows[0];

    // Click "New synced folder…" -> promptDialog (parented) -> sync.createShare. Cancel makes nothing.
    const newBtn = required(
      find(
        win,
        (n) =>
          widgetKernel(n).state.semantics.role === "button" &&
          textOf(n).includes("New synced folder"),
      ),
      "New synced folder button",
    );
    desktop.pressWidget(newBtn);
    await until(() => promptParents.length === 1);
    desktop.pressWidget(newBtn);
    await until(() => created.length > 0 && textOf(win).includes("Project Sync"));
    expect(promptParents).toEqual([win, win]);
    expect(folderParents).toEqual([]);
    // No folder was chosen, so it gets one of its own.
    expect(created).toEqual([{ name: "Project Sync", localRoot: "/Home/Sync/Project Sync" }]);

    // Click "Copy invite" -> sync.invite -> clipboard.writeText.
    const copyBtn = required(
      find(
        win,
        (n) =>
          widgetKernel(n).state.semantics.role === "button" && textOf(n).trim() === "Copy invite",
      ),
      "Copy invite button",
    );
    desktop.pressWidget(copyBtn);
    await until(() => copied.length === 1);
    expect(copied[0]).toBe("sync:join?s=share-1&k=secret");

    // Click "Copy read-only" -> sync.invite(id, { readOnly: true }) -> clipboard.writeText.
    const copyRoBtn = required(
      find(
        win,
        (n) =>
          widgetKernel(n).state.semantics.role === "button" &&
          textOf(n).trim() === "Copy read-only",
      ),
      "Copy read-only button",
    );
    desktop.pressWidget(copyRoBtn);
    await until(() => copied.length === 2);
    expect(copied[1]).toBe("sync:join?s=share-1&k=secret&r=ro");

    // Click "Relay: Off" -> sync.setShareOfflineRelay -> updates to "Relay: On".
    const relayBtn = required(
      find(
        win,
        (n) =>
          widgetKernel(n).state.semantics.role === "button" && textOf(n).trim() === "Relay: Off",
      ),
      "Relay: Off button",
    );
    desktop.pressWidget(relayBtn);
    await until(() => relayToggles.length === 1 && textOf(win).includes("Relay: On"));
    expect(relayToggles[0]).toEqual({ id: "share-1", enabled: true });

    // Click "Sync here" under "Your other devices" -> sync.joinFromDevice.
    const syncHereBtn = required(
      find(
        win,
        (n) =>
          widgetKernel(n).state.semantics.role === "button" && textOf(n).trim() === "Sync here",
      ),
      "Sync here button",
    );
    desktop.pressWidget(syncHereBtn);
    await until(() => deviceJoins.length === 1 && textOf(win).includes("Studio Notes"));
    expect(deviceJoins[0]).toEqual({ deviceId: "dev-studio", roomId: "room-studio-notes" });

    // openUrl accepts a plain string across the worker RPC boundary, asks, and joins via
    // sync.joinShare.
    const invite = `sync:join?s=abc&k=${"ab".repeat(32)}`;
    await app.openUrl?.(invite);
    await until(() => joinedLinks.includes(invite) && textOf(win).includes("Joined Share"));
    expect(joinedLinks).toEqual([invite]);

    // Click "Leave" -> confirmDialog -> sync.leaveShare. Cancel leaves nothing.
    const leaveBtn = required(
      find(
        win,
        (n) => widgetKernel(n).state.semantics.role === "button" && textOf(n).trim() === "Leave",
      ),
      "Leave button",
    );
    desktop.pressWidget(leaveBtn);
    await until(() => leaveAnswers.length === 1);
    expect(left).toEqual([]);
    desktop.pressWidget(leaveBtn);
    await until(() => left.length > 0 && !textOf(win).includes("Project Sync"));
    expect(left).toEqual(["share-1"]);

    // Click "Sync existing folder…" -> openFolderDialog (parented) -> sync.createShare, under the
    // folder's name. Cancel makes nothing, nor does the home folder, and it says why.
    const existingBtn = required(
      find(
        win,
        (n) =>
          widgetKernel(n).state.semantics.role === "button" &&
          textOf(n).includes("Sync existing folder"),
      ),
      "Sync existing folder button",
    );
    desktop.pressWidget(existingBtn);
    await until(() => folderParents.length === 1);
    desktop.pressWidget(existingBtn);
    await until(() => textOf(win).includes("It holds the data of your apps."));
    expect(created).toHaveLength(1);
    desktop.pressWidget(existingBtn);
    await until(() => created.length > 1 && textOf(win).includes("Project"));
    expect(folderParents).toEqual([win, win, win]);
    expect(created.slice(1)).toEqual([{ name: "Project", localRoot: "/Home/Documents/Project" }]);

    // Why main could not join crosses to the app, which says so.
    await app.openUrl?.(invite.replace("s=abc", "s=overlaps"));
    expect(alerts).toEqual([
      "Couldn’t join the folder. This folder is in another synced folder, or has one in it.",
    ]);
  } finally {
    await end();
  }
}, 60_000);

test("settings-speech proxies SpeechAudio resume/play/events and switches pages via Select overlay", async () => {
  const storage = bindTestStorage();
  const desktop = createTestDesktop("settings-speech");
  const played: Array<{ samples: number; sampleRate: number; rate: number }> = [];
  let resumed = 0;
  const releaseSpeech = bindSpeechAudio(() => {
    const audio: SpeechAudio = {
      state: () => "running",
      currentTime: () => 0,
      waveform: () => null,
      resume: () =>
        fixturePromise(() => {
          resumed++;
        }),
      play(pcm, sampleRate, rate, _lowpass, onStart, onEnded): SpeechPlayback {
        played.push({ samples: pcm.length, sampleRate, rate });
        onStart(0.1);
        setTimeout(() => {
          onEnded();
        }, 10);
        return {
          duration: 0.1,
          startedAt: 0,
          stop() {},
          disconnect() {},
        };
      },
      unlock() {},
      dispose() {},
    };
    return audio;
  });

  const handle = spawnAppWorker({
    app: "settings-speech",
    menuAnswerMs: 15_000,
    entry: SPEECH_ENTRY,
    context: desktop.context,
    current: () => true,
    apps: defaultApps(),
    onDeath: (err) => {
      console.error("worker died:", err);
    },
  });

  const end = atEnd(async () => {
    await handle.terminate();
    releaseSpeech();
    desktop.dispose();
    storage();
  });
  try {
    await handle.ready;
    const app = requiredProperty(handle.module, "create", "speech create").create(desktop.context);
    await requiredProperty(app, "show", "speech show").show();

    await until(
      () => desktop.windows.length === 1 && textOf(desktop.windows[0]).includes("classic synth"),
    );
    const win = desktop.windows[0];

    // Click the test-speech button to trigger SpeechAudio.resume + play RPC.
    const speakBtn = required(
      find(win, (n) => widgetKernel(n).state.semantics.label === "Test speech"),
      "Test speech button",
    );
    desktop.pressWidget(speakBtn);
    await until(() => resumed > 0);
    expect(resumed).toBeGreaterThan(0);

    // Switch Options Select from "Voice" to "Talking Alerts" via overlay + keyboard grab.
    const pageSelect = required(
      find(
        win,
        (n) => widgetKernel(n).state.semantics.role === "button" && textOf(n).trim() === "Voice",
      ),
      "Options Select",
    );
    desktop.pressWidget(pageSelect);
    await until(() => desktop.overlays.length === 1 && desktop.hasKeyboardGrab());
    desktop.pressKey("ArrowDown");
    desktop.pressKey("Enter");
    await until(() => desktop.overlays.length === 0 && textOf(win).includes("Speak the phrase:"));
  } finally {
    await end();
  }
}, 60_000);

/** The fixture app with a window, its worker and one menu to open. */
async function menuApp(menuAnswerMs: number) {
  const storage = bindTestStorage();
  const desktop = createTestDesktop("fixture");
  const handle = spawnAppWorker({
    app: "fixture",
    entry: FIXTURE_ENTRY,
    context: desktop.context,
    current: () => true,
    apps: defaultApps(),
    menuAnswerMs,
    // These tests hang the app on purpose, for as long as the runner takes.
    onNotResponding: (control) => {
      control.wait();
    },
    onDeath: (err) => {
      console.error("worker died:", err);
    },
  });
  const end = atEnd(async () => {
    await handle.terminate();
    desktop.dispose();
    storage();
  });
  await handle.ready;
  const app = requiredProperty(handle.module, "create", "fixture create").create(
    desktop.context,
  ) as unknown as {
    show(): Promise<unknown>;
    openMenu(busyMs: number): Promise<unknown>;
    hang(gate: SharedArrayBuffer, skipMs: number): Promise<unknown>;
    chosen(): Promise<unknown>;
  };
  await app.show();
  await until(() => desktop.windows.length === 1);
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const win = required(desktop.windows[0], "fixture window");
  windowSystem(win).applyFrameState({ active: true });
  return {
    desktop,
    win,
    end,
    wait,
    chosen: () => app.chosen(),
    menuGone: () => desktop.overlays.length === 0,
    openMenu: async (busyMs = 0) => {
      await app.openMenu(busyMs);
      await until(() => desktop.overlays.length === 1 && desktop.overlayHasKeys());
    },
    /** Returns once the app has stopped answering, with what wakes it. Its
     *  clock is then `skipMs` further on: a long limit passes without a wait. */
    hang: async (skipMs = 0) => {
      const buffer = new SharedArrayBuffer(8);
      const gate = new Int32Array(buffer);
      await app.hang(buffer, skipMs);
      await until(() => Atomics.load(gate, 0) === 1);
      return () => {
        Atomics.store(gate, 1, 1);
        Atomics.notify(gate, 1);
      };
    },
  };
}

test("a menu whose app stops answering gives the keyboard back", async () => {
  const { desktop, win, chosen, end, wait, menuGone, openMenu, hang } = await menuApp(1_000);
  try {
    // It stops answering with its menu open. Escape closes the menu all the
    // same. What is pressed while the menu shows, and in the moment after, is
    // the menu's; a second later the window's own keys work as ever.
    await openMenu();
    let wake = await hang();
    expect(desktop.pressKey("Escape")).toBe(true);
    desktop.pressKey("x");
    await until(menuGone);
    desktop.pressKey("y");
    expect(desktop.typed).toEqual([]);
    await wait(1_000);
    desktop.pressKey("z");
    expect(desktop.typed).toEqual(["z"]);

    // The worker is back: its menu stays closed and it can open another.
    wake();
    expect(await chosen()).toBe(0);
    expect(menuGone()).toBe(true);
    expect(desktop.overlayHasKeys()).toBe(false);
    desktop.pressKey("w");
    expect(desktop.typed).toEqual(["z", "w"]);
    await openMenu();

    // An Enter it hears too late chooses nothing. Another window's keys are
    // free as soon as it is in front.
    wake = await hang();
    desktop.pressKey("ArrowDown");
    desktop.pressKey("Enter");
    await until(menuGone);
    windowSystem(win).applyFrameState({ active: false });
    desktop.pressKey("a");
    expect(desktop.typed).toEqual(["z", "w", "a"]);
    windowSystem(win).applyFrameState({ active: true });
    wake();
    expect(await chosen()).toBe(0);

    // Another window becomes the active one: the menu goes at once.
    await openMenu();
    wake = await hang();
    windowSystem(win).applyFrameState({ active: false });
    expect(menuGone()).toBe(true);
    desktop.pressKey("b");
    expect(desktop.typed).toEqual(["z", "w", "a", "b"]);
    wake();
    expect(await chosen()).toBe(0);
    expect(menuGone()).toBe(true);
    expect(desktop.overlayHasKeys()).toBe(false);

    // A dialog opens: it closes the desktop's menus, and this is one of them.
    windowSystem(win).applyFrameState({ active: true });
    await openMenu();
    closeAllMenus(desktop.environment);
    expect(menuGone()).toBe(true);
    desktop.pressKey("c");
    expect(desktop.typed).toEqual(["z", "w", "a", "b", "c"]);
    expect(await chosen()).toBe(0);
  } finally {
    await end();
  }
}, 60_000);

test("what is typed next is held only for who typed in the menu, and until a dialog opens", async () => {
  const { desktop, chosen, end, menuGone, openMenu, hang } = await menuApp(1_000);
  // (The recording host lays nothing out: a menu is told its size, or it never
  // gets its place, and hears no press outside it.)
  const command = desktop.renderer.command.bind(desktop.renderer);
  const rect = { left: 0, top: 0, right: 120, bottom: 26, width: 120, height: 26 };
  desktop.renderer.command = (tree, request) =>
    request.type === "measure" || request.type === "measure-layout"
      ? { type: "rect", rect }
      : command(tree, request);
  try {
    // A press outside: the user has left the menu that does not answer.
    await openMenu();
    // (The menu says that it hears such presses once it has its place.)
    await until(
      () =>
        widgetKernel(required(desktop.overlays[0], "menu")).state.interactions.outsidePress ===
        true,
    );
    let wake = await hang();
    desktop.renderer.emit({
      type: "outside-press",
      id: required(desktop.overlays[0], "menu").id,
      clientX: 5,
      clientY: 5,
      targetWidgets: [],
    });
    await until(menuGone);
    desktop.pressKey("a");
    expect(desktop.typed).toEqual(["a"]);
    wake();
    expect(await chosen()).toBe(0);

    // A dialog on the same window has its keys at once.
    await openMenu();
    wake = await hang();
    desktop.pressKey("Escape");
    await until(menuGone);
    desktop.pressKey("b");
    expect(desktop.typed).toEqual(["a"]);
    closeAllMenus(desktop.environment);
    desktop.pressKey("c");
    expect(desktop.typed).toEqual(["a", "c"]);
    wake();
    expect(await chosen()).toBe(0);
  } finally {
    await end();
  }
}, 60_000);

test("a key an app reads too late closes its menu, and the keys behind it choose nothing", async () => {
  const { desktop, chosen, end, wait, menuGone, openMenu, hang } = await menuApp(60_000);
  try {
    await openMenu();
    // The row is highlighted while the app still answers.
    desktop.pressKey("ArrowDown");
    expect(await chosen()).toBe(0);
    // It is back before the desktop closes the menu (60 s), but too late for
    // Down (45 s); Enter came only just before that.
    const wake = await hang(44_500);
    desktop.pressKey("ArrowDown");
    await wait(1_000);
    desktop.pressKey("Enter");
    wake();
    await until(menuGone);
    expect(await chosen()).toBe(0);
    // Meant for the menu that closed: the window gets none of it.
    desktop.pressKey("c");
    expect(desktop.typed).toEqual([]);
  } finally {
    await end();
  }
}, 60_000);

test("what is typed after a menu's slow command is not held back", async () => {
  const { desktop, chosen, end, menuGone, openMenu } = await menuApp(60_000);
  try {
    // The row works past the keys' limit (45 s), but its menu has closed by the
    // time the app reads the release of Enter and the press after it.
    await openMenu(50_000);
    desktop.pressKey("ArrowDown");
    desktop.releaseKey("ArrowDown");
    desktop.pressKey("Enter");
    desktop.releaseKey("Enter");
    desktop.pressKey("ArrowDown");
    expect(await chosen()).toBe(1);
    await until(() => menuGone() && !desktop.overlayHasKeys());
    desktop.pressKey("h");
    expect(desktop.typed).toEqual(["h"]);
  } finally {
    await end();
  }
}, 60_000);
