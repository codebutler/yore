import type { WidgetId, ContentState } from "../../sdk/platform/renderer/types.ts";
import { parseSdlBuildManifest } from "./sdl-build-manifest.ts";
// Shared harness for Page journeys on the Skia renderer in the real SDL/Metal
// desktop: SDL3 events pushed with SDL_PushEvent (mouse, keys, text input and
// composition), and reads of the mounted rich-text editor's port. Physical
// keyboard, mouse and IME hardware are not exercised.
import { dlopen, FFIType, ptr } from "bun:ffi";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { RichTextAction } from "../../sdk/platform/renderer/rich-text-contract.ts";
import type { NativeTrace } from "./desktop.ts";

// SDL3 event codes, key codes (keycode, scancode) and modifier bits.
export const KEY_DOWN = 0x300,
  KEY_UP = 0x301,
  TEXT_EDITING = 0x302,
  TEXT_INPUT = 0x303;
export const keys = {
  ArrowRight: [0x4000004f, 79],
  ArrowLeft: [0x40000050, 80],
  ArrowDown: [0x40000051, 81],
  ArrowUp: [0x40000052, 82],
  Home: [0x4000004a, 74],
  End: [0x4000004d, 77],
  Backspace: [8, 42],
  Delete: [0x7f, 76],
  Enter: [13, 40],
  Escape: [27, 41],
  Tab: [9, 43],
  c: [0x63, 6],
  f: [0x66, 9],
  v: [0x76, 25],
  x: [0x78, 27],
  z: [0x7a, 29],
} as const;
export const SHIFT = 0x0001,
  ALT = 0x0100,
  GUI = 0x0400;

