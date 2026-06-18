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
  surfaceContentUpdated?: (
    compositorSurface: CompositorSurface,
    content: { bitmap: ImageBitmap; width: number; height: number },
  ) => void;
  notify?: (variant: "warn" | "info" | "error", message: string) => void;
  sceneRefreshed?: (sceneId: string) => void;
}

export interface UserShellApiActions {
  initScene(canvasCreator: () => { canvas: HTMLCanvasElement; id: string }): void;
  refreshScene(): void;
  destroyScene(sceneId: string): void;
  closeClient(applicationClient: Pick<CompositorClient, "id">): void;
  activateSurface(compositorSurface: CompositorSurface): void;
  pointerMotion(compositorSurface: CompositorSurface, x: number, y: number): void;
  pointerLeave(compositorSurface: CompositorSurface): void;
  notifyKey(keyboardEvent: KeyboardEvent, pressed: boolean): void;
}

export interface UserShellApi {
  events: UserShellApiEvents;
  actions: UserShellApiActions;
}

export interface CompositorGlobals {
  register(): void;
  unregister(): void;
}

export interface CompositorSession {
  userShell: UserShellApi;
  globals: CompositorGlobals;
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
export declare function createCompositorSession(sessionConfig: SessionConfig): Promise<CompositorSession>;
export declare function createAppLauncher(
  session: CompositorSession,
  type: "web" | "remote",
): AppLauncher;
