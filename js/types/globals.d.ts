// Type-only declarations for non-TS-aware bits of the project. Pure
// metadata for `tsc --noEmit`/editor IntelliSense — never loaded at
// runtime. Picked up automatically because js/types/ falls under the
// `include` glob in jsconfig.json.

// Minimal structural view of the vendored Matter.js UMD global (loaded via
// <script> per CLAUDE.md's "third-party JS goes in as a script global"
// convention — see js/apps/snow/). Only the subset Snow actually calls.
interface MatterVector {
  x: number;
  y: number;
}
interface MatterBody {
  position: MatterVector;
  [key: string]: unknown;
}
interface MatterWorld {
  [key: string]: unknown;
}
interface MatterEngine {
  world: MatterWorld;
}
interface MatterGlobal {
  Bodies: {
    rectangle(
      x: number,
      y: number,
      width: number,
      height: number,
      options?: Record<string, unknown>,
    ): MatterBody;
  };
  Engine: {
    create(options?: Record<string, unknown>): MatterEngine;
    update(engine: MatterEngine, delta?: number): void;
  };
  Composite: {
    add(world: MatterWorld, body: MatterBody): void;
    remove(world: MatterWorld, body: MatterBody): void;
  };
  Body: {
    setPosition(body: MatterBody, position: MatterVector): void;
    setVelocity(body: MatterBody, velocity: MatterVector): void;
  };
}
declare const Matter: MatterGlobal;

// The parsed-MIDI shape @tonejs/midi's `Midi` constructor returns — the
// subset js/midi-playback.ts reads (note timing for skip-to-first-note,
// track duration for end-of-playback detection).
interface TonejsMidiNote {
  time: number;
}
interface TonejsMidiTrack {
  notes: TonejsMidiNote[];
}
interface TonejsMidi {
  tracks: TonejsMidiTrack[];
  duration: number;
}

// Legacy/vendor browser quirks + debug hooks we attach to window.
interface Window {
  webkitAudioContext?: typeof AudioContext;

  // Dev-console-only hooks: assigned once at boot for a human to call from
  // DevTools, never read back by typed code — `unknown` (not `any`) since
  // nothing here narrows or calls through the ambient type.
  __bsod?: unknown; // BSOD debug hook (js/bsod.js)
  __buzzDiag?: unknown; // Buzz debug hook (js/buzz/debug.ts)
  cbBus?: unknown; // js/bus.js DevTools surface
  vfs?: unknown; // js/vfs/index.js DevTools surface

  // DOOM multiplayer dev hooks (js/apps/doom/doom-window.ts), called only
  // from DevTools.
  doomHost?: (matchId?: string) => void;
  doomJoin?: (matchId: string, routerPubkey?: string) => void;

  // @tonejs/midi global (Player/Groove), loaded via <script> in index.html.
  Midi?: new (buffer: ArrayBuffer) => TonejsMidi;

  // Cross-module runtime state we hang off window rather than threading
  // through every callsite (resize gate — js/state.js).
  __resizingWindow?: HTMLElement | null;

  // Linux/Wayland gated diagnostic logging — set `window.__linuxWlDebug = true`
  // from DevTools before boot (js/linux/kernel-service.ts, wayland-compositor.ts).
  __linuxWlDebug?: boolean;
}

// yore-window custom methods. yore-window extends HTMLElement and adds
// these — apps grab the element and call them directly. Declared on
// HTMLElement so the JSDoc-typed callsites typecheck cleanly without
// every site needing a cast to a CbWindow shape.
interface HTMLElement {
  setKeyHandler?(fn: (e: KeyboardEvent) => void): void;
  applyHeight?(h: number): void;

  // Isolated-window plumbing. `$root` is where the app's body content lives
  // — the shadow root on yore-body for isolated windows, the window itself
  // otherwise. `setTitle` retitles a live window (label attr + rendered
  // titlebar text). `_appSheets`/`_contentRoot` are internal wiring.
  $root?: DocumentFragment | HTMLElement | ShadowRoot;
  setTitle?(label: string): void;
  // Resize the window so its body's content box is exactly w×h (chrome added on
  // top). Used to frame fixed-size embedded content (e.g. a guest Wayland surface).
  setBodySize?(w: number, h: number): void;
  _appSheets?: CSSStyleSheet[];
  _contentRoot?: ShadowRoot | HTMLElement;

