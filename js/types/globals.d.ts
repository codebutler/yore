// Type-only declarations for non-TS-aware bits of the project. Pure
// metadata for `tsc --noEmit`/editor IntelliSense — never loaded at
// runtime. Picked up automatically because js/types/ falls under the
// `include` glob in tsconfig.json.

// Vendored .mjs bundles are checked in pre-built with `// @ts-nocheck` and
// resolved by tsc via `allowJs` (their absolute `/vendor/<name>/<name>.mjs`
// imports yield `any`), so no per-bundle .d.ts is needed.

// ── bun:test ──────────────────────────────────────────────────────────────
// Test runner module surface. Tests run under `bun test`, not tsc, but tsc
// still type-checks the .test.ts files in the program.

/** Chainable matcher returned by expect(). Models the subset of matchers
 *  used across the project's .test.ts/.test.js files. Bun's matchers all
 *  accept `unknown` expected values (runtime comparison, not generic
 *  constraint), so `toBe`/`toEqual`/etc. accept any RHS. */
interface BunMatcher<R = unknown> {
  // Equality / identity (RHS is unknown — bun does runtime value comparison)
  toBe(expected: unknown): void;
  toEqual(expected: unknown): void;
  toStrictEqual(expected: unknown): void;
  /** Partial-object match (like Jest's toMatchObject). */
  toMatchObject(expected: Record<string, unknown> | unknown[]): void;
  // Truthiness
  toBeTruthy(): void;
  toBeFalsy(): void;
  toBeNull(): void;
  toBeDefined(): void;
  toBeUndefined(): void;
  // Numeric comparisons
  toBeGreaterThan(n: number): void;
  toBeGreaterThanOrEqual(n: number): void;
  toBeLessThan(n: number): void;
  toBeLessThanOrEqual(n: number): void;
  toBeCloseTo(n: number, digits?: number): void;
  // String / array membership
  toContain(expected: unknown): void;
  toMatch(pattern: string | RegExp): void;
  /** Array/string length assertion. */
  toHaveLength(length: number): void;
  // Type check
  toBeInstanceOf(ctor: new (...args: unknown[]) => unknown): void;
  // Exceptions
  toThrow(msg?: string | RegExp | (new (...args: unknown[]) => unknown)): void;
  // Async unwrappers
  resolves: BunMatcher<Awaited<R>>;
  rejects: BunMatcher<unknown>;
  // Negation
  not: BunMatcher<R>;
}

declare module "bun:test" {
  interface TestFn {
    (name: string, fn: () => void | Promise<void>): void;
    if(cond: boolean): (name: string, fn: () => void | Promise<void>) => void;
    skip(name: string, fn: () => void | Promise<void>): void;
    only(name: string, fn: () => void | Promise<void>): void;
  }
  export const test: TestFn;
  export function expect<T>(value: T, message?: string): BunMatcher<T>;
  export const describe: (name: string, fn: () => void) => void;
  export const beforeAll: (fn: () => void | Promise<void>) => void;
  export const afterAll: (fn: () => void | Promise<void>) => void;
  export const beforeEach: (fn: () => void | Promise<void>) => void;
  export const afterEach: (fn: () => void | Promise<void>) => void;
}

// ── node:fs (test-only) ─────────────────────────────────────────────────────
// The project has no @types/node; bun tests that read a repo fixture (e.g. the
// asciimation parser test against movies/starwars) use only readFileSync. Typed
// minimally here so `bunx tsc` stays clean without pulling in all of @types/node.
declare module "node:fs" {
  export function readFileSync(path: string | URL, encoding: "utf8"): string;
}

// ── Matter.js ─────────────────────────────────────────────────────────────
// Loaded via <script> tag in index.html; only the subset used by Snow
// is typed here (Bodies/Body/Composite/Engine).

interface MatterBodyOptions {
  isStatic?: boolean;
  restitution?: number;
  friction?: number;
  frictionAir?: number;
  label?: string;
  density?: number;
  [key: string]: unknown;
}

interface MatterBody {
  position: { x: number; y: number };
  velocity: { x: number; y: number };
  isStatic: boolean;
  [key: string]: unknown;
}

interface MatterEngine {
  world: MatterComposite;
  [key: string]: unknown;
}

interface MatterComposite {
  bodies: MatterBody[];
  [key: string]: unknown;
}

