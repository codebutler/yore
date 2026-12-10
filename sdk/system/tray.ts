/**
 * Puts an icon in the system tray: a running program's glyph beside the clock, with a menu and a click.
 *
 * An icon keeps its program running: a program whose last window closes
 * stays alive while its icon is in the tray, so a tray icon is how a
 * program lives in the background. The icon goes when the program ends.
 *
 * Give an icon a `menu` and a right-click opens it (so does a click, unless
 * `Tray.onClick` handles clicks). Set `attention` to draw the eye to it,
 * and `flashActivity` to pulse it once.
 *
 * A program's icon ids are its own: two programs may each have a "main".
 *
 * @example
 * ```wren
 * import "system/tray" for Tray
 * import "gui/toolkit" for Menu
 * var menu = Menu.new().add(Menu.new("Hello").onClick {|e| System.print("hi") })
 * Tray.add({"id": "main", "icon": "px-heart", "label": "Hello", "menu": menu})
 * Tray.onClick("main") {|e| System.print("clicked") }
 * System.print(Tray.has("main")) //> true
 * Tray.remove("main")
 * ```
 *
 * @example
 * ```ts
 * import { add, onClick, update } from "../../sdk/system/tray.ts";
 * add({ id: "demo", icon: "px-heart", label: "Demo" });
 * onClick("demo", () => update("demo", { attention: false }));
 * ```
 *
 * @wren-service
 */

import {
  iconById,
  patchIcon,
  pulseIcon,
  putIcon,
  removeIcon,
  setHandler,
  trayIcons,
  type TrayClickSample,
  type TrayContextSample,
} from "./tray/internal/model.ts";
import { programSpec, type Program } from "./program/internal/program.ts";
import {
  dropProgramIcon,
  noteProgramIcon,
  programTrayIconCount,
} from "./tray/internal/program-icons.ts";
import { trayWorkerTransport } from "./tray/internal/transport.ts";
import type { Color, Menu } from "../gui/toolkit.ts";

export type {
  TrayClickSample,
  TrayContextSample,
  TrayModifiers,
  TrayRect,
} from "./tray/internal/model.ts";

/** An icon: what the tray shows for it. */
export interface TrayIconSpec {
  /** Its id, the program's own name for it. */
  id: string;
  /** Its tooltip. */
  label?: string;
  /** Its glyph: a pixel icon's class (`px-heart`). */
  icon?: string | null;
  /** A tint for its glyph (a theme colour, so it follows the accent). */
  color?: Color;
  /** Draws the eye: the icon is held down and pulses a dot. */
  attention?: boolean;
  /** Shows a small equalizer instead of the glyph (something is playing). */
  playing?: boolean;
  /** The equalizer's three bar levels, 0 to 1. */
  equalizer?: readonly number[];
  /** Opened by a right-click (and by a click, with no click handler). */
  menu?: Menu | null;
}

/** What changes on an icon: any of its fields but its id. */
export type TrayIconPatch = Partial<Omit<TrayIconSpec, "id">>;

/** Whose icon it is, and how long it stays. */
export interface TrayOptions {
  /** The calling program: its icons' ids are its own (supplied for a script). */
  readonly program?: Program;
  /** The icon, or the handler, goes when this is aborted (supplied for a script). */
  readonly signal?: AbortSignal;
}

/** The tray's id for a program's icon: an app's program names its icons
 *  under its app id, so they are owned by it and never collide with another
 *  program's. */
function trayId(id: string, options: TrayOptions): string {
  const app = options.program ? programSpec(options.program).app : "";
  return app && id !== app ? `${app}:${id}` : id;
}

/**
 * Puts an icon in the tray, or changes the one with this id (its handlers stay).
 *
 * @example
 * ```wren
 * import "system/tray" for Tray
 * Tray.add({"id": "clock", "icon": "px-clock", "label": "Clock"})
 * Tray.add({"id": "clock", "icon": "px-clock", "label": "12:00"})
 * Tray.remove("clock")
 * ```
 */
export function add(spec: TrayIconSpec | null | undefined, options: TrayOptions = {}): void {
  if (!spec || !spec.id) throw new Error("tray.add: id required");
  const id = trayId(spec.id, options);
  const remote = trayWorkerTransport();
  if (remote) {
    remote.add(id, { ...spec, id });
    options.signal?.addEventListener(
      "abort",
      () => {
        remote.remove(id);
      },
      { once: true },
    );
    return;
  }
  const icon = putIcon({ ...spec, id });
  const program = options.program;
  if (program) noteProgramIcon(program, id, icon);
  options.signal?.addEventListener(
    "abort",
    () => {
      if (iconById(id) === icon) removeIcon(id);
      if (program) dropProgramIcon(program, id);
    },
    { once: true },
  );
}

/** Whether an icon with this id is in the tray. */
export function has(id: string, options: TrayOptions = {}): boolean {
  const remote = trayWorkerTransport();
  if (remote) return remote.has(trayId(id, options));
  return iconById(trayId(id, options)) !== null;
}

