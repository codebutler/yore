import type { Window } from "../../../gui/window.ts";
import type { Dispose } from "../../../gui/widget-kernel.ts";
import type { FileActionSpec } from "../../files/internal/file-handlers.ts";
import type { ProxyManifest } from "../../vnet/internal/proxy/types.ts";
import type { WindowManifest } from "../../windows/internal/window-mount-contract.ts";
import type { AppVfs } from "../../files/internal/vfs-instance.ts";
import type { ToolkitAppContext, ToolkitAppWindowContext } from "../../windows/toolkit-context.ts";
import type { Program } from "../../program/internal/program.ts";

/** Finite window lifecycle bound to one exact process record. */
export interface AppWindowContext extends ToolkitAppWindowContext {
  mount(manifest: WindowManifest): Promise<Window>;
}

export interface AppCatalogVerbArgumentMetadata {
  readonly type?: string;
}

export interface AppCatalogVerbMetadata {
  readonly description?: string;
  readonly args?: Readonly<Record<string, AppCatalogVerbArgumentMetadata>>;
  readonly returns?: AppCatalogVerbArgumentMetadata;
}

/** Safe metadata projected from the runtime-local catalog. Module loaders,
 * scripting hooks, and mutable manifest objects are intentionally absent. */
export interface AppCatalogMetadata {
  readonly id: string;
  readonly label: string;
  readonly kind: string;
  readonly category?: string;
  readonly description?: string;
  readonly help?: string;
  readonly dynamic: boolean;
  /** Mail envelope kinds whose previews this app can register on demand. */
  readonly mailKinds?: readonly string[];
  readonly verbs?: Readonly<Record<string, AppCatalogVerbMetadata>>;
}

export interface AppCatalogContext {
  list(): readonly AppCatalogMetadata[];
}

export interface AppContentContext {
  readText(this: void, path: string, signal?: AbortSignal): Promise<string>;
}

export type AppUrlIntentResult =
  | Readonly<{ disposition: "opened"; target: "in-process-content" }>
  | Readonly<{ disposition: "delegated"; target: "external-os" }>
  | Readonly<{
      disposition: "unavailable";
      reason: "web-content-unavailable" | "policy-denied";
    }>;

export interface AppUrlIntentContext {
  openHttp(url: string): Promise<AppUrlIntentResult>;
}

export interface AppLifecycleContext {
  /** Composition-owned suspend/page-hide notification. Native desktop
   * shutdown durability is additionally owned by awaited `onQuit`. */
  onSuspend(callback: () => void): Dispose;
}

/** Public identity shared by every factory instance in one exact process record.
 * Concrete window, catalog, content, and URL services join this finite contract
 * when the desktop composition owns their real implementations; no ambient
 * fallback is installed here. */
export interface AppFactoryContext extends ToolkitAppContext {
  readonly appId: string;
  /** The running app as a program (`sdk/system/program.ts`): its title is the
   * manifest's label, `app(program)` is its id and `end(program)` quits it.
   * One per process record — every `create` of the record gets this object. */
  readonly program: Program;
  readonly windows: AppWindowContext;
  /** Existing VFS operations scoped to this exact process record. Runtime
   * initialization and desktop-owned disposal are physically absent. */
  readonly vfs: AppVfs;
  readonly catalog: AppCatalogContext;
  readonly content: AppContentContext;
  readonly urls: AppUrlIntentContext;
  readonly lifecycle: AppLifecycleContext;
}

/** Composition-only ownership for one exact process-record generation. App
 * instances receive AppFactoryContext, never this mutation authority. */
export interface AppProcessScope {
  readonly appId: string;
  current(): boolean;
  /** True only while this exact process-record generation owns the exact
   * mounted Window acquisition. Retained hidden state does not end ownership. */
  ownsWindow(semanticWindow: Window): boolean;
  windows(): readonly Window[];
  /** Acquire one mounted Window for this exact record. A duplicate live
   * acquisition is rejected; after releasing its receipt, it may be acquired
   * again without an older receipt affecting the new acquisition. */
  ownWindow(semanticWindow: Window): Dispose;
  /** Acquire one teardown callback by identity. Duplicate live acquisition is
   * rejected with the same release/reacquire semantics as ownWindow. */
  own(dispose: Dispose): Dispose;
}