  // Per-window app state apps stash on the yore-window element so it survives
  // window-cache hits (instanceKey caching). _instance is the app's own
  // record — a different concrete shape per app, so it's `unknown` here;
  // consumers cast to their app-local type (e.g. Page's `PageEntry`) at the
  // point of use, exactly like the local `DoomWindowGlobals`/`SelfieWindow`
  // -style casts used elsewhere for other polymorphic globals. `_history` is
  // an undo-history handle — shape matches `createHistory()`'s return
  // (js/undo-history.ts) and `DocWin._history` (js/document-window.ts),
  // which every document-window caller assigns here. The rest are internal
  // timers / override hooks read by app-mount + the document-window helper.
  _instance?: unknown;
  _history?: {
    canUndo: () => boolean;
    undo: () => unknown;
    canRedo: () => boolean;
    redo: () => unknown;
  } | null;
  _docClickTimer?: ReturnType<typeof setTimeout> | null;
  _geomKey?: string | null;
  _closePrompt?: () => Promise<boolean>;

  // Filer stashes navigation state on the window element.
  _filerCurrentId?: string | null;
  _filerCurrentPath?: string | null;
  _filerRefresh?: () => void;

  // Toolbar overflow / mobile menu suppresses a synthetic click after
  // closing via outside-tap.
  _suppressClick?: boolean;

  // yore-window onClose override (apps where × means "quit" rather than
  // "hide", like Player). Set by mountWindow from the manifest's onClose
  // field; consumed by closeWindow in window-actions.js.
  // Loose call shape: window-actions.js invokes it as _closeAction(win), and
  // apps install sync or async handlers — the caller ignores the return.
  _closeAction?: (win?: unknown) => unknown;
}

// navigator.userAgentData (UA Client Hints) isn't in TS's DOM lib yet;
// Butler's mobile-detection probes it behind optional chaining.
interface NavigatorUAData {
  readonly mobile: boolean;
  readonly platform: string;
  readonly brands: { brand: string; version: string }[];
}
interface Navigator {
  userAgentData?: NavigatorUAData;
}

// We throw errors with a `code` property in a few places (e.g. VFS
// permission errors). Augment Error so callers can read .code without
// narrowing to DOMException.
interface Error {
  code?: string;
}

// bun:test — TypeScript doesn't know about this module by default. Covers
// exactly the matchers this project's test suite uses (grepped from every
// *.test.ts); extend when a new matcher is adopted. Note tsconfig.json
// excludes *.test.ts from typecheck, so this is documentation + oxlint's
// no-explicit-any gate more than a load-bearing type — still worth getting
// right for editor IntelliSense.
type BunTestConstructor = abstract new (...args: never[]) => unknown;
interface BunTestAsyncMatchers {
  toBe(expected: unknown): Promise<void>;
  toEqual(expected: unknown): Promise<void>;
  toMatchObject(expected: object): Promise<void>;
  toThrow(expected?: string | RegExp | Error | BunTestConstructor): Promise<void>;
  toBeInstanceOf(expected: BunTestConstructor): Promise<void>;
  toBeUndefined(): Promise<void>;
  toBeNull(): Promise<void>;
  readonly not: BunTestAsyncMatchers;
}
interface BunTestMatchers {
  toBe(expected: unknown): void;
  toEqual(expected: unknown): void;
  toMatchObject(expected: object): void;
  toContain(expected: unknown): void;
  toContainEqual(expected: unknown): void;
  toHaveLength(expected: number): void;
  toStartWith(expected: string): void;
  toBeDefined(): void;
  toBeUndefined(): void;
  toBeNull(): void;
  toBeTruthy(): void;
  toBeInstanceOf(expected: BunTestConstructor): void;
  toBeGreaterThan(expected: number): void;
  toBeGreaterThanOrEqual(expected: number): void;
  toBeLessThan(expected: number): void;
  toBeLessThanOrEqual(expected: number): void;
  toBeCloseTo(expected: number, precision?: number): void;
  toMatch(expected: string | RegExp): void;
  toThrow(expected?: string | RegExp | Error | BunTestConstructor): void;
  readonly not: BunTestMatchers;
  readonly rejects: BunTestAsyncMatchers;
  readonly resolves: BunTestAsyncMatchers;
}
declare module "bun:test" {
  export function test(name: string, fn: () => void | Promise<void>): void;
  export function describe(name: string, fn: () => void): void;
  export function expect(actual: unknown): BunTestMatchers;
}

