// The running program, for the program itself: its name, its folder, and
// ending it. The Program handle is made by whatever runs the program (see
// program/internal/program.ts) and supplied to each call, never passed.

/**
 * The running program: the one making the call — a Wrench project, a Scribe
 * script, a droplet, a page's server code.
 *
 * @example
 * ```wren
 * import "system/program" for Program
 * System.print(Program.title() is String) //> true
 * ```
 *
 * @wren-service
 */

import {
  listenForIntents,
  programSpec,
  type Program,
  type ProgramIntent,
} from "./program/internal/program.ts";

import { YoreError } from "../std/errors.ts";

export { Program } from "./program/internal/program.ts";

/**
 * The program's name: a project's, a script's, a droplet's.
 *
 * @example
 * ```wren
 * import "system/program" for Program
 * System.print("Running %(Program.title())")
 * ```
 */
export function title(program: Program): string {
  return programSpec(program).title;
}

/**
 * The folder the program lives in ("" when it has none).
 *
 * @example
 * ```wren
 * import "system/program" for Program
 * System.print(Program.path() is String) //> true
 * ```
 */
export function path(program: Program): string {
  return programSpec(program).path;
}

/** The app id when this program is running as an installed app, or null for
 * a project running inside Wrench or a standalone script. */
export function app(program: Program): string | null {
  return programSpec(program).app || null;
}

/**
 * Ends the program at once. A Wrench program's forms close without their
 * Unload handlers (VB's End); a script stops where it is.
 *
 * @example
 * ```wren
 * import "system/program" for Program
 * if (false) Program.end()
 * ```
 */
export function end(program: Program): void {
  programSpec(program).end();
}

/**
 * Opens a file in this program's document window, raising its existing
 * window when it is already open. The request runs after the current
 * handler returns. Only programs with a document form support this.
 */
export function openFile(program: Program, path: string): void {
  const open = programSpec(program).openFile;
  if (!open) throw new YoreError("This program has no document form.", "NOT_SUPPORTED");
  if (!path.startsWith("/")) throw new YoreError("A file path must be absolute.", "INVALID_PATH");
  open(path);
}

/**
 * A resource embedded in the project, or a file beside it, by name: its bytes as a String of bytes.
 *
 * A Wrench project can carry a resource inside its own file; a file beside
 * the project is used when that name is not embedded. An app that ships with
 * the desktop can also read a file in its own folder. `name` is relative (`"music/theme.mid"`);
 * it cannot leave the folder. A file that is not there aborts with
 * `NOT_FOUND`; a program with no project folder (a script, a made app from
 * the Droplets folder) aborts with `NO_RESOURCES`.
 *
 * @example
 * ```wren
 * import "system/program" for Program
 * if (false) {
 *   var song = Program.resource("music/theme.mid")
 *   System.print(song.bytes.count)
 * }
 * ```
 */
export async function resource(program: Program, name: string): Promise<Uint8Array> {
  const checked = checkResourceName(name);
  const read = programSpec(program).resource;
  if (!read)
    throw new YoreError(
      "This program has no project folder to read resources from.",
      "NO_RESOURCES",
    );
  return read(checked);
}

/**
 * A resource name as Program.resource takes it, or an error saying why not: a relative path of plain names that stays inside the project's folder.
 *
 * @example
 * ```wren
 * import "system/program" for Program
 * System.print(Program.checkResourceName("music/theme.mid")) //> music/theme.mid
 * ```
 */
export function checkResourceName(name: string): string {
  const parts = String(name).split("/");
  if (
    !name ||
    name.includes("\\") ||
    parts.some((part) => part === "" || part === "." || part === "..")
  )
    throw new YoreError(
      `"${name}" is not a resource name: give a path inside the project's folder, like "music/theme.mid".`,
      "BAD_NAME",
    );
  return name;
}

/** Which files the desktop asked the program to open. */
export interface OpenEvent {
  /** Their paths, in the order they were given. */
  readonly paths: string[];
}