export async function startPageJourney(
  library: string,
  name: string,
  options: {
    readonly printDestination?: string;
    readonly bootUser?: string;
    /** Boot on this profile (a second desktop on a first's files); the
     *  journey then leaves it in place when it is disposed. */
    readonly profile?: string;
    readonly trace?: (record: NativeTrace) => void;
    readonly disableNetworkAutoConnect?: boolean;
    /** Stored preferences to set before boot (`yore-muted: "1"`). */
    readonly preferences?: Readonly<Record<string, string>>;
  } = {},
) {
  const { startNativeDesktop, createNativeStorage } = await import("./desktop.ts");
  const files = await import("../../sdk/system/files.ts");
  const profile = options.profile ?? (await mkdtemp(join(tmpdir(), `yore-${name}-`)));
  const storage = createNativeStorage(profile);
  storage.local.set("yore.saver.disabled", "1");
  storage.local.set("yore.welcome.disabled", "1");
  if (options.disableNetworkAutoConnect) storage.local.set("yore.yorenet.autoConnect", "0");
  for (const [key, value] of Object.entries(options.preferences ?? {}))
    storage.local.set(key, value);
  storage.dispose();
  const desktop = await startNativeDesktop({
    library,
    profile,
    bootUser: options.bootUser ?? "Page Test",
    printDestination: options.printDestination,
    trace: options.trace,
  });
  // Apps register from their installed files during boot (#1651).
  await desktop.ready;
  const sdl = dlopen(
    parseSdlBuildManifest(await readFile(join(dirname(library), "manifest.json"), "utf8")).sdl.path,
    {
      SDL_PushEvent: { args: [FFIType.ptr], returns: FFIType.bool },
      SDL_SetModState: { args: [FFIType.u16], returns: FFIType.void },
    },
  );
  // SDL reads a text event's string when the desktop polls it: keep each
  // buffer alive for the whole journey.
  const retained: Uint8Array[] = [];
  const push = (event: Uint8Array) => {
    if (!sdl.symbols.SDL_PushEvent(ptr(event))) throw new Error("SDL_PushEvent failed");
  };
  // The buttons held, as SDL reports them on motion events (`state`).
  let held = 0;
  const mouse = (type: 0x400 | 0x401 | 0x402, x: number, y: number, button = 1) => {
    const event = new Uint8Array(128),
      view = new DataView(event.buffer);
    view.setUint32(0, type, true);
    if (type === 0x401) held |= 1 << (button - 1);
    if (type === 0x402) held &= ~(1 << (button - 1));
    if (type === 0x400) view.setUint32(24, held, true);
    else {
      view.setUint8(24, button);
      view.setUint8(25, type === 0x401 ? 1 : 0);
    }
    view.setFloat32(28, x, true);
    view.setFloat32(32, y, true);
    push(event);
  };
  // SDL_EVENT_MOUSE_WHEEL at a window position; `dy` < 0 scrolls down.
  const wheel = (x: number, y: number, dy: number) => {
    const event = new Uint8Array(128),
      view = new DataView(event.buffer);
    view.setUint32(0, 0x403, true);
    view.setFloat32(24, 0, true);
    view.setFloat32(28, dy, true);
    view.setFloat32(36, x, true);
    view.setFloat32(40, y, true);
    view.setInt32(48, Math.round(dy), true);
    push(event);
  };
  const key = (name: keyof typeof keys, modifiers = 0) => {
    const [code, scancode] = keys[name];
    for (const kind of [KEY_DOWN, KEY_UP]) {
      const event = new Uint8Array(128),
        view = new DataView(event.buffer);
      view.setUint32(0, kind, true);
      view.setUint32(24, scancode, true);
      view.setUint32(28, code, true);
      view.setUint16(32, modifiers, true);
      view.setUint8(36, kind === KEY_DOWN ? 1 : 0);
      push(event);
    }
  };
  const text = (type: typeof TEXT_INPUT | typeof TEXT_EDITING, value: string, start = 0) => {
    const bytes = new TextEncoder().encode(value + "\0");
    retained.push(bytes);
    const event = new Uint8Array(128),
      view = new DataView(event.buffer);
    view.setUint32(0, type, true);
    view.setBigUint64(24, BigInt(ptr(bytes)), true);
    if (type === TEXT_EDITING) {
      view.setInt32(32, start, true);
      view.setInt32(36, 0, true);
    }
    push(event);
  };
  /** A test run's window need not hold the OS keyboard focus, and the desktop
   * delivers text only to a focused window: say it has it. */
  const focusWindow = () => {
    const focus = new Uint8Array(128);
    new DataView(focus.buffer).setUint32(0, 0x20e, true); // SDL_EVENT_WINDOW_FOCUS_GAINED
    push(focus);
  };
  const trees = () =>
    desktop.renderer.host.inputRoots
      .snapshot()
      .roots.map((root) => desktop.renderer.host.renderer.tree(root.rootId));
  const editor = () => {
    for (const tree of trees()) for (const [id, port] of tree.richTexts) return { tree, id, port };
    throw new Error("No rich-text editor is mounted");
  };
  const command = (action: RichTextAction) => editor().port.command(action);
  const read = (type: "read-html" | "read-selected-text" | "read-offset-text") => {
    const result = command({ type });
    if (result?.type !== "string") throw new Error(`No ${type}`);
    return result.value;
  };
  const until = async (what: string, ready: () => boolean | Promise<boolean>, ms = 10_000) => {
    const end = performance.now() + ms;
    while (!(await ready())) {
      if (performance.now() > end) throw new Error(`Timed out waiting for ${what}`);
      await Bun.sleep(10);
    }
  };
  /** Let the pump deliver queued SDL events and the owner present them. */
  const settle = async () => {
    await Bun.sleep(150);
    const result = command({ type: "checkpoint-html" });
    if (result?.type === "string-task") await result.value;
  };
  const capture = async (dir: string | undefined, name: string) => {
    await Bun.sleep(300);
    if (dir) await Bun.write(join(dir, `${name}.png`), desktop.renderer.screenshot());
  };
  /** The window position of a document offset, from the editor's caret. */
  const pointAt = async (offset: number) => {
    command({ type: "set-selection", selection: { from: offset, to: offset } });
    await settle();
    const caret = desktop.renderer.host.renderer.editingTarget()?.caret;
    if (!caret) throw new Error("The editor reported no caret");
    return { x: caret.left + 1, y: caret.top + caret.height / 2 };
  };
  /** Write a Page document and open it, waiting for its editor and window. */
  const openPage = async (path: string, body: string) => {
    await files.write(path, { type: "page", creator: "page", body });
    const page = await (await import("../../sdk/system/apps.ts")).loadAppModule("page");
    if (!page.openFile) throw new Error("Page has no openFile handler");
    await page.openFile({ path });
    await until("the editor", () => {
      try {
        return !!desktop.renderer.host.renderer.editingTarget()?.caret;
      } catch {
        return false;
      }
    });
    await Bun.sleep(800); // the window's opening effect
    focusWindow();
  };
  /** Find a widget by a predicate over its retained content. */
  const find = (match: (content: ContentState) => boolean) => {
    for (const tree of trees()) {
      let found: WidgetId | null = null;
      tree.scene.walk((node) => {
        if (found === null && match(node.state.content)) found = node.id;
      });
      const readFound = (): WidgetId | null => found;
      const id = readFound();
      if (id !== null) return { tree, id, rect: tree.rect(id) };
    }
    return null;
  };
  const dispose = async () => {
    try {
      await desktop.dispose();
      await desktop.closed;
    } finally {
      sdl.close();
      if (!options.profile) await rm(profile, { recursive: true });
      retained.length = 0;
    }
  };
  return {
    desktop,
    files,
    mouse,
    wheel,
    key,
    text,
    focusWindow,
    trees,
    editor,
    command,
    read,
    until,
    settle,
    capture,
    pointAt,
    openPage,
    /** Holds modifiers (SHIFT/ALT/GUI) for mouse events, which read SDL's
     *  modifier state rather than any key event; 0 lets them go. */
    holdModifiers: (mask: number) => {
      sdl.symbols.SDL_SetModState(mask);
    },
    find,
    dispose,
  };
}
