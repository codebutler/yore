// Closed semantic contract for renderer-owned engine surfaces.

/** Which engine a surface runs: the DOOM, ClassiCube or Tux Racer game, or the Gecko web browser. */
export type EngineSurfaceKind = "doom" | "classicube" | "tuxracer" | "gecko";

/** A WAD file DOOM loads, given as its name and bytes. */
export interface DoomWad {
  /** The file's path, relative to the folder it was read from. */
  readonly path: string;
  /** The file's contents. */
  readonly bytes: Uint8Array;
}

/** How DOOM starts: the command-line arguments and the WAD files it loads. */
export interface DoomBootPolicy {
  /** Extra chocolate-doom arguments (`-server`, `-connect 1`…). */
  readonly extraArgs?: readonly string[];
  /** Load `userWads` in place of the shareware episode. */
  readonly useUserWads?: boolean;
  /** WAD files to load when `useUserWads` is on. */
  readonly userWads?: readonly DoomWad[];
}

/** The desktop services an engine needs and a program does not supply: the
 *  Gecko browser's disc, sockets and dialogs. The composition root installs
 *  them (sdk/gui/internal/engine-services.ts). */
export interface EngineSurfaceController {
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
  readonly saveUrl: (displayUrl: string, options?: { document?: boolean }) => void;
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

export interface GeckoSaveRequest {
  readonly name: string;
  readonly title?: string;
  readonly type?: string;
  readonly url?: string;
}

/** Destination authority stays in the host; the engine receives only a name. */
export interface GeckoSaveTarget {
  readonly name: string;
  write(data: Blob): Promise<void>;
  error(message: string): Promise<void>;
}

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
  readonly onSave?: (
    request: GeckoSaveRequest,
    signal: AbortSignal,
  ) => Promise<GeckoSaveTarget | null>;
  readonly onSaveError?: (message: string, signal: AbortSignal) => Promise<void>;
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

/**
 * Where an engine's page is: a YoreNet site (`yore`), a desktop file (`file`),
 * the web (`http`) or something else (`unknown`).
 *
 * @wren-value
 */
export type EngineSurfaceLocation =
  | {
      /** What kind of place it is: "yore", "file", "http" or "unknown". */
      readonly kind: "yore";
      /** The address as the desktop writes it. */
      readonly url: string;
      /** A YoreNet site's name. */
      readonly hostname: string;
      /** The path within the site, or the desktop file's path. */
      readonly path: string;
      /** A YoreNet site's owner. */
      readonly pubkey: string;
    }
  | { readonly kind: "file"; readonly url: string; readonly path: string }
  | { readonly kind: "http"; readonly url: string }
  | { readonly kind: "unknown"; readonly url: string };

/** How the engine got to a location: the same page, a redirect, a navigation, or the address it was given. */
export type EngineSurfaceLocationChange = "same" | "redirect" | "navigate" | "seed";

export interface EngineSurfaceState {
  readonly kind: EngineSurfaceKind;
  readonly parked: boolean;
  readonly controller?: EngineSurfaceController;
}

/** What an engine surface loads: an address, and for DOOM how it starts. */
export interface EngineSurfaceLoad {
  /** The address (`doom://sp`, `classicube://game`, `tuxracer://game`, or a page for Gecko). */
  readonly url: string;
  /** Gecko: the YoreNet site's owner, for a `yore://` address. */
  readonly pubkey?: string | null;
  /** Gecko: the proxy DNS zone to reach the site through (the first one by default). */
  readonly zone?: string;
  /** DOOM: its arguments and WAD files (none: the shareware episode, single player). */
  readonly doom?: DoomBootPolicy;
}

export type EngineSurfaceAction =
  | { readonly type: "load"; readonly options: EngineSurfaceLoad }
  | { readonly type: "reload" }
  | { readonly type: "back" }
  | { readonly type: "forward" };