// The standardized app-instance surface. Every member is optional because
// windowed apps carry show/hide/isVisible while visuals carry
// start/stop/isActive; method syntax keeps concrete app signatures assignable.
export interface AppInstance {
  show?(...args: unknown[]): unknown;
  hide?(): void;
  isVisible?(): boolean;
  start?(...args: unknown[]): unknown;
  stop?(): void | Promise<void>;
  isActive?(): boolean;
  openFile?(entry: unknown): unknown;
  openUrl?(url: string | URL, params?: unknown): unknown;
  /** Runs a command line of this computer's in the app (Terminal's `-e`). */
  openCommand?(command: readonly string[], cwd?: string): unknown;
  onQuit?(): void | Promise<void>;
  /** Register renderers for the envelope kinds declared by this app's manifest. */
  registerMailPreviews?(): void | Promise<void>;
  development?: {
    readonly instance: object;
    owns(win: Window): boolean;
    /** The runtime awaits any returned completion before adopting the window. */
    release(win: Window): unknown;
    adopt(win: Window): Promise<void>;
  };
  openIm?(...args: unknown[]): unknown;
  openCompose?(...args: unknown[]): unknown;
  addEvent?(...args: unknown[]): unknown;
  openConsole?(...args: unknown[]): unknown;
  openWith?(...args: unknown[]): unknown;
  runFileAction?(id: string, ctx: { entry: unknown }): unknown;
  /** The app's Wren service (`apps/<id>/wren.ts`, `import "<id>" for …`):
   *  the members that file exports. The generator checks them; the generated
   *  bindings call them on a program's behalf, after its permission. */
  wrenService?: object;
}

// A manifest thunk resolves to either a modern create() factory module or a
// legacy module exporting the instance surface directly.
export interface AppModule extends AppInstance {
  create?(context: AppFactoryContext): AppInstance;
}

export interface AppCreateSpec {
  label: string;
  type?: string;
  defaultName?: string;
  defaultRecord?: Record<string, unknown>;
  create?(parentPath: string, extras: Record<string, unknown>): Promise<string>;
  icon?: string | null;
}

export interface CreatableFile extends AppCreateSpec {
  readonly appId: string;
  readonly icon: string | null;
}

export interface AppCredit {
  /** Project or library name (e.g. "Chocolate Doom", "PDFium", "Ruffle"). */
  readonly name: string;
  /** Optional version or release string (e.g. "2.9.1", "5.7.284"). */
  readonly version?: string;
  /** Short role or description of how this app uses the component. */
  readonly description?: string;
  /** SPDX or human-readable license identifier (e.g. "MIT", "GPL-2.0-or-later"). */
  readonly license: string;
  /** Copyright notice line(s) required by the license. */
  readonly copyright?: string;
  /** Upstream homepage or source repository URL. */
  readonly url?: string;
  /** Corresponding source URL when a modified fork or patched build is shipped. */
  readonly sourceUrl?: string;
  /** Brief compliance or modification note (e.g. GPL source offer / no-warranty notice). */
  readonly note?: string;
  /**
   * Relative repository asset path(s) to verbatim license / NOTICE files
   * (e.g. "vendor/ruffle/LICENSE_MIT", "vendor/pico/NOTICE").
   * Loaded on demand when the user opens the full license text.
   */
  readonly licenseFiles?: readonly string[];
  /** Inline verbatim license text when no standalone license file is vendored. */
  readonly licenseText?: string;
}

