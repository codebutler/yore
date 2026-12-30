// What a UI environment's host supplies beyond drawing and input: the window
// system, floating dock panels, files, engine and PDF sessions, and a place
// widgets keep their state. `sdk/gui` cannot reach any of them (they are
// sdk/system's and the shell's), so a host attaches its implementations to the
// environment it builds, once, and a widget reads them from the environment it
// is mounted in — never from a page-global. The desktop attaches the real
// ones; a sandbox (a test run, a design preview) attaches its own, so a widget
// there cannot touch the desktop.
//
// Every service is optional. An absent one is explicit: a widget that needs it
// reports it unavailable (or does without — widget state is simply not kept);
// it never falls back to another environment's.

import type { UiEnvironment } from "../../platform/ui-environment.ts";
import { flagLog } from "../../platform/perf-debug.ts";
import type { PdfEngine } from "../../platform/pdf.ts";
import type { ExternalDropFile } from "../../platform/renderer/file-transfer-contract.ts";
import type { WidgetNode } from "../widget-kernel.ts";
import type { Box } from "./widgets/box.ts";
import type { Window } from "./widgets/window.ts";
import type { WindowShowRequest } from "./window-presenter.ts";
import type { DockFloatHost } from "./dock-float-host.ts";
import type { FileEntry } from "./file-rows.ts";
import type { EngineSessionFactory, WebContentSessionFactory } from "./engine-sessions.ts";

export type { DockFloatHost, DockFloatRequest } from "./dock-float-host.ts";
export type { WindowShowRequest } from "./window-presenter.ts";

/** A single-line text prompt opened as a sheet on a window (`WindowHost.prompt`). */
export interface WindowPromptRequest {
  readonly message: string;
  readonly title?: string;
  readonly defaultValue?: string;
  readonly okLabel?: string;
}

/** Puts windows built in code on the host's desktop (`Window.show()`). */
export interface WindowHost {
  /** Put `win` on the desktop and show it. A host that mounts it later
   *  answers with a promise that settles once it has, or has failed to: the
   *  window is "opening" (window-presenter.ts) until then. */
  present:
    | ((win: Window, request: WindowShowRequest) => void)
    | ((win: Window, request: WindowShowRequest) => Promise<unknown>);
  /** Take a shown window off the desktop the way a close looks there — a
   *  sheet or modal leaves through its presentation — and dispose it once
   *  it has gone. Absent: closing a window disposes it at once. */
  close?(win: Window): void | Promise<void>;
  /** A shown window closes itself, until `over` settles: its Unload handlers
   *  run first, which may take their time, and `close` comes after them. */
  leaving?(win: Window, over: Promise<unknown>): void;
  /** Bring a window it already shows back (un-hidden, restored, in front),
   *  the way the desktop shows one. Absent: the window is made visible. */
  show?(win: Window): void;
  /** Put a window it shows away, kept (its group's hide, with the desktop's
   *  effect). Absent: the window is made invisible. */
  hide?(win: Window): void;
  /** Open the Customize Toolbar sheet on a shown window (its
   *  `toolbar.customize` command); settles when the sheet closes. Absent: the
   *  host has no such sheet, and the command says so. */
  customizeToolbar?(win: Window): Promise<void>;
  /** Open the About dialog for `win`'s app (its `app.about` command); settles
   *  when the dialog closes. Absent: the host has no About dialog. */
  showAbout?(win: Window): Promise<void>;
  /** Ask the user for a line of text in a sheet on `win` (e.g. Save Layout…);
   *  resolves to the entered string, or null when cancelled. */
  prompt?(win: Window, request: WindowPromptRequest): Promise<string | null>;
  /** Tell the user that the text widget `at` did not take an edit: it would
   *  have left lines too long to show. */
  linesTooLong?(at: WidgetNode): void;
}

/** The files a FileList, FolderList or `Image.file` reads. Either call may
 *  reject; a reader treats a rejection as nothing (no URL, an empty folder). */
