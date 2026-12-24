// End-to-end real-Worker tests for Stage 6a document/office editors (`text`,
// `sheet`) and their writable DocumentCfg, VFS sync-bool/{window}, CodeEditor
// history + Yjs collaboration, PDF export, and YoreLink bridges (#2703).

import { expect, test } from "bun:test";
import { RecordingRenderer, type WidgetNode } from "../../../../gui/widget-kernel.ts";
import { Window, windowSystem } from "../../../../gui/internal/widgets/window.ts";
import { menuOpening } from "../../../../gui/internal/menu-tree.ts";
import { UiEnvironment, type LongLineLayout } from "../../../../platform/ui-environment.ts";
import { installDesktopEnvironment } from "../../../environment/internal/ui-environment.ts";
import type { KeyboardRegistrationPort } from "../../../../platform/keyboard.ts";
import { themePalette } from "../../../../platform/theme-palette.ts";
import { widgetKernel } from "../../../../gui/internal/widget-kernel-access.ts";
import { memoryWidgetState } from "../../../../gui/internal/host-services.ts";
import { bindTestStorage } from "../../../../platform/storage-test-fixture.ts";
import { bindClipboardHost } from "../../../../platform/clipboard.ts";
import { setDialogWorkerTransport } from "../../../dialog/internal/transport.ts";
import { setNotifyWorkerTransport } from "../../../notify/internal/transport.ts";
import { bindLifecycleHost } from "../../../../platform/lifecycle.ts";
import { createCodeEditorCollaborationBinding } from "../../../../platform/code-editor-collaboration.ts";
import type { CodeEditorCollaborationId } from "../../../../platform/renderer/code-editor-contract.ts";
import { Y, awarenessProtocol, syncProtocol, encoding } from "../../../../../vendor/yjs/yjs.mjs";
import { bindAppRuntime } from "../../../apps.ts";
import { bindFileSystem, type FileSystemHost } from "../../../files/internal/files-binding.ts";
import type { AppRuntime } from "../app-runtime.ts";
import type { AppFactoryContext, AppWindowContext } from "../app-registry-types.ts";
import type { WindowManifest } from "../../../windows/internal/window-mount-contract.ts";
import type { WorkerAppMeta } from "../../../../gui/internal/app-worker-protocol.ts";
import type { DocumentCfg } from "../../../documents/model.ts";
import { hasEndedSharing, lastSave } from "../../../documents/internal/last-save.ts";
import { setWindowDocumentEdited } from "../../../windows/internal/window-policy-state.ts";
import {
  getWindowHistory,
  getWindowRevert,
  isWindowDocumentEdited,
} from "../../../windows/internal/window-policy-state.ts";
import { spawnAppWorker, type AppWorkerOptions } from "./app-worker-client.ts";
import {
  registerDesktopWorkerServiceHandlers,
  registerDesktopWorkerStateBridge,
  type DesktopWorkerStateEmitter,
} from "./worker-service-handlers.ts";
import { required } from "../../../../std/testing/required.ts";
import {
  vfsAppDataFolder,
  vfsAppDataRoot,
  vfsFolder,
} from "../../../files/internal/vfs-folders.ts";

const TEXT_ENTRY = new URL("../../../../../apps/text/index.ts", import.meta.url).href;
/** The desktop's dialogs, agreeing to every question ("Join This Document?"). */
const agree = (alert: (message: string) => Promise<void> = () => Promise.resolve()) =>
  setDialogWorkerTransport({
    confirm: () => Promise.resolve(true),
    alert,
  } as unknown as Parameters<typeof setDialogWorkerTransport>[0]);

const SHEET_ENTRY = new URL("../../../../../apps/sheet/index.ts", import.meta.url).href;
const SHARED_DOCUMENTS_ENTRY = new URL("./shared-documents-app.fixture.ts", import.meta.url).href;

