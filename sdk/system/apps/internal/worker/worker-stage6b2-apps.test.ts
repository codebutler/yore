// End-to-end real-Worker tests for Stage 6b-2 rich-text editors
// (`apps/page`, `apps/slide`): RichTextEditor async task / growable SAB sync
// read / write bridging, declared synchronous verdict policies
// (allowedLinkSchemes, handledLinkSchemes, pastePolicy, keyPolicy, context
// menu, Tab), worker edit.* command bridging, SlideObjectView in-place text
// editing, SlidePaintLayer CanvasDrawing bridge, Slide scripting verbs,
// Play/Present overlays, and Wren button scripts (#2703).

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
import { bindAudioGraphHost, type AudioGraphHost } from "../../../../platform/audio.ts";
import { bindAppRuntime } from "../../../apps.ts";
import { bindFileSystem, type FileSystemHost } from "../../../files/internal/files-binding.ts";
import type { AppRuntime } from "../app-runtime.ts";
import type { AppFactoryContext, AppWindowContext } from "../app-registry-types.ts";
import type { WindowManifest } from "../../../windows/internal/window-mount-contract.ts";
import type { WorkerAppMeta } from "../../../../gui/internal/app-worker-protocol.ts";
import type { DocumentCfg } from "../../../documents/model.ts";
import type {
  RichTextEmbedInfo,
  RichTextTreeNode,
} from "../../../../platform/renderer/rich-text-contract.ts";
import {
  getWindowHistory,
  getWindowRevert,
} from "../../../windows/internal/window-policy-state.ts";
import { spawnAppWorker, type AppWorkerOptions } from "./app-worker-client.ts";
import {
  registerDesktopWorkerServiceHandlers,
  registerDesktopWorkerStateBridge,
} from "./worker-service-handlers.ts";
import { required } from "../../../../std/testing/required.ts";
import {
  vfsAppDataFolder,
  vfsAppDataRoot,
  vfsFolder,
} from "../../../files/internal/vfs-folders.ts";

const REPO_ROOT = resolve(import.meta.dir, "../../../../..");
const PAGE_ENTRY = new URL("../../../../../apps/page/index.ts", import.meta.url).href;
const SLIDE_ENTRY = new URL("../../../../../apps/slide/index.ts", import.meta.url).href;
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

function findVisible(node: WidgetNode, pred: (node: WidgetNode) => boolean): WidgetNode | null {
  if (widgetKernel(node).state.layout.hidden === true) return null;
  if (pred(node)) return node;
  for (const child of node.childNodes) {
    const found = findVisible(child, pred);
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

function stripTags(html: string): string {
  return html
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function treeFromHtml(html: string): RichTextTreeNode {
  const plain = stripTags(html);
  return {
    nodeType: 11,
    namespace: null,
    attributes: {},
    childNodes: [
      {
        nodeType: 1,
        tagName: "P",
        namespace: "http://www.w3.org/1999/xhtml",
        attributes: {},
        childNodes: plain
          ? [
              {
                nodeType: 3,
                data: plain,
                namespace: null,
                attributes: {},
                childNodes: [],
              },
            ]
          : [],
      },
    ],
  };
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
          const err = Object.assign(new Error(`ENOENT: ${path}`), { code: "ENOENT" });
          return Promise.reject(err);
        }
        return Promise.resolve({ ...found });
      },
      readById: (id: string) => {
        const found = this.byId.get(id);
        if (!found) {
          const err = Object.assign(new Error(`ENOENT: ${id}`), { code: "ENOENT" });
          return Promise.reject(err);
        }
        return Promise.resolve({ ...found });
      },
      write: (path: string, record: { type?: string; creator?: string; body?: string }) =>
        Promise.resolve({ ...this.setFile(path, record) }),
      writeById: (id: string, record: { type?: string; creator?: string; body?: string }) => {
        const existing = this.byId.get(id);
        if (!existing) {
          const err = Object.assign(new Error(`ENOENT: ${id}`), { code: "ENOENT" });
          return Promise.reject(err);
        }
        return Promise.resolve({ ...this.setFile(existing.path, record) });
      },
      readBlob: (path: string) => {
        const found = this.entries.get(path);
        return Promise.resolve(new Blob([found?.body ?? ""]));
      },
      readURL: () => Promise.resolve("data:text/plain,"),
      watch: () => () => {},
      subscribe: () => () => {},
      move: () => Promise.resolve(),
      copy: () => Promise.resolve(),
      remove: () => Promise.resolve(),
      moveToTrash: () => Promise.resolve(),
      listVersions: () => Promise.resolve([]),
    } as unknown as AppFactoryContext["vfs"];
  }
}