export interface FileHost {
  /** A URL a picture can load a file from, or null when there is none. */
  fileUrl(path: string): Promise<string | null>;
  /** The entries in a folder; a folder that is gone lists nothing. */
  listFolder(path: string): Promise<readonly FileEntry[]>;
  /** The path of a named folder ("documents", "home": files.ts's
   *  `FolderName`) on the host's filesystem. Throws when it has none. */
  folder(name: string): string;
}

/** What the host does with files dropped from outside it (the host OS's
 *  drag, a Finder drop on the native desktop) on a widget that takes file
 *  drops: `sdk/gui` cannot write files, so the desktop brings them into the
 *  VFS and the widget hears their paths, as for Filer's. Absent (a test
 *  run, a preview): such files are refused. */
export interface ExternalFileHost {
  /** Bring the files into the VFS and return their paths (empty when the
   *  import failed, which the host has already reported). */
  import(files: readonly ExternalDropFile[]): Promise<readonly string[]>;
  /** The host could not read the dropped files at all. */
  reportError(error: unknown): void;
}

/** The engines that run inside widgets. Null: this host has none of that kind. */
export interface SessionHost {
  /** The session factory for an EngineSurface of identity `kind`. */
  engine(kind: string): EngineSessionFactory | null;
  /** The web engine a WebView uses where its renderer shows no pages itself. */
  webContent(): WebContentSessionFactory | null;
  /** The PDF engine PdfPages opens documents with. */
  pdf(): PdfEngine | null;
}

/** The cards other programs draw for letters of a kind they own (a Calendar
 *  invite): what a `Preview` shows. */
export interface PreviewHost {
  /** Read the letter with mailbox id `letter` from the mailbox itself, and
   *  put the card the program owning its kind draws for it into `slot` (its
   *  only child), loading that program first if it must. Resolves to what
   *  takes the card down again; null when the letter is not in the mailbox,
   *  its signed proof does not verify, or no program draws its kind. */
  mount(slot: Box, letter: string): Promise<(() => void) | null>;
}

/** Where widgets keep state across sessions (a split's width, a dock's
 *  arrangement), as strings under keys the widgets choose. */
export interface WidgetStateStore {
  /** The value under `key`, or null when there is none. */
  read(key: string): string | null;
  /** Keep `value` under `key`; null removes it. */
  write(key: string, value: string | null): void;
}

/** A host's services, attached to its UI environment. */
export interface UiHostServices {
  readonly windows?: WindowHost;
  readonly dockFloat?: DockFloatHost;
  readonly files?: FileHost;
  readonly externalFiles?: ExternalFileHost;
  readonly sessions?: SessionHost;
  readonly widgetState?: WidgetStateStore;
  readonly previews?: PreviewHost;
}

/** The services attached to `environment`; none (an empty set) before they are. */
export function hostServicesOf(environment: UiEnvironment): UiHostServices {
  return environment.hostServices;
}

/** Attach a host's services to the environment it built. Once: a second
 *  attach throws, so nothing can swap a sandbox's services for the desktop's. */
export function attachHostServices(environment: UiEnvironment, services: UiHostServices): void {
  environment.attachHostServices(services);
}

/** The widget-state store among `services` (a widget's `hostServices`, or
 *  what its `whenHostServices` hook was given), or null: no root, or a host
 *  that keeps no widget state. `who` names the reader for the
 *  `[gui-host]` trace (`localStorage["yore.gui.hostDebug"]="1"`). */
export function widgetStateIn(
  services: UiHostServices | null | undefined,
  who: string,
): WidgetStateStore | null {
  const store = services?.widgetState ?? null;
  flagLog("yore.gui.hostDebug", "gui-host", who, "widgetState", store ? "present" : "absent");
  return store;
}

/** Widget state kept in memory, for one environment's lifetime (a sandbox).
 *  Pass `values` to share one map between environments (or read it). */
export function memoryWidgetState(values = new Map<string, string>()): WidgetStateStore {
  return {
    read: (key) => values.get(key) ?? null,
    write: (key, value) => {
      if (value === null) values.delete(key);
      else values.set(key, value);
    },
  };
}
