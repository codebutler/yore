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
  answerAsks,
  launchUrlOf,
  listenForIntents,
  offerIntent,
  programSpec,
  type Program,
  type ProgramAsk,
  type ProgramIntent,
} from "./program/internal/program.ts";
import type { JsonValue } from "../std/json-value.ts";

import { YoreError } from "../std/errors.ts";
import { CancelError } from "./packages/cancel.ts";
import { ensureProgramDisc } from "./program/internal/disc-installer.ts";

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
 * handler returns. Only programs with a started document kind for the
 * file's type (`Documents.kind`, a Wrench app's document form) support this.
 */
export function openFile(program: Program, path: string): void {
  if (!path.startsWith("/")) throw new YoreError("A file path must be absolute.", "INVALID_PATH");
  if (!offerIntent(program, { kind: "open", paths: [path] }))
    throw new YoreError(
      "This program has no started document kind that opens this file (Documents.kind).",
      "NOT_SUPPORTED",
    );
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
  const parts = name.split("/");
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

/** A file action the user chose on a file (its row in the file's right-click menu). */
export interface FileActionEvent {
  /** The action's id, as the app's `fileActions` names it. */
  readonly action: string;
  /** The file's path. */
  readonly path: string;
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
    (intent) => {
      handler(intent as Extract<ProgramIntent, { kind: K }>);
    },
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
  listen(
    program,
    "open",
    (i) => {
      handler({ paths: [...i.paths] });
    },
    options,
  );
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
  listen(
    program,
    "url",
    (i) => {
      handler({ url: i.url, scheme: i.scheme, rest: i.rest });
    },
    options,
  );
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
  listen(
    program,
    "launch",
    () => {
      handler();
    },
    options,
  );
}

/**
 * Calls handler with each file action the user chooses on a file.
 *
 * A made app offers rows in a file's right-click menu with its
 * `fileActions` (Project Properties ▸ App): each an id, a label, an icon
 * and the files it matches (by type, extension or folder). Choosing one
 * starts the app if needed, and the action arrives here. An action chosen
 * before the program listened arrives as soon as it does.
 *
 * An action marked to run in the background starts the app with no window:
 * its startup form is not shown and a document app opens nothing. Subscribe
 * from a module's own code, outside any class, which runs as the program
 * loads; the program ends when the handler is done, or once the last window
 * the handler opened has closed.
 *
 * @example
 * ```wren
 * import "system/program" for Program
 * Program.onFileAction {|e|
 *   if (e.action == "subscribe") System.print("subscribe to " + e.path)
 * }
 * ```
 *
 * @wren-callback handler held
 */
export function onFileAction(
  program: Program,
  handler: (e: FileActionEvent) => void,
  options: ListenOptions = {},
): void {
  listen(
    program,
    "action",
    (i) => {
      handler({ action: i.action, path: i.path });
    },
    options,
  );
}

let verbRequest: (ask: ProgramAsk) => VerbRequest;
let exportRequest: (ask: ProgramAsk) => ExportRequest;

/** Another program's request for one of this program's verbs (`Apps.tell`). */
export class VerbRequest {
  static {
    verbRequest = (ask) => new VerbRequest(ask);
  }
  readonly #ask: ProgramAsk;
  private constructor(ask: ProgramAsk) {
    this.#ask = ask;
  }
  /** The verb asked for. */
  get name(): string {
    return this.#ask.name;
  }
  /** What the caller passed (`Apps.tell(app, verb, args)`'s args). */
  get args(): JsonValue {
    return this.#ask.value;
  }
  /** Answers the request: what `Apps.tell` returns. Only the first answer (or failure) counts. */
  answer(value: JsonValue): void {
    this.#ask.answer(value);
  }
  /** Fails the request: the caller's `Apps.tell` fails with `message`. */
  fail(message: string): void {
    this.#ask.fail(message);
  }
}

/** The desktop's request for the program's document in one export format. */
export class ExportRequest {
  static {
    exportRequest = (ask) => new ExportRequest(ask);
  }
  readonly #ask: ProgramAsk;
  private constructor(ask: ProgramAsk) {
    this.#ask = ask;
  }
  /** The format asked for ("csv", "html"). */
  get format(): string {
    return this.#ask.name;
  }
  /** The document's value, to export. */
  get value(): JsonValue {
    return this.#ask.value;
  }
  /** Answers with the exported text. Only the first answer (or failure) counts. */
  answer(text: JsonValue): void {
    this.#ask.answer(text);
  }
  /** Fails the request: the export fails with `message`. */
  fail(message: string): void {
    this.#ask.fail(message);
  }
}

/**
 * Answers another program's requests for the verb `name` (`Apps.tell(app, name, args)`) with handler.
 *
 * Call `req.answer(value)` once — that is what `Apps.tell` returns — or
 * `req.fail(message)`. A request the handler finishes without answering
 * fails the caller's `Apps.tell`. The latest handler for a name wins, and
 * the verbs a program answers are exactly the ones it registered.
 *
 * `Apps.tell` reaches a program running as an app (a made Wrench app; in
 * the IDE, the run of the project whose app is told). A script run from
 * Scribe or a droplet has no app to be told, so its handlers hear nothing.
 *
 * @example
 * ```wren
 * import "system/program" for Program
 * Program.onVerb("greet") {|req| req.answer("Hello, %(req.args["name"])") }
 * ```
 *
 * @wren-callback handler held
 */
export function onVerb(
  program: Program,
  name: string,
  handler: (req: VerbRequest) => void,
  options: ListenOptions = {},
): void {
  answerAsks(
    program,
    "verb",
    name,
    (ask) => {
      handler(verbRequest(ask));
    },
    options.signal,
  );
}

/**
 * Answers the desktop's requests to export the program's document as `format` with handler.
 *
 * A made document app's Export ▸ rows ask it (a program that is no
 * document app is never asked): `req.value` is the document's value, and
 * `req.answer(text)` gives the exported text, or `req.fail(message)` says
 * why there is none. A format the program answers this way replaces the
 * desktop's own export of it.
 *
 * @example
 * ```wren
 * import "system/program" for Program
 * Program.onExport("txt") {|req| req.answer(req.value.toString) }
 * ```
 *
 * @wren-callback handler held
 */
export function onExport(
  program: Program,
  format: string,
  handler: (req: ExportRequest) => void,
  options: ListenOptions = {},
): void {
  answerAsks(
    program,
    "export",
    format,
    (ask) => {
      handler(exportRequest(ask));
    },
    options.signal,
  );
}

/**
 * The URL the desktop launched the program with (a made app opened by an invite or a link), or null.
 *
 * It is the launch's, of any kind, and stays the same while the program
 * runs: a URL that arrives later is only `Program.onUrl`'s. The launch URL
 * reaches `Program.onUrl` too. A Wrench form's tray Share with an empty
 * Invite row joins a launch URL that is an invite, so a program with such
 * a Share must not join that URL again in its `onUrl` handler.
 *
 * @example
 * ```wren
 * import "system/program" for Program
 * System.print(Program.launchUrl() == null || Program.launchUrl() is String) //> true
 * ```
 */
export function launchUrl(program: Program): string | null {
  return launchUrlOf(program);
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
  try {
    return await ensureProgramDisc(id);
  } catch (error) {
    if (error instanceof CancelError) throw new YoreError("Setup was cancelled.", "CANCELLED");
    throw error;
  }
}