declare const Matter: {
  Engine: {
    create(opts?: { gravity?: { x: number; y: number }; [k: string]: unknown }): MatterEngine;
    update(engine: MatterEngine, delta: number): void;
  };
  Bodies: {
    rectangle(
      x: number, y: number, w: number, h: number,
      opts?: MatterBodyOptions
    ): MatterBody;
    circle(x: number, y: number, r: number, opts?: MatterBodyOptions): MatterBody;
  };
  Body: {
    setPosition(body: MatterBody, pos: { x: number; y: number }): void;
    setVelocity(body: MatterBody, vel: { x: number; y: number }): void;
  };
  Composite: {
    add(composite: MatterComposite, body: MatterBody | MatterBody[]): void;
    remove(composite: MatterComposite, body: MatterBody): void;
  };
};

// ── Window extensions ─────────────────────────────────────────────────────

/** MediaPipe SelfieSegmentation results passed to the onResults callback. */
interface SelfieSegmentationResults {
  segmentationMask: ImageBitmap | null;
  [key: string]: unknown;
}

/** MediaPipe SelfieSegmentation constructor options. */
interface SelfieSegmentationOptions {
  locateFile(file: string): string;
}

/** MediaPipe SelfieSegmentation instance (subset used by cam/segmenter.js). */
interface SelfieSegmentationInstance {
  setOptions(opts: { modelSelection?: number; [k: string]: unknown }): void;
  onResults(cb: (results: SelfieSegmentationResults) => void): void;
  initialize(): Promise<void> | void;
  send(inputs: { image: HTMLVideoElement | ImageBitmap }): Promise<void>;
}

/** MediaPipe SelfieSegmentation constructor loaded via CDN <script>. */
interface SelfieSegmentationConstructor {
  new (opts: SelfieSegmentationOptions): SelfieSegmentationInstance;
}

/** Minimal Emscripten module surface used by apps/doom/engine.js. Only the
 *  properties accessed by our own code are listed; the wasm runtime adds many
 *  more at load time that we never reach directly. */
interface EmscriptenModule {
  /** Emscripten browser module — attached unconditionally by the runtime. */
  pauseMainLoop?(): void;
  resumeMainLoop?(): void;
  /** Emscripten virtual FS. */
  FS: {
    createDataFile(
      parent: string, name: string, data: string,
      canRead: boolean, canWrite: boolean
    ): void;
  };
  /** Low-level malloc/free shims used to tear down wasm on shutdown. */
  _free?(ptr: number): void;
  /** Boot args forwarded to the wasm main(). */
  arguments?: string[];
  /** Lifecycle callbacks — set before loading the script. */
  onRuntimeInitialized?(): void;
  print?(text: string): void;
  printErr?(text: string): void;
  setStatus?(msg: string): void;
  monitorRunDependencies?(n: number): void;
  canvas?: HTMLCanvasElement;
  [key: string]: unknown;
}

/** bus.js DevTools surface exposed on window.cbBus. */
interface CbBusSurface {
  on(topic: string, fn: (payload: unknown) => void): () => void;
  emit(topic: string, payload?: unknown): void;
  property(
    topic: string,
    initial?: unknown
  ): {
    get(): unknown;
    set(next: unknown): void;
    on(fn: (next: unknown, prev: unknown) => void): () => void;
  };
  onAny(fn: (topic: string, payload: unknown, kind: "signal" | "property") => void): () => void;
  snapshotProperties(): Record<string, unknown>;
  debug(): {
    signals: string[];
    properties: string[];
    counts: { signalSubs: number; propertySubs: number; anySubs: number };
  };
}

/** __pcBoot hook: exposed on globalThis by js/system/boot.ts so Playwright
 *  e2e specs can reach host-realm modules across the SES membrane. The full
 *  shape includes launchApp, mountInBody, openMenuAt, and the host VFS — only
 *  the pieces callers actually use need be typed precisely. */
interface PcBootHook {
  /** Launch an app by id (singleton-deduped). Resolves when mounted; returns
   *  void — query the window via winRoot(marker), never a host element. The
   *  optional inert `arg` (a path) is delivered to the app's onOpen handler. */
  launchApp(id: string, arg?: string): Promise<void>;
  /** Resolve a window's open shadow root by a content marker selector (e.g.
   *  "[data-folder-view]"). The e2e seam for querying an app window's body
   *  without launchApp returning a host element. Returns null if no body-level
   *  shadow host currently matches. */
  winRoot(selector: string): ShadowRoot | null;
  mountInBody(spec: unknown, z?: number): { dispose: () => void };
  openMenuAt(opts: {
    x: number;
    y: number;
    items: Array<{
      label?: string;
      icon?: string;
      action?(): void;
      separator?: boolean;
      disabled?: boolean;
      items?: unknown;
    }>;
    onClose?(): void;
  }): { close(): void };
  /** Host-realm VFS instance (js/vfs/index.js). Exposed so e2e specs can
   *  seed/inspect the filesystem without crossing the SES membrane. */
  vfs: {
    init(): Promise<void>;
    list(path: string): Promise<unknown[]>;
    stat(path: string): Promise<{ id: string; name: string; type: string; [k: string]: unknown }>;
    read(path: string): Promise<unknown>;
    write(path: string, record: { type: string; [k: string]: unknown }): Promise<void>;
    mkdir(path: string, opts?: unknown): Promise<void>;
    move(src: string, dst: string): Promise<void>;
    rename(src: string, dst: string): Promise<void>;
    remove(path: string): Promise<void>;
    moveToTrash(path: string): Promise<void>;
    pathFor(id: string): Promise<string | null>;
    subscribe(prefix: string, fn: (evt: unknown) => void): () => void;
    [k: string]: unknown;
  };
}

