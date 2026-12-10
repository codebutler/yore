// Type sibling for greenfield.mjs (see vendor/yjs/yjs.d.mts for the pattern).
//
// Hand-derived from @gfld/compositor's upstream `types/index.d.ts` +
// `types/UserShellApi.d.ts` (commit 5bf2e35), reduced to the surface pc's host
// module consumes. Keep in sync if the bundle is regenerated against new
// upstream types. The bundled `.mjs` itself is excluded from tsc (vendor/**),
// so this declaration is what `js/linux/wayland-compositor.js` typechecks
// against.

export interface CompositorClient {
  id: string;
}

export interface CompositorSurface {
  id: number;
  client: CompositorClient;
}

export interface UserShellApiEvents {
  clientCreated?: (applicationClient: CompositorClient) => void;
  clientDestroyed?: (applicationClient: CompositorClient) => void;
  surfaceCreated?: (compositorSurface: CompositorSurface) => void;
  surfaceDestroyed?: (compositorSurface: CompositorSurface) => void;
  surfaceTitleUpdated?: (compositorSurface: CompositorSurface, title: string) => void;
  surfaceAppIdUpdated?: (compositorSurface: CompositorSurface, appId: string) => void;
  surfaceActivationUpdated?: (compositorSurface: CompositorSurface, active: boolean) => void;
  surfaceAttentionRequested?: (compositorSurface: CompositorSurface, requested: boolean) => void;
  surfaceFocusRequested?: (compositorSurface: CompositorSurface) => void;
  surfaceCommitClock?: () => number;
  surfaceContentUpdated?: (
    compositorSurface: CompositorSurface,
    content: {
      commit: number;
      commitStarted?: number;
      retain?: () => () => void;
      damage?: readonly { x0: number; y0: number; x1: number; y1: number }[];
      bitmap: ImageBitmap;
      width: number;
      height: number;
      // Present for a child surface (xdg_popup / subsurface): the parent surface
      // id + the child's offset relative to the parent (scene pixels).
      parent?: { id: number; client: string; dx: number; dy: number };
      // The visible window rect within the buffer (xdg_surface window geometry),
      // shadow/CSD margins excluded. A DOM-windows shell frames the window to this
      // rect (grip at the real edge) while still painting the full buffer. Equals
      // the full buffer when the client set no window geometry.
      geometry?: { x: number; y: number; width: number; height: number };
    },
  ) => void;
  // Negotiated decoration mode (xdg-decoration). 'client' = the client draws its
  // own decorations (CSD); the shell should suppress its titlebar. 'server' = the
  // shell decorates.
  surfaceDecorationModeUpdated?: (
    compositorSurface: CompositorSurface,
    mode: "client" | "server",
  ) => void;
  // A client asked to interactively move its own toplevel (xdg_toplevel.move).
  surfaceMoveRequested?: (compositorSurface: CompositorSurface) => void;
  // A client asked to (un)maximize its own toplevel (xdg_toplevel.set_maximized /
  // unset_maximized). In DOM-windows mode the shell owns geometry, so it resizes its
  // window + calls configureSurfaceSize; the compositor sends only the maximized state.
  surfaceMaximizeRequested?: (compositorSurface: CompositorSurface, maximized: boolean) => void;
  // A client asked to minimize its own toplevel (xdg_toplevel.set_minimized).
  surfaceMinimizeRequested?: (compositorSurface: CompositorSurface) => void;
  // A client started an interactive resize from its own edge/corner handles
  // (xdg_toplevel.resize). `edges` is the xdg resize-edge bitmask (top=1, bottom=2,
  // left=4, right=8); the shell follows the pointer + configureSurfaceSize.
  surfaceResizeRequested?: (compositorSurface: CompositorSurface, edges: number) => void;
  // A toplevel's committed xdg_toplevel.set_min_size / set_max_size changed. Sizes are
  // window-geometry pixels; 0 means unbounded on that axis.
  surfaceSizeLimitsUpdated?: (
    compositorSurface: CompositorSurface,
    limits: { minWidth: number; minHeight: number; maxWidth: number; maxHeight: number },
  ) => void;
  notify?: (variant: "warn" | "info" | "error", message: string) => void;
  sceneRefreshed?: (sceneId: string) => void;
}

export interface UserShellApiActions {
  initScene(canvasCreator: () => { canvas: HTMLCanvasElement; id: string }): void;
  /**
   * Set the size a scene's wl_output ADVERTISES, when that must differ from the
   * scene canvas's own dimensions — i.e. for our DOM-windows shell, whose driver
   * canvas is deliberately 1×1. Rootless Xwayland derives the X screen from the
   * advertised output, so without this every X client is a one-pixel window.
   * Safe to call repeatedly: already-bound clients are re-notified.
   */
  setSceneOutputSize(sceneId: string, width: number, height: number): void;
  refreshScene(): void;
  destroyScene(sceneId: string): void;
  closeClient(applicationClient: Pick<CompositorClient, "id">): void;
  activateSurface(compositorSurface: CompositorSurface): void;
  /**
   * Focus moved to something the compositor does not own: dismiss popup grabs, send
   * wl_keyboard.leave, and clear the focused toplevel's activated state.
   */
  deactivateSurfaces(): void;
  requestSurfaceClose(compositorSurface: CompositorSurface): void;
  pointerMotion(compositorSurface: CompositorSurface, x: number, y: number): void;
  pointerLeave(compositorSurface: CompositorSurface): void;
  pointerButton(compositorSurface: CompositorSurface, buttonCode: number, released: boolean): void;
  notifyKey(keyboardEvent: KeyboardEvent, pressed: boolean): void;
  configureSurfaceSize(
    compositorSurface: CompositorSurface,
    width: number,
    height: number,
    resizing?: boolean,
  ): void;
}

