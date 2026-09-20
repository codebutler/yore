import type { Window } from "../sdk/gui/toolkit.ts";
import type { FileActionSpec } from "./file-handlers.ts";
import type { ProxyManifest } from "./vnet/proxy/types.ts";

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
  create?(): AppInstance;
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