/** A URL for the program's scheme (`notes:new`, `notes:open?id=7`). */
export interface UrlEvent {
  /** The whole URL, as it was given. */
  readonly url: string;
  /** Its scheme, lowercase, without the colon. */
  readonly scheme: string;
  /** Everything after `scheme:`. */
  readonly rest: string;
}

/** How long a Program listener lasts. */
export interface ListenOptions {
  /** Ends it when aborted (the calling program, or its form, ended). */
  readonly signal?: AbortSignal;
}

function listen<K extends ProgramIntent["kind"]>(
  program: Program,
  kind: K,
  handler: (intent: Extract<ProgramIntent, { kind: K }>) => void,
  options: ListenOptions,
): void {
  listenForIntents(
    program,
    kind,
    (intent) => handler(intent as Extract<ProgramIntent, { kind: K }>),
    options.signal,
  );
}

/**
 * Calls handler with each set of files the desktop asks the program to open.
 *
 * A made app gets them when one of the file types it opens is
 * double-clicked or opened with it (Project Properties ▸ App). Files that
 * came before the program listened — the ones that launched it — arrive as
 * soon as it does.
 *
 * @example
 * ```wren
 * import "system/program" for Program
 * Program.onOpen {|e|
 *   for (path in e.paths) System.print("open " + path)
 * }
 * ```
 *
 * @wren-callback handler held
 */
export function onOpen(
  program: Program,
  handler: (e: OpenEvent) => void,
  options: ListenOptions = {},
): void {
  listen(program, "open", (i) => handler({ paths: [...i.paths] }), options);
}

/**
 * Calls handler with each URL of the program's scheme the desktop opens.
 *
 * A made app's scheme is its id's, plus the one Project Properties ▸ App
 * names: `notes:new` typed in Run, clicked in Mail or opened by
 * `Apps` reaches it here. A URL that launched the program arrives as soon
 * as it listens.
 *
 * @example
 * ```wren
 * import "system/program" for Program
 * Program.onUrl {|e|
 *   if (e.rest == "new") System.print("a new one")
 * }
 * ```
 *
 * @wren-callback handler held
 */
export function onUrl(
  program: Program,
  handler: (e: UrlEvent) => void,
  options: ListenOptions = {},
): void {
  listen(program, "url", (i) => handler({ url: i.url, scheme: i.scheme, rest: i.rest }), options);
}

/**
 * Calls handler each time the program is launched again while it runs.
 *
 * The Start menu, a shortcut or `Apps.launch` on a made app that is
 * already running: its windows come forward (or, with Launch set to "New
 * window", a new copy of its startup form opens), then handler runs.
 *
 * @example
 * ```wren
 * import "system/program" for Program
 * Program.onLaunch { System.print("launched again") }
 * ```
 *
 * @wren-callback handler held
 */
export function onLaunch(program: Program, handler: () => void, options: ListenOptions = {}): void {
  listen(program, "launch", () => handler(), options);
}

/**
 * Installs a disc package if it is not installed yet, mounts it, and returns where.
 *
 * The first time, the user is shown Setup (and may cancel: the call then
 * aborts with `CANCELLED`); after that it is instant and works offline.
 * Declare the packages a made app needs in Project Properties ▸ App so
 * Packages lists them under it.
 *
 * @example
 * ```wren
 * import "system/program" for Program
 * import "system/files" for Files
 * if (false) {
 *   var root = Program.disc("sample")
 *   System.print(Files.list(root).count)
 * }
 * ```
 */
export async function disc(id: string): Promise<string> {
  const { ensureDisc } = await import("./packages.ts");
  const { CancelError } = await import("./packages/cancel.ts");
  try {
    return await ensureDisc(id);
  } catch (error) {
    if (error instanceof CancelError) throw new YoreError("Setup was cancelled.", "CANCELLED");
    throw error;
  }
}
