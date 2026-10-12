import type { Window } from "../../../gui/toolkit.ts";
import type { Dispose } from "../../../gui/widget-kernel.ts";
import type { FileActionSpec } from "../../files/internal/file-handlers.ts";
import type { ProxyManifest } from "../../vnet/internal/proxy/types.ts";
import type { WindowManifest } from "../../windows/internal/window-mount-contract.ts";
import type { AppVfs } from "../../files/internal/vfs-instance.ts";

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
  readonly verbs?: Readonly<Record<string, AppCatalogVerbMetadata>>;
}

export interface AppCatalogContext {
  list(): readonly AppCatalogMetadata[];
}

export interface AppContentContext {
  readText(path: string, signal?: AbortSignal): Promise<string>;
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
export interface AppFactoryContext {
  readonly appId: string;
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
  stop?(): void;
  isActive?(): boolean;
  openFile?(entry: unknown): unknown;
  openUrl?(url: string | URL, params?: unknown): unknown;
  onQuit?(): void | Promise<void>;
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
  /** Omit this app from the Start menu while keeping its VFS entry and launch routes. */
  startMenu?: boolean;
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
  contextItems?: () => readonly AppContextItem[];
  scriptClass?: string;
  /** The app's own Wren module, named after its id (`import "buzz" for
   *  Chat`): the source of what the app's script VMs import. Editors read
   *  it for completion and types; only the app's own VMs can run it. */
  wrenModule?: () => Promise<string>;
  proxy?: ProxyManifest;
  /** The Wrench project a built-in made app runs (its URL, beside its
   *  manifest): see BuiltInAppManifest. */
  wrench?: string;
  _dynamic?: boolean;
}

/** An app that ships as a committed Wrench project (a built-in
 *  made app). Its manifest is the usual data — label, kind, category,
 *  icon, scheme, optional external help, keywords — plus `wrench`, the project's URL
 *  (`new URL("../wrench/samples/serpent.wrench", import.meta.url).href`); the shell gives it
 *  the made-app runtime as its module, so the app has no code of its own.
 *  The registration claims must agree with the project's app block
 *  (shell/built-in-apps.ts checks it). */
export interface BuiltInAppManifest extends Omit<
  AppManifest,
  "module" | "scripting" | "contextItems" | "wrench"
> {
  readonly wrench: string;
  /** Bundled Wrench libraries, by the absolute import path used by the project. */
  readonly libraries?: Readonly<Record<string, string>>;
}

export interface AppContextItem {
  readonly label: string;
  readonly icon?: string;
  readonly action: () => void | Promise<void>;
}