/** JSSynth: the js-synthesizer AudioWorklet MIDI synth loaded via <script>.
 *  Only the subset used by midi-fluidsynth.js and backend-hybrid.js is typed. */
interface JSSynthNamespace {
  AudioWorkletNodeSynthesizer: new () => {
    init(sampleRate: number): void;
    createAudioNode(ctx: AudioContext): AudioNode;
    loadSFont(buf: ArrayBuffer): Promise<void>;
    noteOn(chan: number, key: number, vel: number): void;
    noteOff(chan: number, key: number): void;
    allNotesOff(chan: number): void;
    programChange(chan: number, prog: number): void;
    stopPlayer(): void;
    [k: string]: unknown;
  };
}

/** tonejs/midi Midi constructor loaded via script tag.
 *  new Midi(buffer) → parsed MIDI object with .tracks, .duration, etc. */
interface MidiConstructor {
  new (buffer: ArrayBuffer): {
    tracks: Array<{ notes: unknown[]; instrument: { number: number }; [k: string]: unknown }>;
    duration: number;
    durationTicks: number;
    header: { tempos: unknown[]; timeSignatures: unknown[]; [k: string]: unknown };
    [k: string]: unknown;
  };
}

/** soundfont-player global loaded via CDN <script>.
 *  Only .instrument() is used by backend-soundfont.js. */
interface SoundfontNamespace {
  instrument(
    ctx: AudioContext,
    name: string,
    opts?: { soundfont?: string; destination?: AudioNode; [k: string]: unknown }
  ): Promise<{
    play(note: number | string, time?: number, opts?: { duration?: number; gain?: number }): unknown;
    stop(): void;
    [k: string]: unknown;
  } | null>;
}

// Legacy/vendor browser quirks + debug hooks we attach to window.
interface Window {
  webkitAudioContext?: typeof AudioContext;
  /** MediaPipe Selfie Segmentation constructor (cam/segmenter.js). Loaded
   *  lazily from CDN; guard with `if (!Ctor)` before constructing. */
  SelfieSegmentation?: SelfieSegmentationConstructor;
  /** Emscripten wasm module shim (apps/doom/engine.js). Set before the doom
   *  script loads so the classic script can read Module at top level. */
  Module?: EmscriptenModule;
  /** BSOD manual-trigger hook (js/bsod.js) — DevTools console helper. */
  __bsod?: (msg?: string) => void;
  /** Buzz app state dumper (js/buzz/debug.js) — DevTools console helper. */
  __buzzDiag?: () => unknown;
  /** js/bus.js DevTools surface — the full bus API on window for console use. */
  cbBus?: CbBusSurface;
  /** Phase 0 spec hook (js/system/boot.ts) — Playwright e2e entry point. */
  __pcBoot?: PcBootHook;

  // App-specific globals attached at runtime.
  /** DOOM default.cfg content override — test harness only (apps/doom/engine.js). */
  DOOM_CFG_OVERRIDE?: string;
  /** DOOM dev hook: host a multiplayer match (apps/doom/index.js). */
  doomHost?: (matchId?: string) => Promise<unknown>;
  /** DOOM dev hook: join a multiplayer match (apps/doom/index.js). */
  doomJoin?: (matchId: string, routerPubkey: string) => Promise<unknown>;
  /** DOOM dev hook: reboot with a named render recipe (apps/doom/index.js). */
  doomTry?: (name: string) => Promise<void>;
  /** FluidSynth WASM AudioWorklet namespace (midi-fluidsynth.js + backend-hybrid.js). */
  JSSynth?: JSSynthNamespace;
  /** tonejs/midi parser constructor (midi-playback.js). */
  Midi?: MidiConstructor;
  /** soundfont-player namespace (apps/amp/backend-soundfont.js). */
  Soundfont?: SoundfontNamespace;

