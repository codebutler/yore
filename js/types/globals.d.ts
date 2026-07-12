// Type-only declarations for non-TS-aware bits of the project. Pure
// metadata for `tsc --noEmit`/editor IntelliSense — never loaded at
// runtime. Picked up automatically because js/types/ falls under the
// `include` glob in jsconfig.json.

// Globals exposed via <script> tags in index.html (per CLAUDE.md:
// third-party JS goes in as a script global, not esm.run).
declare const Matter: any;

// Legacy/vendor browser quirks + debug hooks we attach to window.
interface Window {
  webkitAudioContext?: typeof AudioContext;
  SelfieSegmentation?: any; // MediaPipe Selfie Segmentation (Cam)
  Module?: any; // Emscripten module shim (DOOM)
  __bsod?: any; // BSOD debug hook
  __pagerDiag?: any; // Pager debug hook
  cbBus?: any; // js/bus.js DevTools surface

  // App-specific globals attached at runtime.
  DOOM_CFG_OVERRIDE?: any; // DOOM build-time config override
  doomHost?: any; // DOOM multiplayer host hook
  doomJoin?: any; // DOOM multiplayer join hook
  doomTry?: any; // DOOM debug entry point
  JSSynth?: any; // FluidSynth WASM (Player)
  Midi?: any; // @tonejs/midi global (Player/Groove)
  Soundfont?: any; // soundfont-player global (Player)

  // Cross-module runtime state we hang off window rather than threading
  // through every callsite (resize gate, VFS handle for DevTools).
  __resizingWindow?: any;
  vfs?: any;
}

// cb-window custom methods. cb-window extends HTMLElement and adds
// these — apps grab the element and call them directly. Declared on
// HTMLElement so the JSDoc-typed callsites typecheck cleanly without
// every site needing a cast to a CbWindow shape.
interface HTMLElement {
  setKeyHandler?(fn: (e: KeyboardEvent) => void): void;
  applyHeight?(h: number): void;

  // Isolated-window plumbing. `$root` is where the app's body content lives
  // — the shadow root on cb-body for isolated windows, the window itself
  // otherwise. `setTitle` retitles a live window (label attr + rendered
  // titlebar text). `_appSheets`/`_contentRoot` are internal wiring.
  $root?: DocumentFragment | HTMLElement | ShadowRoot;
  setTitle?(label: string): void;
  // Resize the window so its body's content box is exactly w×h (chrome added on
  // top). Used to frame fixed-size embedded content (e.g. a guest Wayland surface).
  setBodySize?(w: number, h: number): void;
  _appSheets?: CSSStyleSheet[];
  _contentRoot?: ShadowRoot | HTMLElement;

  // Per-window app state apps stash on the cb-window element so it survives
  // window-cache hits (instanceKey caching). _instance is the app's own
  // record; _history an undo-history handle; the rest are internal timers /
  // override hooks read by app-mount + the document-window helper.
  _instance?: any;
  _history?: any;
  _docClickTimer?: any;
  _geomKey?: string | null;
  _closePrompt?: (win: HTMLElement) => boolean;

  // Filer stashes navigation state on the window element.
  _filerCurrentId?: string | null;
  _filerCurrentPath?: string | null;
  _filerHistory?: any[];
  _filerIndex?: number;
  _filerRefresh?: () => void;

  // Toolbar overflow / mobile menu suppresses a synthetic click after
  // closing via outside-tap.
  _suppressClick?: boolean;

  // cb-window onClose override (apps where × means "quit" rather than
  // "hide", like Player). Set by mountWindow from the manifest's onClose
  // field; consumed by closeWindow in window-actions.js.
  _closeAction?: (win: HTMLElement) => void;
}

// cb-toolbar's CbMenuButton uses an imperative `.items` escape hatch
// alongside the declarative light-DOM children. Declared on the
// concrete class so its internal _collectItems() typechecks.
interface CbMenuButton extends HTMLElement {
  items?: any;
}

// navigator.userAgentData (UA Client Hints) isn't in TS's DOM lib yet;
// Butler's mobile-detection probes it behind optional chaining.
interface Navigator {
  userAgentData?: any;
}

// We throw errors with a `code` property in a few places (e.g. VFS
// permission errors). Augment Error so callers can read .code without
// narrowing to DOMException.
interface Error {
  code?: string;
}

// bun:test — TypeScript doesn't know about this module by default.
declare module "bun:test" {
  export function test(name: string, fn: () => void | Promise<void>): void;
  export function describe(name: string, fn: () => void): void;
  export const expect: any;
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

// Vendored linux-wasm runtime — excluded from the jsconfig include glob
// (vendor/**) so tsc can't infer types from source. Wildcard module
// declaration covers any relative-path import of this file from anywhere
// in the js/ tree. Only the three exports pc actually imports are listed;
// the full runtime surface lives in the nix-wasm repo's runtime/ package.
declare module "*vendor/linux-wasm/runtime/index.js" {
  export const HVC_CONSOLES: number;
  export function bootNixSystem(opts: {
    vfs: any;
    baseUrl: string;
    onDownload?: (ev: any) => void;
    onModuleCached?: () => void;
    consoleCount?: number;
    cmdline?: string;
    onLog?: (line: string) => void;
    nix?: any;
    wayland?: {
      onOut: (
        clientId: number,
        buffer: Uint8Array,
        fds: Uint8Array[],
        replyTo: (reply: Uint8Array) => void,
      ) => void;
    };
    vsock?: { onReady: (device: any) => void }; // nix-wasm#10 option 3: /Ctl bridge
    snd?: { onReady: (device: any) => void }; // nix-wasm#145: virtio-snd PCM sink
    [key: string]: any;
  }): Promise<any>;
  export function makeConsoleSession(con: any, opts?: any): any;
}