async function until(
  condition: () => boolean | Promise<boolean>,
  ms = 15_000,
  label = "condition",
): Promise<void> {
  const started = Date.now();
  while (!(await condition())) {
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
  type: string;
  creator?: string;
  body?: string;
  modifiedAt: number;
}

class MemoryDocVfs {
  readonly entries = new Map<string, FakeVfsFile>();
  readonly byId = new Map<string, FakeVfsFile>();
  readonly writeWindows: Array<{ idOrPath: string; window: unknown }> = [];
  /** Why the disk takes no write now. */
  refusal: Error | null = null;
  #nextId = 1;

  constructor(initial: readonly Omit<FakeVfsFile, "id" | "modifiedAt">[] = []) {
    for (const entry of initial) {
      this.#put(entry);
    }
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
      if (!this.entries.has(cur)) {
        this.#put({ path: cur, name: part, type: "folder" });
      }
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
      write: (
        path: string,
        record: { type?: string; creator?: string; body?: string },
        opts?: { window?: unknown },
      ) => {
        if (opts && "window" in opts)
          this.writeWindows.push({ idOrPath: path, window: opts.window });
        return Promise.resolve({ ...this.setFile(path, record) });
      },
      writeById: (
        id: string,
        record: { type?: string; creator?: string; body?: string },
        opts?: { window?: unknown },
      ) => {
        if (this.refusal) return Promise.reject(this.refusal);
        const found = this.byId.get(id);
        if (!found) {
          return Promise.reject(Object.assign(new Error(`ENOENT: ${id}`), { code: "ENOENT" }));
        }
        if (opts && "window" in opts) this.writeWindows.push({ idOrPath: id, window: opts.window });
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
      patchById: (id: string, patch: { body?: string }, opts?: { window?: unknown }) => {
        const found = this.byId.get(id);
        if (!found) {
          return Promise.reject(Object.assign(new Error(`ENOENT: ${id}`), { code: "ENOENT" }));
        }
        if (opts && "window" in opts) this.writeWindows.push({ idOrPath: id, window: opts.window });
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

function createDesktop(vfs: MemoryDocVfs, longLines?: LongLineLayout) {
  const renderer = new RecordingRenderer();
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
      assets: { read: () => Promise.reject(new Error("no asset")) },
      fonts: { ready: () => Promise.resolve() },
      links: { open: () => {} },
      ...(longLines ? { longLines } : {}),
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

function makeAppsRuntime(desktop: ReturnType<typeof createDesktop>): AppWorkerOptions["apps"] {
  return {
    quitApp: () => Promise.resolve(),
    killApp: () => {},
    openApp: () => Promise.resolve(),
    toggleAppVisibility: () => Promise.resolve(),
    isAppWindowVisible: () => desktop.mountedWindows.some((w) => !w.isMinimized() && !w.isClosed()),
  };
}

const STAGE6A_CATALOG: readonly WorkerAppMeta[] = [
  { id: "text", label: "Text", kind: "app", scheme: "text", dynamic: false },
  { id: "sheet", label: "Sheet", kind: "app", scheme: "sheet", dynamic: false },
];

test("apps/text runs in a real worker: writable DocumentCfg, VFS sync/window, scripting verbs, export, revert, read-only, voice trailingIcon", async () => {
  const vfs = new MemoryDocVfs();
  vfs.setFile("/Home/Documents/hello.md", {
    type: "txt",
    creator: "text",
    body: "# Hello\n\nInitial line.",
  });
  vfs.setFile("/System/readme.md", {
    type: "txt",
    creator: "text",
    body: "# Read Only\n\nSystem note.",
  });
  const desktop = createDesktop(vfs);
  const copied: string[] = [];
  const unbindStorage = bindTestStorage();
  const unbindFs = bindFileSystem(vfs.asAppVfs() as unknown as FileSystemHost);
  const unbindClip = bindClipboardHost({
    readText: () => Promise.resolve(copied[copied.length - 1] ?? null),
    writeText: (text) => {
      copied.push(text);
      return Promise.resolve(true);
    },
    readImage: () => Promise.resolve(null),
    writeImage: () => Promise.resolve(false),
  });
  const unbindLifecycle = bindLifecycleHost({
    onPageHide: () => () => {},
    onVisibilityChange: () => () => {},
    isHidden: () => false,
  });
  const unbindApps = bindAppRuntime({
    APPS: {},
    quitApp: () => Promise.resolve(),
    killApp: () => {},
    openApp: () => Promise.resolve(),
    toggleAppVisibility: () => Promise.resolve(),
    appWindows: () => [],
    isAppWindowVisible: () => false,
    isAppActive: () => false,
    eligibleSaverIds: () => [],
    appsByKind: () => [],
    appsByCategory: () => [],
    loadAppModule: () => Promise.reject(new Error("unused")),
    captureProcessScope: () => null,
  } as unknown as AppRuntime);

  let workerDeath: Error | null = null;
  const handle = spawnAppWorker({
    app: "text",
    label: "Text",
    entry: TEXT_ENTRY,
    context: { ...desktop.context, appId: "text" },
    current: () => true,
    apps: makeAppsRuntime(desktop),
    appsCatalog: STAGE6A_CATALOG,
    onDeath: (err) => {
      workerDeath = err;
    },
  });

  try {
    await handle.ready;
    const app = required(handle.module.create?.(), "text create") as Record<
      string,
      (...args: unknown[]) => unknown
    >;

    // 1. Open writable markdown file: writable DocumentCfg reconstructed on main.
    await app.show("/Home/Documents/hello.md");
    await until(() => desktop.mountedWindows.length === 1, 10_000, "text window mount");
    const win = required(desktop.mountedWindows[0], "text win");
    const docCfg = desktop.windowDocs.get(win);
    expect(docCfg).toBeDefined();
    expect(docCfg?.app).toBe("text");
    expect(docCfg?.canCreate).not.toBe(false);
    expect(docCfg?.exporter?.formats).toEqual(["txt", "md", "pdf"]);
    expect(docCfg?.exporter?.recovery).toEqual({ format: "txt", full: true });
    expect(typeof docCfg?.beforeClose).toBe("function");

    // 2. Window history & revert policies mirrored onto main's real Window!
    await until(
      () => getWindowHistory(win) !== null && getWindowRevert(win) !== null,
      5_000,
      "history/revert mirror",
    );
    const revert = required(getWindowRevert(win), "mirrored revert");
    expect(revert.enabled?.()).toBe(true);

    // 3. Voice submenu mirrors trailingIcon ("star-solid") on default voice!
    const speakCmd = win.command("text.voice");
    expect(speakCmd).not.toBeNull();
    const voiceSubmenu = required(speakCmd?.getSubmenu(), "voice submenu");
    menuOpening(voiceSubmenu);
    await until(
      () => voiceSubmenu.items().some((item) => item.getTrailingIcon() === "star-solid"),
      5_000,
      "voice menu trailingIcon",
    );

    // 4. Scripting verbs + save with `{ window }` session attribution + markDocumentEdited!
    const initialContent = await app.content();
    expect(initialContent).toBe("# Hello\n\nInitial line.");
    // Simulate a code-editor change event from main's renderer (RecordingRenderer has no live CM).
    const editorShadow = required(
      find(win, (n) => n.kind === "code-editor"),
      "shadow code-editor",
    );
    const mount = required(desktop.renderer.mounts[0], "renderer mount");
    mount.inputs.event({
      type: "code-editor-change",
      id: editorShadow.id,
      document: "# Hello\n\nEdited via worker!",
      userEdit: true,
    });
    await until(
      async () => {
        return (await app.content()) === "# Hello\n\nEdited via worker!";
      },
      5_000,
      "editor change reflected",
    );
    expect(await app.content()).toBe("# Hello\n\nEdited via worker!");
    await until(() => isWindowDocumentEdited(win), 5_000, "markDocumentEdited bridged to main");

    // Save writes through VFS with `{ window: realWin }` rehydrated on main (no DataCloneError!).
    await app.save();
    expect(vfs.entries.get("/Home/Documents/hello.md")?.body).toBe("# Hello\n\nEdited via worker!");
    expect(vfs.writeWindows.some((w) => w.window === win)).toBe(true);

    // 5. Exporter (txt, md, pdf via main PdfExportHost)!
    const txtExport = await docCfg?.exporter?.build(win, "txt");
    expect(txtExport).toBe("# Hello\n\nEdited via worker!");
    const pdfExport = await docCfg?.exporter?.build(win, "pdf");
    expect(pdfExport).toBeInstanceOf(Blob);
    expect(await (pdfExport as Blob).text()).toStartWith("%PDF-");

    // 6. Revert flush & apply!
    vfs.setFile("/Home/Documents/hello.md", {
      type: "txt",
      creator: "text",
      body: "# Reverted Body",
    });
    await revert.apply?.();
    await until(
      () => widgetKernel(editorShadow).state.content.codeEditor?.document === "# Reverted Body",
      5_000,
      "revert updated editor",
    );

    // 7. Read-only file (/System/readme.md) sees isWritablePath === false synchronously!
    await app.show("/System/readme.md");
    await until(() => desktop.mountedWindows.length === 2, 5_000, "read-only window");
    const roWin = required(desktop.mountedWindows[1], "ro win");
    const roEditor = required(
      find(roWin, (n) => n.kind === "code-editor"),
      "ro code-editor",
    );
    await until(
      () => widgetKernel(roEditor).state.content.codeEditor?.readOnly === true,
      5_000,
      "read-only flag applied",
    );
    expect(textOf(roWin)).toContain("Read only");

    // 8. Close triggers beforeClose + onAppWindowClose (now that win.app() === "text")!
    await desktop.context.windows.close(win);
    await app.onQuit();
    expect(workerDeath).toBeNull();
  } finally {
    await handle.terminate();
    unbindApps();
    unbindLifecycle();
    unbindClip();
    unbindFs();
    unbindStorage();
    desktop.dispose();
  }
});

test("a file with a very long line opens only where the editor lays out part of a line", async () => {
  const path = "/Home/Documents/long.json";
  const long = "a".repeat(3 * 1024 * 1024);
  // Awaited by hand: Bun's `expect(promise).rejects` stops pumping Worker messages.
  const refusalOf = (work: Promise<unknown>): Promise<string | null> =>
    work.then(
      () => null,
      (error: unknown) => String(error),
    );
  for (const longLines of ["whole", "in-part"] as const) {
    const vfs = new MemoryDocVfs();
    vfs.setFile(path, { type: "txt", creator: "text", body: long });
    const drafts = `${vfsAppDataFolder("text")}/Drafts`;
    vfs.setFile(`${drafts}/Long`, { type: "txt", creator: "text", body: long });
    vfs.setFile(`${drafts}/Short`, { type: "txt", creator: "text", body: "Milk" });
    const said: string[] = [];
    const desktop = createDesktop(vfs, longLines);
    const releases = [
      installDesktopEnvironment(desktop.environment),
      bindTestStorage(),
      bindFileSystem(vfs.asAppVfs() as unknown as FileSystemHost),
      bindLifecycleHost({
        onPageHide: () => () => {},
        onVisibilityChange: () => () => {},
        isHidden: () => false,
      }),
      setDialogWorkerTransport({
        alert: (message: string) => {
          said.push(message);
          return Promise.resolve();
        },
      } as unknown as Parameters<typeof setDialogWorkerTransport>[0]),
    ];
    const handle = spawnAppWorker({
      app: "text",
      label: "Text",
      entry: TEXT_ENTRY,
      context: { ...desktop.context, appId: "text" },
      current: () => true,
      apps: makeAppsRuntime(desktop),
      appsCatalog: STAGE6A_CATALOG,
      onDeath: () => {},
    });
    try {
      await handle.ready;
      const app = required(handle.module.create?.(), "text create") as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;
      // The first thing the app does: no window has told it of its desktop.
      const opened = await refusalOf(app.show(path));
      if (longLines === "in-part") {
        expect(opened).toBeNull();
        await until(() => desktop.mountedWindows.length === 1, 10_000, "text window mount");
      } else {
        const refusal = "This file has lines too long for Text. Try another app.";
        expect(opened).toContain(refusal);
        expect(desktop.mountedWindows).toHaveLength(0);
        // A draft with one is named, and the drafts after it open.
        await app.show();
        await until(() => desktop.mountedWindows.length === 1, 10_000, "text window mount");
        await until(() => said.length === 1, 5_000, "the draft's message");
        expect(said[0]).toContain("“Long”");
        // Nor does a script put one into a document that is open.
        for (const verb of ["insertText", "appendLine", "setContent"])
          expect(await refusalOf(required(app[verb], verb)({ text: long }))).toContain(refusal);
        expect(await app.content()).toBe("Milk");
      }
      await app.onQuit();
    } finally {
      await handle.terminate();
      for (const release of [...releases].reverse()) release();
      desktop.dispose();
    }
  }
});

test("apps/text YoreLink sharing bridges CodeEditor.collaboration Y.Doc/awareness across worker and main + openUrl URL rehydration", async () => {
  const vfs = new MemoryDocVfs();
  vfs.setFile("/Home/Documents/collab.txt", {
    type: "txt",
    creator: "text",
    body: "Hello collab",
  });
  const desktop = createDesktop(vfs);
  const hostPubkey = "a".repeat(64);
  const copiedLinks: string[] = [];
  const roomChannels = new Map<
    string,
    { binary: boolean; sends: Array<{ data: unknown; to: string | null }> }
  >();
  const emitterBox: { current: DesktopWorkerStateEmitter | null } = { current: null };
  let joinedRoomId: number | null = null;
  let joinedRoomName: string | null = null;
  const provenRooms: number[] = [];
  const askedProofs: [string, string][] = [];
  let joinedRoomCount = 0;

  const alerts: { message: string; answer: () => void }[] = [];
  const unbindDialogs = agree(
    (message) => new Promise((answer) => void alerts.push({ message, answer })),
  );
  const unbindStorage = bindTestStorage();
  const unbindFs = bindFileSystem(vfs.asAppVfs() as unknown as FileSystemHost);
  const unbindClip = bindClipboardHost({
    readText: () => Promise.resolve(copiedLinks[copiedLinks.length - 1] ?? null),
    writeText: (text) => {
      copiedLinks.push(text);
      return Promise.resolve(true);
    },
    readImage: () => Promise.resolve(null),
    writeImage: () => Promise.resolve(false),
  });
  const unbindLifecycle = bindLifecycleHost({
    onPageHide: () => () => {},
    onVisibilityChange: () => () => {},
    isHidden: () => false,
  });
  const unbindApps = bindAppRuntime({
    APPS: {},
    quitApp: () => Promise.resolve(),
    killApp: () => {},
    openApp: () => Promise.resolve(),
    toggleAppVisibility: () => Promise.resolve(),
    appWindows: () => [],
    isAppWindowVisible: () => false,
    isAppActive: () => false,
    eligibleSaverIds: () => [],
    appsByKind: () => [],
    appsByCategory: () => [],
    loadAppModule: () => Promise.reject(new Error("unused")),
    captureProcessScope: () => null,
  } as unknown as AppRuntime);
  const unbindDesktopHandlers = registerDesktopWorkerServiceHandlers({
    "identity.me": () => ({ pubkey: hostPubkey, screenName: "Ada", profile: "" }),
    "identity.sign": () => "b".repeat(128),
    "identity.signSystem": () => "c".repeat(128),
    "yorenet.ensureOnline": () => Promise.resolve(),
  });
  const unbindDesktopBridge = registerDesktopWorkerStateBridge({
    readInitState: () => ({
      identity: { pubkey: hostPubkey, screenName: "Ada", profile: "" },
    }),
    attachWorker(emitter) {
      emitterBox.current = emitter;
      return {
        refreshBeforeShow() {},
        handleService(name, args) {
          if (name === "rooms.join") {
            joinedRoomId = args[0] as number;
            joinedRoomName = args[1] as string;
            joinedRoomCount++;
            return Promise.resolve({ peerId: `host-peer-${String(joinedRoomCount)}`, peers: [] });
          }
          if (name === "rooms.openChannel") {
            const channelName = args[1] as string;
            const binary = Boolean(args[2]);
            roomChannels.set(channelName, { binary, sends: [] });
            return Promise.resolve();
          }
          if (name === "rooms.send") {
            const channelName = args[1] as string;
            const data = args[3];
            const to = (args[4] as string | null) ?? null;
            roomChannels.get(channelName)?.sends.push({ data, to });
            return Promise.resolve();
          }
          if (name === "rooms.prove") {
            if (args[1] === null) provenRooms.push(args[0] as number);
            else askedProofs.push([args[1] as string, args[2] as string]);
            return Promise.resolve();
          }
          if (name === "rooms.leave") {
            return Promise.resolve();
          }
          return undefined;
        },
        dispose() {},
      };
    },
  });

  let workerDeath: Error | null = null;
  const handle = spawnAppWorker({
    app: "text",
    label: "Text",
    entry: TEXT_ENTRY,
    context: { ...desktop.context, appId: "text" },
    current: () => true,
    apps: makeAppsRuntime(desktop),
    appsCatalog: STAGE6A_CATALOG,
    onDeath: (err) => {
      workerDeath = err;
    },
  });

  try {
    await handle.ready;
    const app = required(handle.module.create?.(), "text create") as Record<
      string,
      (...args: unknown[]) => unknown
    >;
    await app.show("/Home/Documents/collab.txt");
    await until(() => desktop.mountedWindows.length === 1, 10_000, "collab win mount");
    const win = required(desktop.mountedWindows[0], "collab win");
    const editorShadow = required(
      find(win, (n) => n.kind === "code-editor"),
      "collab shadow editor",
    );

    // Start YoreLink sharing from the mirrored window command!
    const shareCmd = required(win.command("text.share"), "text.share command");
    expect(shareCmd.run()).toBe(true);

    // Wait for main-side CodeEditor.collaboration id + YoreLink room join!
    let collabId: CodeEditorCollaborationId | null = null;
    await until(
      () => {
        collabId = widgetKernel(editorShadow).state.content.codeEditor?.collaboration ?? null;
        return collabId !== null && joinedRoomId !== null && roomChannels.has("y-sync");
      },
      10_000,
      "collaboration id and room join",
    );
    expect(joinedRoomName).toBeTruthy();

    // Bind on main exactly as TextEditingSession does!
    const receivedEdits: Array<readonly { from: number; to: number; text: string }[]> = [];
    let awarenessChanges = 0;
    const binding = createCodeEditorCollaborationBinding(
      required(collabId, "collab id"),
      (edits) => {
        receivedEdits.push(edits);
      },
      () => {
        awarenessChanges++;
      },
    );
    expect(binding.document).toBe("Hello collab");

    // 1. Main-side local edit syncs back to worker Y.Doc → broadcasts on y-sync binary channel!
    const prevSyncCount = roomChannels.get("y-sync")?.sends.length ?? 0;
    binding.edit([{ from: 12, to: 12, text: "!" }]);
    await until(
      () => (roomChannels.get("y-sync")?.sends.length ?? 0) > prevSyncCount,
      5_000,
      "main edit synced to worker y-sync",
    );
    // Simulate a remote peer sending a Yjs sync update into the room.
    const peerDoc = new Y.Doc();
    const peerText = peerDoc.getText("content");
    // Seed peerDoc from worker's sync step 1 / initial state by applying a standalone insert.
    peerDoc.transact(() => {
      peerText.insert(0, "[peer] ");
    });
    const enc = encoding.createEncoder();
    syncProtocol.writeUpdate(enc, Y.encodeStateAsUpdate(peerDoc));
    required(emitterBox.current, "emitter").pushRoomMessage(
      required(joinedRoomId, "room id"),
      "y-sync",
      true,
      "remote-peer-2",
      encoding.toUint8Array(enc),
      null,
    );
    await until(
      () => binding.document.includes("[peer] "),
      5_000,
      "remote peer edit reached main binding",
    );
    expect(receivedEdits.length).toBeGreaterThan(0);

    // 2. Remote peer awareness cursor propagates from worker → main binding.selections()!
    const peerAwareness = new awarenessProtocol.Awareness(peerDoc);
    const anchorPos: unknown = Y.relativePositionToJSON(
      Y.createRelativePositionFromTypeIndex(peerText, 0),
    );
    const headPos: unknown = Y.relativePositionToJSON(
      Y.createRelativePositionFromTypeIndex(peerText, 6),
    );
    peerAwareness.setLocalState({
      user: { name: "Grace", color: "#ff3366", pubkey: "d".repeat(64) },
      cursor: {
        anchor: anchorPos,
        head: headPos,
      },
    });
    const awareBytes = awarenessProtocol.encodeAwarenessUpdate(peerAwareness, [
      peerAwareness.clientID,
    ]);
    required(emitterBox.current, "emitter").pushRoomMessage(
      required(joinedRoomId, "room id"),
      "y-aware",
      true,
      "remote-peer-2",
      awareBytes,
      null,
    );
    await until(() => binding.selections().length > 0, 5_000, "remote cursor visible on main");
    expect(binding.selections()[0]?.name).toBe("Grace");
    expect(awarenessChanges).toBeGreaterThan(0);
    peerAwareness.destroy();
    peerDoc.destroy();
    binding.dispose();

    // 3. openUrl(new URL("text:join?...")) preserves URL across worker boundary and mounts peer window!
    await app.openUrl(new URL(`text:join?s=secret123456&k=${hostPubkey}`));
    await until(
      () =>
        desktop.mountedWindows.some((w) => w.name().startsWith("text-peer:")) &&
        joinedRoomCount >= 2,
      5_000,
      "peer window mounted and joined room via openUrl(URL)",
    );

    // The page proves who the host is; the guest's window follows what it is told.
    const guestWin = required(
      desktop.mountedWindows.find((w) => w.name().startsWith("text-peer:")),
      "guest win",
    );
    const guestRoom = required(joinedRoomId, "guest room id");
    const page = required(emitterBox.current, "emitter");
    await until(() => provenRooms.includes(guestRoom), 5_000, "guest asked for proofs");
    page.pushRoomEvent(guestRoom, "join", "far-host");
    const presence = { pubkey: hostPubkey, role: "host", screenName: "Ada", docName: "a.txt" };
    page.pushRoomMessage(guestRoom, "presence", false, "far-host", presence, null);
    await until(
      () => askedProofs.some(([peer, key]) => peer === "far-host" && key === hostPubkey),
      5_000,
      "guest asked for the host's proof",
    );
    expect(textOf(guestWin)).toContain("Connecting to host");
    page.pushRoomProof(guestRoom, "far-host", {
      standing: "proven",
      key: hostPubkey,
      link: 1,
    });
    await until(() => textOf(guestWin).includes("hosted by Ada"), 5_000, "host proven");
    expect(textOf(guestWin)).not.toContain("Connecting to host");
    page.pushRoomProof(guestRoom, "far-host", { standing: "failed", key: null, link: 1 });
    await until(
      () => textOf(guestWin).includes("The host is unverified"),
      5_000,
      "the proof ended",
    );

    // 4. A text the guest cannot hold ends the session; its window stays until that is read.
    const farDoc = new Y.Doc();
    farDoc.getText("content").insert(0, "a".repeat(3 * 1024 * 1024));
    const far = encoding.createEncoder();
    syncProtocol.writeUpdate(far, Y.encodeStateAsUpdate(farDoc));
    page.pushRoomMessage(guestRoom, "y-sync", true, "far-host", encoding.toUint8Array(far), null);
    farDoc.destroy();
    await until(() => alerts.length === 1, 10_000, "the session's end is said");
    expect(alerts[0]?.message).toBe("The shared text has lines too long for Text.");
    expect(guestWin.isClosed()).toBe(false);
    alerts[0]?.answer();
    await until(() => guestWin.isClosed(), 5_000, "the guest's window closes");

    // 5. Clean quit stops sharing and disposes mirror cleanly.
    await app.onQuit();
    expect(workerDeath).toBeNull();
  } finally {
    await handle.terminate();
    unbindDesktopBridge();
    unbindDesktopHandlers();
    unbindApps();
    unbindLifecycle();
    unbindClip();
    unbindFs();
    unbindStorage();
    unbindDialogs();
    desktop.dispose();
  }
});

test("apps/sheet runs in a real worker: formulas, writable DocumentCfg, history/revert, CSV & PDF export, YoreLink & openUrl", async () => {
  const vfs = new MemoryDocVfs();
  vfs.setFile("/Home/Documents/budget.sheet", {
    type: "sheet",
    creator: "sheet",
    body: JSON.stringify({
      version: 1,
      cells: {
        A1: { v: 123 },
        B1: { v: 456 },
        C1: { f: "=A1+B1" },
      },
      cols: {},
      rows: {},
      images: [],
    }),
  });
  const desktop = createDesktop(vfs);
  const sheetPdfCalls: unknown[] = [];
  const hostPubkey = "e".repeat(64);
  const joinedRooms: string[] = [];

  const unbindNotices = setNotifyWorkerTransport({
    show: () => ({ dismiss() {} }),
    progress: () => ({ update() {}, done() {}, dismiss() {} }),
  });
  const unbindDialogs = agree();
  const unbindStorage = bindTestStorage();
  const unbindFs = bindFileSystem(vfs.asAppVfs() as unknown as FileSystemHost);
  const unbindClip = bindClipboardHost({
    readText: () => Promise.resolve(null),
    writeText: () => Promise.resolve(true),
    readImage: () => Promise.resolve(null),
    writeImage: () => Promise.resolve(false),
  });
  const unbindLifecycle = bindLifecycleHost({
    onPageHide: () => () => {},
    onVisibilityChange: () => () => {},
    isHidden: () => false,
  });
  const unbindApps = bindAppRuntime({
    APPS: {},
    quitApp: () => Promise.resolve(),
    killApp: () => {},
    openApp: () => Promise.resolve(),
    toggleAppVisibility: () => Promise.resolve(),
    appWindows: () => [],
    isAppWindowVisible: () => false,
    isAppActive: () => false,
    eligibleSaverIds: () => [],
    appsByKind: () => [],
    appsByCategory: () => [],
    loadAppModule: () => Promise.reject(new Error("unused")),
    captureProcessScope: () => null,
  } as unknown as AppRuntime);
  const unbindDesktopHandlers = registerDesktopWorkerServiceHandlers({
    "identity.me": () => ({ pubkey: hostPubkey, screenName: "Linus", profile: "" }),
    "identity.sign": () => "b".repeat(128),
    "identity.signSystem": () => "c".repeat(128),
    "yorenet.ensureOnline": () => Promise.resolve(),
  });
  const unbindDesktopBridge = registerDesktopWorkerStateBridge({
    readInitState: () => ({
      identity: { pubkey: hostPubkey, screenName: "Linus", profile: "" },
    }),
    attachWorker() {
      return {
        refreshBeforeShow() {},
        handleService(name, args) {
          if (name === "pdfExport.sheet") {
            sheetPdfCalls.push({ state: args[0], opts: args[1] });
            return Promise.resolve(new Blob(["%PDF-SHEET-OK"], { type: "application/pdf" }));
          }
          if (name === "rooms.join") {
            joinedRooms.push(args[1] as string);
            return Promise.resolve({
              peerId: `sheet-peer-${String(joinedRooms.length)}`,
              peers: [],
            });
          }
          if (["openChannel", "send", "prove", "leave"].some((verb) => name === `rooms.${verb}`)) {
            return Promise.resolve();
          }
          return undefined;
        },
        dispose() {},
      };
    },
  });

  let workerDeath: Error | null = null;
  const handle = spawnAppWorker({
    app: "sheet",
    label: "Sheet",
    entry: SHEET_ENTRY,
    context: { ...desktop.context, appId: "sheet" },
    current: () => true,
    apps: makeAppsRuntime(desktop),
    appsCatalog: STAGE6A_CATALOG,
    onDeath: (err) => {
      workerDeath = err;
    },
  });

  try {
    await handle.ready;
    const app = required(handle.module.create?.(), "sheet create") as Record<
      string,
      (...args: unknown[]) => unknown
    >;

    // 1. Open spreadsheet with formula =A1+B1 → renders evaluated value "579"!
    await app.show("/Home/Documents/budget.sheet");
    await until(() => desktop.mountedWindows.length === 1, 10_000, "sheet window mount");
    const win = required(desktop.mountedWindows[0], "sheet win");
    await until(() => textOf(win).includes("579"), 5_000, "formula evaluated in worker");
    expect(textOf(win)).toContain("123");
    expect(textOf(win)).toContain("456");
    expect(textOf(win)).toContain("579");

    // 2. Writable DocumentCfg + mirrored history & revert!
    const docCfg = desktop.windowDocs.get(win);
    expect(docCfg).toBeDefined();
    expect(docCfg?.app).toBe("sheet");
    expect(docCfg?.exporter?.formats).toEqual(["pdf", "csv"]);
    await until(
      () => getWindowHistory(win) !== null && getWindowRevert(win) !== null,
      5_000,
      "sheet history/revert mirror",
    );
    const history = required(getWindowHistory(win), "sheet history");
    expect(history.timeline?.().steps).toEqual([]);
    const revert = required(getWindowRevert(win), "sheet revert");
    expect(revert.enabled?.()).toBe(true);

    // 3. Apply a bold formatting command → records history step on main & marks document edited!
    vfs.refusal = Object.assign(new Error("changed since"), { code: "ECHANGED" });
    const boldCmd = required(win.command("sheet.bold"), "sheet.bold");
    expect(boldCmd.run()).toBe(true);
    await until(() => history.canUndo(), 5_000, "history.canUndo updated on main");
    expect(history.timeline?.().steps.length).toBeGreaterThan(0);
    await until(() => isWindowDocumentEdited(win), 5_000, "sheet marked edited on main");

    // The last save of a close says why it failed: the code crosses with it.
    const save = required(docCfg?.save, "sheet save");
    const refused = await Promise.resolve(save(win)).catch((error: unknown) => error);
    expect(refused).toMatchObject({ message: "changed since", code: "ECHANGED" });
    vfs.refusal = null;
    await save(win);

    // Undo from main's mirrored WindowHistory!
    history.undo();
    await until(() => !history.canUndo() && history.canRedo(), 5_000, "undo mirrored back");

    // 4. CSV & PDF export (PDF routed via main PdfExportHost.sheet)!
    const csv = await docCfg?.exporter?.build(win, "csv");
    expect(String(csv)).toContain("123,456,579");
    const pdf = await docCfg?.exporter?.build(win, "pdf");
    expect(pdf).toBeInstanceOf(Blob);
    expect(sheetPdfCalls.length).toBe(1);

    // 5. YoreLink sharing + openUrl(URL) peer join!
    const shareCmd = required(win.command("sheet.share"), "sheet.share");
    expect(shareCmd.run()).toBe(true);
    await until(() => joinedRooms.length >= 1, 5_000, "sheet joined host yorelink room");
    await app.openUrl(new URL(`sheet:join?s=sheetsecret99&k=${hostPubkey}`));
    await until(
      () =>
        desktop.mountedWindows.some((w) => w.name().startsWith("sheet-peer:")) &&
        joinedRooms.length >= 2,
      5_000,
      "sheet peer window mounted and joined room via openUrl(URL)",
    );

    await app.onQuit();
    expect(workerDeath).toBeNull();
  } finally {
    await handle.terminate();
    unbindDesktopBridge();
    unbindDesktopHandlers();
    unbindApps();
    unbindLifecycle();
    unbindClip();
    unbindFs();
    unbindStorage();
    unbindNotices();
    unbindDialogs();
    desktop.dispose();
  }
});

test("a worker app's last save ends the sharing, and the desktop knows it before the save fails", async () => {
  const vfs = new MemoryDocVfs();
  const desktop = createDesktop(vfs);
  const unbindStorage = bindTestStorage(new Map());
  const unbindFs = bindFileSystem(vfs.asAppVfs() as unknown as FileSystemHost);
  const handle = spawnAppWorker({
    app: "shared-documents-fixture",
    label: "Shared Documents",
    entry: SHARED_DOCUMENTS_ENTRY,
    context: { ...desktop.context, appId: "shared-documents-fixture" },
    current: () => true,
    apps: makeAppsRuntime(desktop),
    appsCatalog: STAGE6A_CATALOG,
    onDeath: () => {},
  });
  try {
    await handle.ready;
    const app = required(handle.module.create?.(desktop.context), "fixture create") as unknown as {
      show(): Promise<void>;
      left(): Promise<string[]>;
    };
    await app.show();
    await until(() => desktop.mountedWindows.length === 2, 10_000, "both windows");
    const documentOf = (name: string) => {
      const win = required(
        desktop.mountedWindows.find((candidate) => candidate.name() === name),
        name,
      );
      return { win, cfg: required(desktop.windowDocs.get(win), `${name}'s document`) };
    };

    // It has nothing to write, but a session to leave.
    const shared = documentOf("Shared");
    await lastSave(shared.win, shared.cfg);
    expect(await app.left()).toEqual(["Shared"]);
    expect(hasEndedSharing(shared.win)).toBe(false);

    // The user is told of the failure as soon as it is here, and with it that
    // the sharing has ended.
    const refused = documentOf("Refused");
    const known = await lastSave(refused.win, refused.cfg).then(
      () => "saved",
      (error: unknown) => ({ error, ended: hasEndedSharing(refused.win) }),
    );
    expect(known).toMatchObject({ error: { code: "ENOSPC" }, ended: true });
    expect(await app.left()).toEqual(["Shared", "Refused"]);
  } finally {
    await handle.terminate();
    unbindFs();
    unbindStorage();
    desktop.dispose();
  }
});

test("the user hears which documents an app that is ended did not save", async () => {
  const vfs = new MemoryDocVfs();
  const desktop = createDesktop(vfs);
  const unbindStorage = bindTestStorage(new Map());
  const unbindFs = bindFileSystem(vfs.asAppVfs() as unknown as FileSystemHost);
  const told: string[] = [];
  const unsetNotices = setNotifyWorkerTransport({
    show(text, opts) {
      told.push(`${String(opts.title)}: ${text}`);
      return { dismiss() {} };
    },
    progress: () => expect.unreachable(),
  });
  const handle = spawnAppWorker({
    app: "shared-documents-fixture",
    label: "Shared Documents",
    entry: SHARED_DOCUMENTS_ENTRY,
    context: { ...desktop.context, appId: "shared-documents-fixture" },
    current: () => true,
    apps: makeAppsRuntime(desktop),
    appsCatalog: STAGE6A_CATALOG,
    onDeath: () => {},
    budgetMs: 2000,
  });
  try {
    await handle.ready;
    const app = required(handle.module.create?.(desktop.context), "fixture create") as unknown as {
      show(): Promise<void>;
      showStuck(): Promise<void>;
      onQuit(): Promise<void>;
    };
    await app.show();
    await app.showStuck();
    await until(() => desktop.mountedWindows.length === 4, 10_000, "the windows");
    for (const win of desktop.mountedWindows) setWindowDocumentEdited(win, true);
    await app.onQuit();
    // (Not of “Kept”, which had been saved and not changed since.)
    await until(() => told.length === 2, 10_000, "both notices");
    expect(told.sort()).toEqual([
      "Not Saved: Your latest changes to “Refused” were not saved.",
      "Not Saved: Your latest changes to “Stuck” may be missing. Open it to check.",
    ]);
  } finally {
    await handle.terminate();
    unsetNotices();
    unbindFs();
    unbindStorage();
    desktop.dispose();
  }
}, 30_000);