export interface AppManifest {
  label: string;
  /** Previous labels after a rename; old `.app` paths still stat. */
  formerLabels?: string[];
  /** What it is called, and says of itself, as a program of the Linux desktop,
   *  where it does something else there. */
  linux?: Partial<Pick<AppManifest, "label" | "description" | "keywords">> & {
    /** Programs it uses that offer to open the same files by themselves, by
     *  their `.desktop` file's name, and the MIME types they are no longer
     *  offered for: what this app asks or shuts off would be passed by. */
    insteadOf?: Readonly<Record<string, readonly string[]>>;
  };
  kind: string;
  category?: string;
  /** Omit this app from the Start menu while keeping its VFS entry and launch routes. */
  startMenu?: boolean;
  icon?: string;
  fileIcon?: string;
  description?: string;
  /** Open-source components directly used by this app, shown in its About dialog. */
  credits?: readonly AppCredit[];
  /** Repository files, and folders ending in `/`, that the app reads by
   *  root-relative path at run time (`content.readText`, the asset
   *  service). A packaged app (build-app.ts) carries them; nothing else can
   *  find a path the code computes. A file the app's code names with
   *  `new URL("…", import.meta.url)` needs no entry here. */
  content?: readonly string[];
  keywords?: string[];
  module: () => Promise<AppModule>;
  /** Custom Mail envelope kinds this app can preview. */
  mailKinds?: readonly string[];
  /** The entry module's URL when the app's program runs in its own worker
   *  (#1973): `create()`, its views and handlers run there, main keeps the
   *  window, layout, paint and input. The module is imported by URL, so
   *  `module` stays the main-thread (and dev-loop) entry. */
  worker?: string;
  /** Keep this migration on main unless the developer explicitly enables
   * `yore.apps.workerOptIn.<app-id>`; the global workerApps=0 still wins. */
  workerOptIn?: boolean;
  /** Opt into same-frame Skia patch publication for a worker app whose
   *  presented update benefits enough to pay the extra worker encoding. */
  workerFrameMailbox?: boolean;
  /** Bind the desktop's generated Wren bindings source inside this app's worker
   *  before importing its entry module (Wren IDEs and script editors). */
  workerWren?: boolean;
  opens?: string[];
  openMimes?: string[];
  openExts?: string[];
  secondaryOpens?: (string | { type?: string; ext?: string[] })[];
  fileActions?: FileActionSpec[];
  creates?: AppCreateSpec[];
  scheme?: string;
  schemes?: string[];
  trayIds?: string[];
  help?: string;
  packages?: (string | AppPackageSpec)[];
  /** What differs where the app is a Linux program of its own: there it can
   *  use other components, and need no disc for them. */
  onLinux?: Pick<AppManifest, "credits" | "packages">;
  verbs?: Record<string, unknown>;
  events?: Record<string, unknown>;
  scripting?: () => Promise<unknown>;
  contextItems?: () => readonly AppContextItem[];
  /** A saver made from a user's file: whether it may start, asking the user
   *  when `ask`. Absent: there is nothing to ask. */
  mayStart?: (ask: boolean) => Promise<boolean>;
  scriptClass?: string;
  /** The app's own Wren module, named after its id (`import "buzz" for
   *  Chat`): the source of what the app's script VMs import. Editors read
   *  it for completion and types; only the app's own VMs can run it. */
  wrenModule?: () => Promise<string>;
  proxy?: ProxyManifest;
  /** Visible path for an installed editable app file. */
  installedPath?: string;
  /** Shipped with the desktop: set from the file the row came from
   *  (`FileEntry.shipped`), never by what a file says of itself. */
  shipped?: boolean;
  _dynamic?: boolean;
}

export interface AppContextItem {
  readonly label: string;
  readonly icon?: string;
  readonly action: () => void | Promise<void>;
}

/**
 * One disc an app declares in its manifest `packages`. A bare string is a
 * required one with nothing more to say.
 */
export interface AppPackageSpec {
  /** The package id (a registry row). */
  id: string;
  /** The user may leave it out of the install. */
  optional?: boolean;
  /** Its row in the Setup wizard's component tree (the registry title by default). */
  label?: string;
  /** The folder it sits in on that tree; packages with no group sit at the top. */
  group?: string;
  /** What the wizard's description box says about it. */
  description?: string;
  /** Deletes derived package data after uninstall, with the app stopped.
   *  May be called again, so missing data is a successful cleanup. */
  onRemove?: (packageId: string) => Promise<void>;
}