export interface UserShellApi {
  events: UserShellApiEvents;
  actions: UserShellApiActions;
}

export interface GreenfieldPipeReader {
  read(): Promise<Blob>;
  readBlob(): Promise<Blob>;
  readStream(): Promise<ReadableStream<Uint8Array>>;
  close(): Promise<void>;
}

export interface GreenfieldPipeWriter {
  write(data: Blob): Promise<void>;
  close(): Promise<void>;
  fd?: unknown;
}

export interface GreenfieldDataSource {
  mimeTypes: string[];
  inputOutput: {
    mkfifo(): Promise<[GreenfieldPipeReader, GreenfieldPipeWriter]>;
  };
  accepted: boolean;
  compositorAction: number;
  currentDndAction: number;
  dndActions: number;
  setSelection: boolean;
  version: number;
  dataOffer?: unknown;
  send(mimeType: string, ioFD: GreenfieldPipeWriter): void;
  accept(mimeType?: string): void;
  action(action: number): void;
  cancel(force?: boolean): void;
  dndDropPerformed(): void;
  notifyFinish(): void;
  addDestroyListener(destroyListener: () => void): void;
  removeDestroyListener(destroyListener: () => void): void;
  destroyDataSource(): void;
  onDestroy(): Promise<void>;
}

export interface CompositorSeat {
  selectionDataSource?: GreenfieldDataSource;
  selectionListeners: Array<() => void>;
  setSelectionInternal(source: GreenfieldDataSource | undefined, serial: number): void;
}

export interface CompositorGlobals {
  register(): void;
  unregister(): void;
  seat: CompositorSeat;
}

// Low-level connection seam (Phase 2: feed a guest Wayland client's raw wire
// bytes through Greenfield without a transport). `display.createClient(id)`
// mints a Client whose `connection` is the byte duplex: inbound via
// `message({ buffer, fds })`, outbound via the `onFlush` callback.
export interface WireMessage {
  buffer: ArrayBuffer;
  // A marshalled fd is either an shm view (Uint8Array), a raw fd number, or — on
  // the server→client path — whatever object the client's `inputOutput.mkstempMmap`
  // returned as its `.fd` (e.g. the keymap-fd carrier the guest bridge installs).
  fds: Array<Uint8Array | number | object>;
  bufferOffset: number;
}
export interface CompositorConnection {
  // An inbound fd is whatever the client's `inputOutput.wrapFD` understands:
  // an shm view, a raw fd number, or a host-defined handle (a guest pipe).
  message(incoming: { buffer: Uint32Array; fds: Array<Uint8Array | number | object> }): void;
  onFlush?: (outMessages: WireMessage[]) => void;
  // Object id → the live protocol object at that id (read by the wire trace).
  wlObjects: Record<number, object | undefined>;
}
export interface CompositorClientLowLevel extends CompositorClient {
  connection: CompositorConnection;
  onClose?: () => Promise<void>;
  // Per-client facilities Greenfield reads during protocol handling. Notably
  // `userData.inputOutput.mkstempMmap(blob)` allocates server→client fds (the
  // wl_keyboard keymap fd). The guest bridge installs one before feeding bytes.
  userData?: { inputOutput?: unknown } & Record<string, unknown>;
}
export interface CompositorDisplay {
  createClient(clientId: string): CompositorClientLowLevel;
  nextEventSerial(): number;
}

export interface CompositorSession {
  userShell: UserShellApi;
  globals: CompositorGlobals;
  display: CompositorDisplay;
}

export interface SessionConfig {
  id?: string;
  mode: "floating" | "experimental-fullscreen";
}

export interface AppContext {
  readonly state: "closed" | "open" | "connecting" | "terminated" | "error";
  readonly key?: string;
  readonly name?: string;
  onStateChange: (state: Exclude<AppContext["state"], "connecting">) => void;
  onError: (error: Error) => void;
  close(): void;
}

export interface AppLauncher {
  launch(url: URL, onChildAppContext?: (childAppContext: AppContext) => void): AppContext;
}

export declare function initWasm(): Promise<void>;
export declare function createCompositorSession(
  sessionConfig: SessionConfig,
): Promise<CompositorSession>;
export declare function createAppLauncher(
  session: CompositorSession,
  type: "web" | "remote",
): AppLauncher;
