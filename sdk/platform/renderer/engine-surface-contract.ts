// Closed semantic contract for renderer-owned engine surfaces.

/** Built-in engine realizations. The renderer owns the native surface and
 * vendor lifecycle for each kind; programs select a semantic capability. */
export type EngineSurfaceKind = "doom" | "classicube" | "tuxracer" | "gecko";
export type DoomMode = "sp" | "host" | "join";

/** App policy supplied to an engine without exposing its native host. */
export interface DoomSurfaceController {
  readonly prepare: (mode: DoomMode) => Promise<DoomBootPolicy | null>;
  readonly shutdown: () => Promise<void>;
}

export interface DoomBootPolicy {
  readonly extraArgs?: readonly string[];
  readonly useUserWads?: boolean;
  readonly userWads?: readonly { readonly path: string; readonly bytes: Uint8Array }[];
}

export interface EngineSurfaceController {
  readonly doom?: DoomSurfaceController;
  readonly gecko?: GeckoSurfaceController;
}

export interface GeckoSocket {
  readonly send: (bytes: Uint8Array) => void;
  readonly close: () => void;
  onData: ((bytes: Uint8Array) => void) | null;
  onClose: ((error: boolean) => void) | null;
}

export interface GeckoPromptRequest {
  readonly kind: "alert" | "confirm" | "prompt" | "confirmEx" | "userPass";
  readonly title?: string;
  readonly message?: string;
  readonly defaultValue?: string;
  readonly flags?: number;
  readonly button0?: string;
  readonly button1?: string;
  readonly button2?: string;
  readonly user?: string;
  readonly pass?: string;
}

export interface GeckoPromptReply {
  readonly ok: boolean;
  readonly value?: string;
  readonly button?: number;
  readonly user?: string;
  readonly pass?: string;
}

export interface GeckoContextMenuFlags {
  readonly link?: boolean;
  readonly image?: boolean;
  readonly media?: boolean;
  readonly selection?: boolean;
  readonly editable?: boolean;
}

export interface GeckoContextMenuInfo {
  readonly x: number;
  readonly y: number;
  readonly pageUrl: string;
  readonly canBack: boolean;
  readonly canForward: boolean;
  readonly flags: GeckoContextMenuFlags;
  readonly linkUrl?: string;
  readonly linkText?: string;
  readonly imageUrl?: string;
  readonly imageAlt?: string;
  readonly mediaUrl?: string;
  readonly selectionText?: string;
  readonly pageEngineUrl?: string;
  readonly linkEngineUrl?: string;
  readonly imageEngineUrl?: string;
  readonly mediaEngineUrl?: string;
}

export interface GeckoContextMenuActions {
  readonly back: () => void;
  readonly forward: () => void;
  readonly reload: () => void;
  readonly selectAll: () => void;
  readonly copyText: (text: string) => void;
  readonly cut: () => void;
  readonly paste: () => void;
  readonly navigate: (displayUrl: string) => void;
  readonly newWindow: (displayUrl: string) => void;
  readonly saveUrl: (displayUrl: string) => void;
}

/** A context-menu request crosses the engine boundary without a DOM target. */
export interface GeckoContextMenuRequest {
  readonly info: GeckoContextMenuInfo;
  readonly point: { readonly x: number; readonly y: number };
}

export type GeckoPickerRequest =
  | { readonly kind: "color"; readonly title?: string; readonly value: string }
  | {
      readonly kind: "file";
      readonly title?: string;
      readonly multiple: boolean;
      readonly accept?: string;
      readonly filters?: readonly { readonly title: string; readonly pattern: string }[];
      readonly filterIndex?: number;
      readonly okLabel?: string;
    }
  | {
      readonly kind: "date";
      readonly type: "date" | "time" | "datetime-local";
      readonly value: string;
      readonly min?: string;
      readonly max?: string;
      readonly step?: string;
      readonly stepBase?: string;
    };

export type GeckoPickerReply =
  | null
  | { readonly value: string }
  | {
      readonly files: readonly {
        readonly name: string;
        readonly type: string;
        readonly lastModified: number;
        readonly base64: string;
      }[];
    };

export interface GeckoSurfaceController {
  readonly resources: () => Promise<{
    readonly bundleUrl: string;
    readonly wasmUrl: string;
    readonly compressed: boolean;
  }>;
  readonly connect: (host: string, port: number) => Promise<GeckoSocket>;
  readonly zones: () => readonly string[];
  readonly warmGateway?: () => Promise<void>;
  readonly onPicker?: (
    request: GeckoPickerRequest,
    signal: AbortSignal,
  ) => Promise<GeckoPickerReply>;
  readonly onPrompt?: (
    request: GeckoPromptRequest,
    signal: AbortSignal,
  ) => Promise<GeckoPromptReply>;
  readonly onContextMenu?: (
    request: GeckoContextMenuRequest,
    actions: GeckoContextMenuActions,
  ) => void;
  readonly keyboardHandler?: (
    name: string,
    handler: (event: { readonly key: string }) => boolean | void,
  ) => () => void;
}

export type EngineSurfaceLocation =
  | {
      readonly kind: "yore";
      readonly url: string;
      readonly hostname: string;
      readonly path: string;
      readonly pubkey: string;
    }
  | { readonly kind: "file"; readonly url: string; readonly path: string }
  | { readonly kind: "http"; readonly url: string }
  | { readonly kind: "unknown"; readonly url: string };

export type EngineSurfaceLocationChange = "same" | "redirect" | "navigate" | "seed";

export interface EngineSurfaceState {
  readonly kind: EngineSurfaceKind;
  readonly parked: boolean;
  readonly controller?: EngineSurfaceController;
}

export interface EngineSurfaceLoad {
  readonly url: string;
  readonly pubkey?: string | null;
  readonly zone?: string;
}

export type EngineSurfaceAction =
  | { readonly type: "load"; readonly options: EngineSurfaceLoad }
  | { readonly type: "reload" }
  | { readonly type: "back" }
  | { readonly type: "forward" };
