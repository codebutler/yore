// Services supplied by the desktop composition root to the Gecko adapter.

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
  | { readonly kind: "folder-confirm"; readonly name: string }
  | {
      readonly kind: "file";
      readonly title?: string;
      readonly multiple: boolean;
      readonly directory?: boolean;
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
  | { readonly confirmed: true }
  | { readonly value: string }
  | {
      readonly files: readonly {
        readonly name: string;
        readonly type: string;
        readonly lastModified: number;
        readonly source: Blob | GeckoPickerReadSource;
      }[];
    }
  | {
      readonly directory: {
        readonly name: string;
        readonly files: readonly {
          readonly path: string;
          readonly source: Blob | GeckoPickerReadSource;
        }[];
      };
    };

/** A mounted file source may read ranges without materializing its payload. */
export interface GeckoPickerReadSource {
  readonly size: number;
  read(offset: number, length: number): Promise<Uint8Array>;
  close(): Promise<void>;
}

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
  readonly connect: (host: string, port: number, scopeIndex?: number) => Promise<GeckoSocket>;
  /** Resolve the live host L3 scope catalogue after loading vnet lazily. */
  readonly scopeCatalog?: () => Promise<(name: string) => number>;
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
    handler: (event: { readonly key: string }) => boolean | undefined,
  ) => () => void;
}