/**
 * How many icons the program has in the tray now.
 *
 * A program that closes its windows to the tray while it has an icon there
 * asks this when a close box is pressed.
 *
 * @example
 * ```wren
 * import "system/tray" for Tray
 * Tray.add({"id": "main", "icon": "px-heart"})
 * System.print(Tray.count()) //> 1
 * Tray.remove("main")
 * System.print(Tray.count()) //> 0
 * ```
 *
 * @wren-int
 */
export function count(options: TrayOptions = {}): number {
  const remote = trayWorkerTransport();
  if (remote) return remote.count();
  // A Wren caller always supplies its program; the desktop's own TypeScript,
  // which has none, gets how many icons the whole tray has.
  return options.program ? programTrayIconCount(options.program) : trayIcons.get().length;
}

/**
 * Changes some of the icon's fields, if it is in the tray.
 *
 * @example
 * ```wren
 * import "system/tray" for Tray
 * Tray.add({"id": "mail", "icon": "px-mail"})
 * Tray.update("mail", {"attention": true, "label": "3 new"})
 * Tray.remove("mail")
 * ```
 */
export function update(id: string, patch: TrayIconPatch, options: TrayOptions = {}): void {
  const remote = trayWorkerTransport();
  if (remote) {
    remote.update(trayId(id, options), patch);
    return;
  }
  patchIcon(trayId(id, options), patch);
}

/** Pulses the icon once (network traffic, a sync). */
export function flashActivity(id: string, options: TrayOptions = {}): void {
  const remote = trayWorkerTransport();
  if (remote) {
    remote.flashActivity(trayId(id, options));
    return;
  }
  pulseIcon(trayId(id, options));
}

/** Takes the icon out of the tray. */
export function remove(id: string, options: TrayOptions = {}): void {
  const key = trayId(id, options);
  const remote = trayWorkerTransport();
  if (remote) {
    remote.remove(key);
    return;
  }
  removeIcon(key);
  if (options.program) dropProgramIcon(options.program, key);
}

/**
 * Draws the icon from pixels instead of its glyph: `rgba` is width × height × 4 bytes; empty goes back to the glyph.
 *
 * In Wren the bytes are a String (one byte per character).
 *
 * @example
 * ```wren
 * import "system/tray" for Tray
 * Tray.add({"id": "dot"})
 * var red = [255, 0, 0, 255].map {|b| String.fromByte(b) }.join()
 * Tray.setPixels("dot", 1, 1, red)
 * Tray.remove("dot")
 * ```
 */
export function setPixels(
  id: string,
  width: number,
  height: number,
  rgba: Uint8Array,
  options: TrayOptions = {},
): void {
  const remote = trayWorkerTransport();
  if (remote) {
    remote.setPixels(trayId(id, options), width, height, rgba);
    return;
  }
  const pixels =
    rgba.length && width > 0 && height > 0
      ? { width, height, data: new Uint8ClampedArray(rgba) }
      : null;
  patchIcon(trayId(id, options), { pixels });
}

/**
 * Calls handler when the icon is clicked (replacing its click handler).
 *
 * `e.clickCount` is 2 for a double-click; `e.x` and `e.y` say where.
 *
 * @example
 * ```wren
 * import "system/tray" for Tray
 * Tray.add({"id": "main", "icon": "px-heart"})
 * Tray.onClick("main") {|e| System.print("clicked %(e.clickCount)") }
 * Tray.remove("main")
 * ```
 *
 * @wren-callback handler held
 */
export function onClick(
  id: string,
  handler: (e: TrayClickSample) => void,
  options: TrayOptions = {},
): void {
  const key = trayId(id, options);
  const remote = trayWorkerTransport();
  if (remote) {
    remote.onClick(key, handler);
    options.signal?.addEventListener(
      "abort",
      () => {
        remote.onClick(key, null);
      },
      { once: true },
    );
    return;
  }
  setHandler(key, "click", handler);
  options.signal?.addEventListener(
    "abort",
    () => {
      if (iconById(key)?.handlers.get().click === handler) setHandler(key, "click", null);
    },
    { once: true },
  );
}

/**
 * Calls handler when the icon is right-clicked (replacing its menu, if it has one).
 *
 * @example
 * ```wren
 * import "system/tray" for Tray
 * Tray.add({"id": "main", "icon": "px-heart"})
 * Tray.onContextMenu("main") {|e| System.print("at %(e.x), %(e.y)") }
 * Tray.remove("main")
 * ```
 *
 * @wren-callback handler held
 */
export function onContextMenu(
  id: string,
  handler: (e: TrayContextSample) => void,
  options: TrayOptions = {},
): void {
  const key = trayId(id, options);
  const remote = trayWorkerTransport();
  if (remote) {
    remote.onContextMenu(key, handler);
    options.signal?.addEventListener(
      "abort",
      () => {
        remote.onContextMenu(key, null);
      },
      { once: true },
    );
    return;
  }
  setHandler(key, "contextMenu", handler);
  options.signal?.addEventListener(
    "abort",
    () => {
      if (iconById(key)?.handlers.get().contextMenu === handler)
        setHandler(key, "contextMenu", null);
    },
    { once: true },
  );
}