  // Cross-module runtime state hung off window rather than threaded through
  // every callsite.
  /** The window element currently being resized (js/state.js).
   *  null when no resize is in progress. */
  __resizingWindow?: HTMLElement | null;
  /** Host VFS instance surfaced for DevTools (js/vfs/index.js). */
  vfs?: PcBootHook["vfs"];
}

// ── HTMLElement extensions ────────────────────────────────────────────────
// cb-window custom methods. cb-window extends HTMLElement and adds these —
// apps grab the element and call them directly. Declared on HTMLElement so
// the JSDoc-typed callsites typecheck cleanly without every site needing a
// cast to a CbWindow shape.

/** Undo-history handle stashed on cb-window elements (js/undo-history.js).
 *  The document-window menu reads canUndo/canRedo to enable the Edit items. */
interface WindowUndoHistory {
  canUndo(): boolean;
  canRedo(): boolean;
  undo(): boolean;
  redo(): boolean;
  isEnabled(): boolean;
  clear(): void;
}

interface HTMLElement {
  setKeyHandler?(fn: (e: KeyboardEvent) => void): void;
  applyHeight?(h: number): void;

  // Isolated-window plumbing. `$root` is where the app's body content lives
  // — the shadow root on cb-body for isolated windows, the window itself
  // otherwise. `setTitle` retitles a live window (label attr + rendered
  // titlebar text). `_appSheets`/`_contentRoot` are internal wiring.
  $root?: DocumentFragment | HTMLElement | ShadowRoot;
  setTitle?(label: string): void;
  _appSheets?: CSSStyleSheet[];
  _contentRoot?: ShadowRoot | HTMLElement;

  // Per-window app state apps stash on the cb-window element so it survives
  // window-cache hits (instanceKey caching). _instance is the app's own
  // record; _history an undo-history handle; the rest are internal timers /
  // override hooks read by app-mount + the document-window helper.
  /** App-specific per-window instance state (varies by app — opaque to system
   *  code, read/written only by the owning app). */
  _instance?: unknown;
  /** Undo/redo history handle — read by the document-window Edit menu. */
  _history?: WindowUndoHistory;
  /** setTimeout handle for the document-title single/double-click timer.
   *  clearTimeout-safe: null when no timer is pending. */
  _docClickTimer?: ReturnType<typeof setTimeout> | null;
  _geomKey?: string | null;
  _closePrompt?: (win: HTMLElement) => boolean;

  // Filer stashes navigation state on the window element.
  _filerCurrentId?: string | null;
  _filerCurrentPath?: string | null;
  /** Ordered list of VFS folder IDs forming the back/forward history stack. */
  _filerHistory?: string[];
  _filerIndex?: number;
  _filerRefresh?: (path?: string, id?: string) => void;

  // Toolbar overflow / mobile menu suppresses a synthetic click after
  // closing via outside-tap.
  _suppressClick?: boolean;

  // cb-window onClose override (apps where × means "quit" rather than
  // "hide", like Player). Set by mountWindow from the manifest's onClose
  // field; consumed by closeWindow in window-actions.js.
  _closeAction?: (win: HTMLElement) => void;
}

// ── CbMenuButton ──────────────────────────────────────────────────────────
// cb-toolbar's CbMenuButton uses an imperative `.items` escape hatch
// alongside the declarative light-DOM children. Declared on the concrete
// class so its internal _collectItems() typechecks.

/** A single menu item as accepted by openMenu / CbMenuButton.items. */
interface CbMenuItem {
  label?: string;
  icon?: string;
  action?(): void;
  separator?: boolean;
  header?: boolean;
  disabled?: boolean;
  current?: boolean;
  items?: CbMenuItem[] | (() => CbMenuItem[] | Promise<CbMenuItem[]>);
}

interface CbMenuButton extends HTMLElement {
  /** Imperative items override — an array of menu items or a function that
   *  returns them (sync or async). Wins over declarative light-DOM children. */
  items?: CbMenuItem[] | (() => CbMenuItem[] | Promise<CbMenuItem[]>);
}

// ── Navigator extension ────────────────────────────────────────────────────
// navigator.userAgentData (UA Client Hints) isn't in TS's DOM lib yet;
// Butler's mobile-detection probes it behind optional chaining.

interface NavigatorUAData {
  /** True on mobile user agents (e.g. Android). */
  mobile: boolean;
  platform: string;
  brands: Array<{ brand: string; version: string }>;
}

interface Navigator {
  userAgentData?: NavigatorUAData;
}

// ── Error extension ────────────────────────────────────────────────────────
// We throw errors with a `code` property in a few places (e.g. VFS
// permission errors). Augment Error so callers can read .code without
// narrowing to DOMException.
interface Error {
  code?: string;
}