interface RichTextMockState {
  html: string;
  selectedEmbed: RichTextEmbedInfo | null;
  activeFormats: string[];
  removedEmbeds: string[];
  tabHandled: boolean;
  tabCount: number;
  printed: number;
  history: {
    undo: Array<{ id: number; label: string }>;
    redo: Array<{ id: number; label: string }>;
  };
}

function createDesktop(vfs: MemoryDocVfs, richState: RichTextMockState) {
  const renderer = new RecordingRenderer();
  const richHtmlById = new Map<number, string>();
  const canvasSizes = new Map<number, { width: number; height: number }>();
  const canvasPixels = new Map<number, Uint8ClampedArray>();
  const mountedOverlays: WidgetNode[] = [];
  const origCommand = renderer.command.bind(renderer);

  renderer.command = (tree, command): RenderResult => {
    if (command.type === "measure" || command.type === "measure-layout") {
      return {
        type: "rect",
        rect: { left: 10, top: 20, right: 650, bottom: 420, width: 640, height: 400 },
      };
    }
    if (command.type === "window-frame" && command.command.type === "read-frame") {
      return {
        type: "window-frame",
        result: {
          type: "frame",
          frame: { left: 40, top: 40, width: 720, height: 540 },
        },
      };
    }
    if (command.type === "print") {
      richState.printed++;
      return { type: "print-task", value: Promise.resolve() };
    }
    if (command.type === "canvas-surface") {
      const sz = canvasSizes.get(command.id) ?? { width: 640, height: 400 };
      if (command.action.type === "decode-image") {
        return { type: "canvas-size", width: 4, height: 4 };
      }
      if (command.action.type === "read-pixels") {
        const existing = canvasPixels.get(command.id);
        const w = command.action.width || sz.width;
        const h = command.action.height || sz.height;
        const data = existing ? new Uint8ClampedArray(existing) : new Uint8ClampedArray(w * h * 4);
        return { type: "canvas-pixels", pixels: { width: w, height: h, data } };
      }
      if (command.action.type === "write-pixels") {
        canvasSizes.set(command.id, {
          width: command.action.pixels.width,
          height: command.action.pixels.height,
        });
        canvasPixels.set(command.id, new Uint8ClampedArray(command.action.pixels.data));
        return { type: "none" };
      }
      if (command.action.type === "encode-png") {
        return {
          type: "canvas-bytes",
          bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        };
      }
      return origCommand(tree, command);
    }
    if (command.type === "rich-text") {
      const getHtml = () => richHtmlById.get(command.id) ?? richState.html;
      const setHtml = (next: string) => {
        richHtmlById.set(command.id, next);
        richState.html = next;
      };
      switch (command.action.type) {
        case "load-html":
        case "receive-html":
          setHtml(command.action.html);
          return {
            type: "rich-text",
            result: { type: "string-task", value: Promise.resolve(getHtml()) },
          };
        case "receive-over": {
          const { content, over } = command.action;
          const isTaken = over === getHtml();
          if (isTaken && "html" in content) setHtml(content.html);
          return {
            type: "rich-text",
            result: {
              type: "nullable-string-task",
              value: Promise.resolve(isTaken ? getHtml() : null),
            },
          };
        }
        case "load-tree":
          return {
            type: "rich-text",
            result: { type: "string-task", value: Promise.resolve(getHtml()) },
          };
        case "set-html":
          setHtml(command.action.html);
          return { type: "none" };
        case "read-html":
        case "read-standalone-html":
          return { type: "rich-text", result: { type: "string", value: getHtml() } };
        case "checkpoint-html":
          return {
            type: "rich-text",
            result: { type: "string-task", value: Promise.resolve(getHtml()) },
          };
        case "checkpoint-tree":
          return {
            type: "rich-text",
            result: { type: "tree-task", value: Promise.resolve(treeFromHtml(getHtml())) },
          };
        case "checkpoint-document":
          return {
            type: "rich-text",
            result: {
              type: "document-snapshot-task",
              value: Promise.resolve({ html: getHtml(), tree: treeFromHtml(getHtml()) }),
            },
          };
        case "read-plain-text":
        case "read-offset-text":
          return { type: "rich-text", result: { type: "string", value: stripTags(getHtml()) } };
        case "read-length":
          return {
            type: "rich-text",
            result: { type: "number", value: stripTags(getHtml()).length },
          };
        case "read-selection":
          return {
            type: "rich-text",
            result: { type: "selection", value: { from: 0, to: 5, direction: "forward" } },
          };
        case "read-selected-text":
          return {
            type: "rich-text",
            result: { type: "string", value: stripTags(getHtml()).slice(0, 5) },
          };
        case "read-format-state":
          return {
            type: "rich-text",
            result: {
              type: "format-state",
              value: { active: richState.activeFormats as never[], block: "P" },
            },
          };
        case "format":
          if (!richState.activeFormats.includes(command.action.command)) {
            richState.activeFormats.push(command.action.command);
          }
          return { type: "none" };
        case "read-history":
          return { type: "rich-text", result: { type: "history", value: richState.history } };
        case "history-action":
          return {
            type: "rich-text",
            result: { type: "string-task", value: Promise.resolve(getHtml()) },
          };
        case "read-selected-embed":
          return { type: "rich-text", result: { type: "embed", value: richState.selectedEmbed } };
        case "remove-embed":
          richState.removedEmbeds.push(command.action.embedId);
          richState.selectedEmbed = null;
          return {
            type: "rich-text",
            result: { type: "string-task", value: Promise.resolve(getHtml()) },
          };
        case "read-host-rect":
          return {
            type: "rich-text",
            result: {
              type: "rect",
              value: { left: 10, top: 20, right: 650, bottom: 420, width: 640, height: 400 },
            },
          };
        case "tab":
          richState.tabCount++;
          return { type: "rich-text", result: { type: "boolean", value: richState.tabHandled } };
        case "export-pdf":
          return {
            type: "rich-text",
            result: {
              type: "bytes-task",
              value: Promise.resolve(new Uint8Array([0x25, 0x50, 0x44, 0x46])),
            },
          };
        case "insert-inline":
        case "set-link":
        case "replace-ranges":
        case "paste-text":
        case "set-embed-layout":
          return {
            type: "rich-text",
            result: { type: "string-task", value: Promise.resolve(getHtml()) },
          };
        case "replace-embed":
          return {
            type: "rich-text",
            result: { type: "nullable-string-task", value: Promise.resolve("emb-next") },
          };
        default:
          return { type: "none" };
      }
    }
    return origCommand(tree, command);
  };

  const keyboardGrabs: Array<{
    name: string;
    handler: Parameters<KeyboardRegistrationPort["push"]>[1];
  }> = [];
  const keyboardPort: KeyboardRegistrationPort = {
    push: (name, handler) => {
      const entry = { name, handler };
      keyboardGrabs.push(entry);
      return () => {
        const idx = keyboardGrabs.indexOf(entry);
        if (idx >= 0) keyboardGrabs.splice(idx, 1);
      };
    },
    pushRoute: () => () => {},
  };

  const environment = new UiEnvironment(
    {
      geometry: {
        read: () => ({ width: 1280, height: 800, scale: 1 }),
        subscribe: () => () => {},
      },
      preferences: {
        read: () => ({
          palette: themePalette("light"),
          colorScheme: "light" as const,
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
          const timer = setTimeout(() => {
            cb(performance.now());
          }, 0);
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
        read: async (path: string) => new Uint8Array(await readFile(resolve(REPO_ROOT, path))),
      },
      fonts: { ready: async () => {} },
      links: { open: () => {} },
    },
    (rootNode, owner) => {
      mountedOverlays.push(rootNode);
      const mounted = widgetKernel(rootNode).mount(renderer, undefined, owner, {
        hostServices: { widgetState: memoryWidgetState() },
      });
      return {
        dispose: () => {
          const idx = mountedOverlays.indexOf(rootNode);
          if (idx >= 0) mountedOverlays.splice(idx, 1);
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
    mount: async (manifest: WindowManifest) => {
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
      const tree = widgetKernel(win).mount(renderer, undefined, environment, {
        hostServices: { widgetState: memoryWidgetState() },
      });
      win.own(() => {
        tree.dispose();
      });
      windowSystem(win).configure({
        app: manifest.app,
        ...(manifest.instanceKey !== undefined ? { instanceKey: manifest.instanceKey } : {}),
      });
      if (manifest.document) windowDocs.set(win, manifest.document as DocumentCfg);
      mountedWindows.push(win);
      if (key) instances.set(key, win);
      win.own(() => {
        const idx = mountedWindows.indexOf(win);
        if (idx >= 0) mountedWindows.splice(idx, 1);
        if (key && instances.get(key) === win) instances.delete(key);
        beforeCloseByWindow.delete(win);
        windowDocs.delete(win);
      });
      await manifest.setup?.(win);
      tree.flush();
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
    mountedOverlays,
    keyboardGrabs,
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

const STAGE6B2_CATALOG: readonly WorkerAppMeta[] = [
  { id: "page", label: "Page", kind: "app", category: "desk", scheme: "page", dynamic: false },
  { id: "slide", label: "Slide", kind: "app", category: "desk", scheme: "slide", dynamic: false },
  { id: "mail", label: "Mail", kind: "app", category: "net", scheme: "mail", dynamic: false },
  { id: "help", label: "Help", kind: "app", category: "system", dynamic: false },
];

test("apps/page runs in a real worker: RichTextEditor protocol, declared sync verdicts, edit context menu, print & export", async () => {
  const initialHtml = "<p>Hello <b>world</b> from Page</p>";
  const vfs = new MemoryDocVfs([
    { path: "/Home", name: "Home", type: "folder" },
    { path: "/Home/Documents", name: "Documents", type: "folder" },
    { path: "/Home/Documents/Page", name: "Page", type: "folder" },
    {
      path: "/Home/Documents/Page/Letter.page",
      name: "Letter.page",
      type: "page",
      creator: "page",
      body: initialHtml,
    },
  ]);
  const richState: RichTextMockState = {
    html: "",
    selectedEmbed: null,
    activeFormats: [],
    removedEmbeds: [],
    tabHandled: true,
    tabCount: 0,
    printed: 0,
    history: { undo: [{ id: 1, label: "Typing" }], redo: [] },
  };
  const desktop = createDesktop(vfs, richState);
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
  const dispatchedUrls: string[] = [];
  const unbindApps = bindAppRuntime({
    APPS: {
      page: { kind: "app" },
      slide: { kind: "app" },
      mail: { kind: "app" },
    },
    loadAppModule: (id: string) =>
      Promise.resolve({
        openUrl: (url: unknown) => {
          dispatchedUrls.push(`${id}:${String(url)}`);
        },
      }),
  } as unknown as AppRuntime);
  const unbindDesktopHandlers = registerDesktopWorkerServiceHandlers({});
  const unbindDesktopBridge = registerDesktopWorkerStateBridge({
    readInitState: () => ({
      yorenetRelayCount: 0,
      remoteDesktop: { availability: "offline", remoteControlActive: false, sessions: [] },
    }),
    attachWorker: () => ({
      refreshBeforeShow: () => {},
      refreshYorenetRelayCount: () => {},
      setWebRequestLogSubscribed: () => {},
      dispose: () => {},
    }),
  });

  const deaths: Error[] = [];
  const handle = spawnAppWorker({
    app: "page",
    label: "Page",
    entry: PAGE_ENTRY,
    context: { ...desktop.context, appId: "page" },
    current: () => true,
    apps: makeAppsRuntime(desktop),
    appsCatalog: STAGE6B2_CATALOG,
    onDeath: (error) => {
      deaths.push(error);
    },
  });

  try {
    await handle.ready;
    const mod = handle.module.create(desktop.context);
    await mod.openFile?.({
      path: "/Home/Documents/Page/Letter.page",
      name: "Letter.page",
      type: "page",
    });

    await until(() => desktop.mountedWindows.length === 1, 15_000, "page window mounted");
    const win = required(desktop.mountedWindows[0], "page window");
    const editor = required(
      find(win, (n) => n.kind === "rich-text-editor"),
      "page rich-text-editor",
    );

    // Wait for initial load, status counts, and history/revert mirroring.
    await until(
      () =>
        richState.html === initialHtml &&
        textOf(win).includes("4 words") &&
        getWindowHistory(win) !== null &&
        getWindowRevert(win) !== null,
      15_000,
      "page loaded + status + history/revert mirrored",
    );

    // 1. Declared URL policy answered synchronously on main.
    expect(
      desktop.renderer.emit({
        type: "rich-text-url-policy",
        id: editor.id,
        href: "slide:deck-1",
      }),
    ).toEqual({ type: "rich-text-url-policy", allowed: true });
    expect(
      desktop.renderer.emit({
        type: "rich-text-url-policy",
        id: editor.id,
        href: "javascript:alert(1)",
      }),
    ).toEqual({ type: "rich-text-url-policy", allowed: false });

    // 2. Declared paste policy answered synchronously on main (HTML, Shift plain, portable #link=).
    expect(
      desktop.renderer.emit({
        type: "rich-text-paste",
        id: editor.id,
        sample: { text: "hello", html: "<i>hello</i>", shift: false },
      }),
    ).toEqual({ type: "rich-text-paste", verdict: { insertHtml: "<i>hello</i>" } });
    expect(
      desktop.renderer.emit({
        type: "rich-text-paste",
        id: editor.id,
        sample: { text: "hello", html: "<i>hello</i>", shift: true },
      }),
    ).toEqual({ type: "rich-text-paste", verdict: { insertText: "hello" } });
    expect(
      desktop.renderer.emit({
        type: "rich-text-paste",
        id: editor.id,
        sample: {
          text: "https://example.test/#link=mail%3Aada%40yore",
          html: "",
          shift: false,
        },
      }),
    ).toEqual({ type: "rich-text-paste", verdict: { insertText: "mail:ada@yore" } });

    // 3. Declared link-click policy consumes internal scheme synchronously & dispatches via urls.openLinkUrl.
    expect(
      desktop.renderer.emit({ type: "rich-text-link", id: editor.id, href: "slide:demo" }),
    ).toEqual({ type: "consume" });
    expect(
      desktop.renderer.emit({ type: "rich-text-link", id: editor.id, href: "https://example.com" }),
    ).toEqual({ type: "ignored" });
    await until(
      () => dispatchedUrls.some((entry) => entry.includes("slide:demo")),
      10_000,
      "page dispatched internal URL",
    );

    // 4. Declared embed-delete keyPolicy returns prevent-default synchronously & removes embed in worker.
    richState.selectedEmbed = {
      id: "emb-clip-1",
      kind: "clipart",
      from: 0,
      rect: { left: 10, top: 10, right: 50, bottom: 50, width: 40, height: 40 },
    };
    expect(
      desktop.renderer.emit({
        type: "key",
        id: editor.id,
        kind: "down",
        key: "Backspace",
        code: "Backspace",
        repeat: false,
        composing: false,
        modifiers: { shift: false, alt: false, ctrl: false, meta: false },
      }),
    ).toEqual({ type: "prevent-default" });
    await until(
      () => richState.removedEmbeds.includes("emb-clip-1"),
      10_000,
      "worker removed selected embed",
    );

    // 5. Built-in Tab runs synchronously once on main.
    const tabsBefore = richState.tabCount;
    expect(
      desktop.renderer.emit({
        type: "key",
        id: editor.id,
        kind: "down",
        key: "Tab",
        code: "Tab",
        repeat: false,
        composing: false,
        modifiers: { shift: false, alt: false, ctrl: false, meta: false },
      }),
    ).toEqual({ type: "consume" });
    await new Promise((r) => setTimeout(r, 80));
    expect(richState.tabCount - tabsBefore).toBe(1);

    // 6. Right-click context menu consumes synchronously & opens worker menu with Edit + Format rows.
    const overlaysBefore = desktop.mountedOverlays.length;
    expect(
      desktop.renderer.emit({
        type: "rich-text-context-menu",
        id: editor.id,
        sample: {
          clientX: 140,
          clientY: 120,
          modifiers: { shift: false, alt: false, ctrl: false, meta: false },
          selection: { from: 0, to: 5, direction: "forward" },
          selectedText: "Hello",
          link: null,
          embed: null,
          editable: true,
        },
      }),
    ).toEqual({ type: "consume" });
    await until(
      () => {
        if (desktop.mountedOverlays.length <= overlaysBefore) return false;
        const overlay = desktop.mountedOverlays.at(-1);
        return overlay !== undefined && textOf(overlay).length > 0;
      },
      10_000,
      "page context menu overlay opened with items",
    );
    const menuOverlay = required(desktop.mountedOverlays.at(-1), "page context menu overlay");
    const menuText = textOf(menuOverlay);
    expect(menuText).toContain("Copy");
    expect(menuText).toContain("Bold");
    expect(menuText).toContain("Insert Link");

    // 7. Toolbar format command, Print, and PDF/HTML/Markdown exports cross cleanly.
    win.command("page.bold")?.run();
    await until(() => richState.activeFormats.includes("bold"), 10_000, "page.bold forwarded");

    win.command("page.print")?.run();
    await until(() => richState.printed >= 1, 10_000, "page.print forwarded");

    const docCfg = required(desktop.windowDocs.get(win), "page DocumentCfg");
    const htmlExport = await docCfg.exporter?.build(win, "html");
    expect(typeof htmlExport).toBe("string");
    expect(String(htmlExport)).toContain("Hello");

    const mdExport = await docCfg.exporter?.build(win, "md");
    expect(typeof mdExport).toBe("string");
    expect(String(mdExport)).toContain("Hello");

    const pdfExport = await docCfg.exporter?.build(win, "pdf");
    expect(pdfExport instanceof Blob).toBe(true);
    expect((pdfExport as Blob).size).toBe(4);

    await mod.onQuit?.();
    expect(deaths).toEqual([]);
  } finally {
    await handle.terminate();
    desktop.dispose();
    unbindDesktopBridge();
    unbindDesktopHandlers();
    unbindApps();
    unbindVfs();
    unbindClip();
    unbindLife();
    unbindStorage();
  }
}, 30_000);

test("apps/slide runs in a real worker: deck editing, scripting verbs, in-place RichTextEditor, Play/Present, Print & Wren button scripts", async () => {
  const sampleStack = JSON.stringify({
    version: 2,
    width: 640,
    height: 400,
    current: 0,
    backgrounds: [{ id: "bg-1", paint: "", objects: [] }],
    cards: [
      {
        id: "card-1",
        bgId: "bg-1",
        transition: "none",
        paint: "",
        objects: [
          {
            id: "txt-1",
            kind: "text",
            x: 20,
            y: 20,
            w: 240,
            h: 60,
            content: "Card One Title",
          },
          {
            id: "btn-1",
            kind: "button",
            x: 20,
            y: 100,
            w: 120,
            h: 36,
            label: "Next Script",
            link: { kind: "script", src: "Slide.beep()\nSlide.next()" },
          },
        ],
      },
      {
        id: "card-2",
        bgId: "bg-1",
        transition: "dissolve",
        paint: "",
        objects: [
          {
            id: "txt-2",
            kind: "text",
            x: 20,
            y: 20,
            w: 240,
            h: 60,
            content: "Card Two Body",
          },
        ],
      },
    ],
  });
  const vfs = new MemoryDocVfs([
    { path: "/Home", name: "Home", type: "folder" },
    { path: "/Home/Documents", name: "Documents", type: "folder" },
    { path: "/Home/Documents/Slide", name: "Slide", type: "folder" },
    {
      path: "/Home/Documents/Slide/Deck.slide",
      name: "Deck.slide",
      type: "slide",
      creator: "slide",
      body: sampleStack,
    },
  ]);
  const richState: RichTextMockState = {
    html: "<p>Card One Title</p>",
    selectedEmbed: null,
    activeFormats: [],
    removedEmbeds: [],
    tabHandled: false,
    tabCount: 0,
    printed: 0,
    history: { undo: [], redo: [] },
  };
  const desktop = createDesktop(vfs, richState);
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
  const unbindCanvasImg = bindCanvasImageHost({
    measureImage: () => Promise.resolve({ width: 64, height: 48 }),
  });
  let beepCount = 0;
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
    playEncoded: () => Promise.resolve(null),
    playPcm: () => Promise.resolve(null),
    createMixBus: () => {
      throw new Error("unused");
    },
    createDacToneBus: () => {
      throw new Error("unused");
    },
    createPcmStream: () => {
      throw new Error("unused");
    },
  } as unknown as AudioGraphHost);
  const unbindVfs = bindFileSystem(vfs.asAppVfs() as unknown as FileSystemHost);
  const unbindApps = bindAppRuntime({ APPS: {} } as unknown as AppRuntime);
  const unbindDesktopHandlers = registerDesktopWorkerServiceHandlers({
    "audio.beep": () => {
      beepCount++;
    },
  });
  const unbindDesktopBridge = registerDesktopWorkerStateBridge({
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

  const deaths: Error[] = [];
  const handle = spawnAppWorker({
    app: "slide",
    label: "Slide",
    entry: SLIDE_ENTRY,
    wren: true,
    context: { ...desktop.context, appId: "slide" },
    current: () => true,
    apps: makeAppsRuntime(desktop),
    appsCatalog: STAGE6B2_CATALOG,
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
    const mod = handle.module.create(desktop.context) as unknown as {
      openFile: (e: { path: string; name: string; type: string }) => Promise<void>;
      onQuit: () => Promise<void>;
      count: () => Promise<number>;
      current: () => Promise<number>;
      next: () => Promise<void>;
      previous: () => Promise<void>;
      last: () => Promise<void>;
      first: () => Promise<void>;
      goTo: (args: { card: number }) => Promise<void>;
    };
    await mod.openFile({
      path: "/Home/Documents/Slide/Deck.slide",
      name: "Deck.slide",
      type: "slide",
    });

    await until(() => desktop.mountedWindows.length === 1, 15_000, "slide window mounted");
    const win = required(desktop.mountedWindows[0], "slide window");
    await until(
      () =>
        textOf(win).includes("Card One Title") &&
        getWindowHistory(win) !== null &&
        getWindowRevert(win) !== null,
      15_000,
      "slide deck rendered + history/revert mirrored",
    );

    // 1. Scripting RPC verbs navigate across cards cleanly.
    expect(await mod.count()).toBe(2);
    expect(await mod.current()).toBe(1);
    await mod.next();
    await until(() => textOf(win).includes("Card Two Body"), 10_000, "slide navigated to card 2");
    expect(await mod.current()).toBe(2);
    await mod.first();
    await until(() => textOf(win).includes("Card One Title"), 10_000, "slide returned to card 1");
    expect(await mod.current()).toBe(1);

    // 2. SlidePaintLayer canvas exists in the designer tree.
    expect(find(win, (n) => n.kind === "canvas")).not.toBeNull();

    // 2b. Double-clicking a text object mounts SlideObjectView's in-place RichTextEditor.
    const designSurface = required(
      findVisible(win, (n) => widgetKernel(n).state.semantics.label === "Design surface"),
      "Slide Design surface",
    );
    const captureLayer = required(designSurface.childNodes[3], "Design surface capture layer");
    desktop.renderer.emit({
      type: "press",
      id: captureLayer.id,
      button: 0,
      clientX: 60,
      clientY: 60,
      clickCount: 2,
      bounds: { left: 10, top: 20, right: 650, bottom: 420, width: 640, height: 400 },
      modifiers: { ctrl: false, meta: false, shift: false, alt: false },
    });
    await until(
      () => findVisible(win, (n) => n.kind === "rich-text-editor") !== null,
      10_000,
      "SlideObjectView in-place RichTextEditor mounted",
    );
    const inPlaceEditor = required(
      findVisible(win, (n) => n.kind === "rich-text-editor"),
      "SlideObjectView in-place RichTextEditor",
    );
    expect(inPlaceEditor).not.toBeNull();
    // Exiting edit via Escape / Play commits via readHtml/readTree cleanly.

    // 3. Play mode + Wren button script (`Slide.beep(); Slide.next()`).
    win.command("slide.play")?.run();
    await until(
      () =>
        findVisible(
          win,
          (n) => n.kind === "button" && widgetKernel(n).state.content.text === "Stop",
        ) !== null &&
        findVisible(
          win,
          (n) => n.kind === "button" && widgetKernel(n).state.content.text === "Next Script",
        ) !== null,
      10_000,
      "slide play bar and play button visible",
    );
    const playBtn = required(
      findVisible(
        win,
        (n) => n.kind === "button" && widgetKernel(n).state.content.text === "Next Script",
      ),
      "Next Script play button",
    );
    desktop.renderer.emit({
      type: "press",
      id: playBtn.id,
      button: 0,
      clientX: 40,
      clientY: 110,
      clickCount: 1,
      bounds: { left: 20, top: 100, right: 140, bottom: 136, width: 120, height: 36 },
      modifiers: { ctrl: false, meta: false, shift: false, alt: false },
    });
    await until(
      async () => (await mod.current()) === 2 && beepCount >= 1,
      15_000,
      "slide Wren button script executed beep + Slide.next()",
    );
    // Stop Play mode.
    const stopBtn = findVisible(
      win,
      (n) => n.kind === "button" && widgetKernel(n).state.content.text === "Stop",
    );
    if (stopBtn) {
      desktop.renderer.emit({
        type: "press",
        id: stopBtn.id,
        button: 0,
        clientX: 10,
        clientY: 10,
        clickCount: 1,
        bounds: { left: 0, top: 0, right: 60, bottom: 24, width: 60, height: 24 },
        modifiers: { ctrl: false, meta: false, shift: false, alt: false },
      });
    }
    await until(() => textOf(win).includes("Card Two Body"), 10_000, "slide exited play mode");

    // 4. Presentation mode opens full-screen overlay + grabs slide-present keyboard lane.
    const overlaysBefore = desktop.mountedOverlays.length;
    win.command("slide.present")?.run();
    await until(
      () => desktop.mountedOverlays.length > overlaysBefore && desktop.keyboardGrabs.length > 0,
      10_000,
      "slide presentation overlay opened",
    );
    // Press Escape to exit presentation.
    const grab = required(desktop.keyboardGrabs.at(-1), "presentation keyboard grab");
    grab.handler({
      kind: "down",
      key: "Escape",
      code: "Escape",
      keyCode: 27,
      location: 0,
      repeat: false,
      composing: false,
      ctrl: false,
      meta: false,
      alt: false,
      shift: false,
      inText: false,
      inLocalControl: false,
      inMultilineText: false,
      preventDefault() {},
      stopPropagation() {},
      consume() {},
    });
    await until(
      () => desktop.mountedOverlays.length === overlaysBefore,
      10_000,
      "slide presentation closed on Escape",
    );

    // 5. Print cards command forwards print-task cleanly.
    win.command("slide.print")?.run();
    await until(() => richState.printed >= 1, 10_000, "slide.print forwarded");

    await mod.onQuit();
    expect(deaths).toEqual([]);
  } finally {
    await handle.terminate();
    desktop.dispose();
    unbindDesktopBridge();
    unbindDesktopHandlers();
    unbindApps();
    unbindVfs();
    unbindAudio();
    unbindCanvasImg();
    unbindClip();
    unbindLife();
    unbindStorage();
  }
}, 40_000);
