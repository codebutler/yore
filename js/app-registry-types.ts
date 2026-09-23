import type { Window } from "../sdk/gui/toolkit.ts";
import type { Dispose } from "../sdk/gui/widget-kernel.ts";
import type { FileActionSpec } from "./file-handlers.ts";
import type { ProxyManifest } from "./vnet/proxy/types.ts";
import type { WindowManifest } from "./window-mount-contract.ts";

/** Finite window lifecycle bound to one exact process record. */
export interface AppWindowContext {
  mount(manifest: WindowManifest): Promise<Window>;
  windows(): readonly Window[];
  frontmost(): Window | null;
  show(appWindow: Window): void;
  hide(appWindow: Window): void;
  close(appWindow: Window): Promise<boolean>;
  onBeforeClose(appWindow: Window, callback: () => void): Dispose;
}

/** Public identity shared by every factory instance in one exact process record.
 * Concrete window and persistence services join this finite contract when the
 * browser composition owns their real implementations; no ambient fallback is
 * installed here. */
export interface AppFactoryContext {
  readonly appId: string;
  readonly windows: AppWindowContext;
}

/** Composition-only ownership for one exact process-record generation. App
 * instances receive AppFactoryContext, never this mutation authority. */
export interface AppProcessScope {
  readonly appId: string;
  current(): boolean;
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
  stop?(): void;
  isActive?(): boolean;
  openFile?(entry: unknown): unknown;
  openUrl?(url: string | URL, params?: unknown): unknown;
  onQuit?(): void;
  development?: {
    readonly instance: object;
    owns(win: Window): boolean;
    release(win: Window): void;
    adopt(win: Window): Promise<void>;
  };
  openIm?(...args: unknown[]): unknown;
  openCompose?(...args: unknown[]): unknown;
  openConsole?(...args: unknown[]): unknown;
  openWith?(...args: unknown[]): unknown;
  runFileAction?(id: string, ctx: { entry: unknown }): unknown;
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

export interface AppManifest {
  label: string;
  /** Previous labels after a rename; old `.app` paths still stat. */
  formerLabels?: string[];
  kind: string;
  category?: string;
  icon?: string;
  fileIcon?: string;
  description?: string;
  keywords?: string[];
  module: () => Promise<AppModule>;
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
  packages?: (string | { id: string; optional?: boolean })[];
  verbs?: Record<string, unknown>;
  events?: Record<string, unknown>;
  scripting?: () => Promise<unknown>;
  scriptClass?: string;
  proxy?: ProxyManifest;
  _dynamic?: boolean;
}
