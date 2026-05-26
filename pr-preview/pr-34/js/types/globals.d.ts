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
  __talkDiag?: any; // Buddies debug hook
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

  // Filer stashes navigation state on the window element.
  _filerCurrentId?: string | null;
  _filerCurrentPath?: string | null;
  _filerHistory?: any[];
  _filerIndex?: number;
  _filerRefresh?: () => void;

  // Toolbar overflow / mobile menu suppresses a synthetic click after
  // closing via outside-tap.
  _suppressClick?: boolean;

  // Document-window titlebar single/double-click disambiguation timer
  // (app-mount.js) and Filer's per-window geometry-save key override.
  _docClickTimer?: any;
  _geomKey?: string;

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