// AudioWorkletGlobalScope — js/linux/pcm-worklet.js runs inside the audio
// worklet (loaded via audioWorklet.addModule), not the page; lib.dom doesn't
// declare the worklet-scope globals.
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(
  name: string,
  processorCtor: new () => AudioWorkletProcessor,
): void;
// The worklet scope's context sample rate (a global there, not window-scoped).
declare var sampleRate: number;

// Vendored linux-wasm runtime. In principle excluded from the tsconfig
// `include` glob (vendor/** is in `exclude`) so this wildcard ambient
// declaration would be the type source — in practice `allowJs` +
// `moduleResolution: bundler` still resolve the relative import straight to
// the real (untyped) file on disk, so this declaration is never actually
// consulted by tsc today. Kept precise anyway (no `any`) since it's the
// documented contract for the seam and the resolution behavior is an
// implementation detail that could change. Only the exports pc actually
// imports are listed; the full runtime surface lives in the nix-wasm repo's
// runtime/ package.
declare module "*vendor/linux-wasm/runtime/index.js" {
  // One hvc console's byte duplex, per boot.js's `console(vtermno)` JSDoc.
  export interface NixConsole {
    write(data: Uint8Array | string): void;
    onData(cb: (bytes: Uint8Array) => void): () => void;
    resize(cols: number, rows: number): void;
    reset(): void;
  }
  // Guest virtio-net eth0 seam, per boot.js's `net` JSDoc — the shape
  // js/vnet/index.ts's addPort() consumes.
  export interface NixNetDevice {
    readable: ReadableStream<Uint8Array>;
    writable: WritableStream<Uint8Array>;
    setLinkUp(up: boolean): void;
  }
  // What `bootNixSystem` resolves to (boot.js's bootLinux() return, per its own
  // JSDoc `@returns`). pc's own documented view of the vendored engine's
  // contract, not a real .d.ts.
  export interface NixSystemHandle {
    consoleCount: number;
    memory: WebAssembly.Memory;
    console(vtermno: number): NixConsole;
    pushIn(clientId: number, bytes: Uint8Array, fds?: Uint8Array[]): void;
    net?: NixNetDevice;
    kill(): void;
  }
  export const HVC_CONSOLES: number;
  export function bootNixSystem(opts: {
    vfs: unknown;
    baseUrl: string;
    onDownload?: (ev: unknown) => void;
    onModuleCached?: () => void;
    consoleCount?: number;
    cmdline?: string;
    onLog?: (line: string) => void;
    nix?: unknown;
    wayland?: {
      sendOut: (clientId: number, buffer: Uint8Array, fds: Uint8Array[]) => void;
      onClose?: (clientId: number) => void;
    };
    vsock?: { onReady: (device: unknown) => void }; // nix-wasm#10 option 3: /Ctl bridge
    snd?: { onReady: (device: unknown) => void }; // nix-wasm#145: virtio-snd PCM sink
    [key: string]: unknown;
  }): Promise<NixSystemHandle>;
  // makeConsoleSession wraps one NixConsole with line-buffering/hangup
  // behavior (session.js's own JSDoc). Its wrapper omits reset() (only the
  // underlying NixConsole exposes that) and adds kill/hangup.
  export interface NixConsoleSession {
    write(data: Uint8Array | string): void;
    onData(cb: (bytes: Uint8Array) => void): () => void;
    resize(cols: number, rows: number): void;
    kill(): void;
    hangup(text?: string): void;
  }
  export function makeConsoleSession(
    con: NixConsole,
    opts?: { onKill?: () => void },
  ): NixConsoleSession;
}
