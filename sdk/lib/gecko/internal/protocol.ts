// The Gecko session's worker protocol: plain values between the page side
// (sdk/lib/gecko/session.ts) and the engine worker (gecko-worker.ts).

export type GeckoImeClauseType =
  | "caret"
  | "raw"
  | "selected-raw"
  | "converted"
  | "selected-converted";

export interface GeckoImeClause {
  /** UTF-16 code unit start offset within the composition string. */
  readonly start: number;
  /** UTF-16 code unit end offset within the composition string. */
  readonly end: number;
  readonly type: GeckoImeClauseType;
}

export interface GeckoImeUpdateOptions {
  /** Underline/selection clause ranges in UTF-16 code unit offsets. */
  readonly clauses?: readonly GeckoImeClause[];
  /** Optional caret position in UTF-16 code units within the preedit string. */
  readonly caret?: number;
}

/** Bounding rect of the active caret or composition text in CSS logical px. */
export interface GeckoImeCaretRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export type GeckoImeEditable = "none" | "text" | "password";

/** IME editable/composition state and candidate-window anchor rect (CSS px). */
export interface GeckoImeState {
  readonly editable: boolean;
  readonly editableKind: GeckoImeEditable;
  readonly composing: boolean;
  readonly rect: GeckoImeCaretRect | null;
  /** Set when Gecko requests the host IME to commit or cancel an active composition. */
  readonly request?: "commit" | "cancel";
}

/** Engine capabilities feature-detected from the loaded vendored Gecko module. */
export interface GeckoCapabilities {
  /** Engine supports HiDPI DPR (`setDevicePixelRatio` / 3-arg `resize(w, h, dpr)`). */
  readonly dpr: boolean;
  /** Engine supports inline `OP_IME` composition (`imeStart` / `imeUpdate` / `imeCommit`). */
  readonly ime: boolean;
}

/** Starts the engine. Frame ports ride along under WORKER_FRAME_PORTS. */
export interface GeckoBoot {
  readonly type: "boot";
  readonly canvas: unknown;
  /** CSS logical viewport width. */
  readonly width: number;
  /** CSS logical viewport height. */
  readonly height: number;
  /** Clamped host device pixel ratio ([0.5, 4.0]; defaults to 1 on legacy engines). */
  readonly dpr?: number;
  readonly displayPaced: boolean;
  /** Matching vendored engine wasm; the glue is statically imported. */
  readonly wasm: Blob;
  readonly data: Blob;
  readonly env: Record<string, string>;
  /** The popup overlay (GPU mode draws popups here, above the page). */
  readonly overlay?: unknown;
  /** Render in software even where the GPU path could run. */
  readonly software: boolean;
  /** Log the WebGL calls the native binding does not answer (bring-up). */
  readonly glTrace: boolean;
  /** Keep the profile in the worker's own storage (OPFS) or the desktop's
   *  files (over the session's port) where a worker has no OPFS. */
  readonly profile: "opfs" | "host";
  readonly debug: boolean;
  /** Trace pthread starts and deaths. */
  readonly threadDebug: boolean;
  /** Capture extended stacks and wasm constructor activity (intrusive). */
  readonly threadFullDebug: boolean;
}

/** A request the page answers. */
export interface GeckoCall {
  readonly type: "call";
  readonly id: number;
  readonly method: GeckoCallMethod;
  readonly args: readonly unknown[];
}

export type GeckoCallMethod =
  | "clipboard-read"
  | "clipboard-write"
  | "connect"
  | "prompt"
  | "picker"
  | "picker-read"
  | "picker-close"
  | "save"
  | "save-write"
  | "save-error"
  | "profile";

/** An engine command the worker answers. */
export interface GeckoCommand {
  readonly type: "cmd";
  readonly id: number;
  readonly op: GeckoCommandOp;
  readonly args: readonly unknown[];
}

export type GeckoCommandOp =
  | "load"
  | "eval"
  | "save"
  | "theme"
  | "resize"
  | "dpr"
  | "ime-query"
  | "first-paint";

/** An inline IME composition message from the host Canvas to the Gecko worker. */
export type GeckoImeMessage =
  | { readonly type: "ime"; readonly action: "start" }
  | {
      readonly type: "ime";
      readonly action: "update";
      readonly text: string;
      readonly options?: GeckoImeUpdateOptions;
    }
  | { readonly type: "ime"; readonly action: "commit"; readonly text?: string }
  | { readonly type: "ime"; readonly action: "commit-as-is" }
  | { readonly type: "ime"; readonly action: "cancel" };

/** Something the engine reported. */
export type GeckoEvent =
  | { readonly name: "location"; readonly href: string }
  | { readonly name: "console"; readonly level: "log" | "error"; readonly text: string }
  | { readonly name: "context-menu"; readonly info: unknown }
  | { readonly name: "new-window"; readonly url: string }
  | { readonly name: "cursor"; readonly cursor: string }
  | { readonly name: "ime-state"; readonly state: GeckoImeState };

/** The live L3 scope catalogue (interface name to index), pushed by the page
 *  as it changes: the engine looks indexes up synchronously. */
export interface GeckoScopes {
  readonly type: "scopes";
  readonly scopes: readonly { readonly name: string; readonly index: number }[];
}

/** A picker file's bytes, read on request (the page keeps the source). */
export interface GeckoRemoteSource {
  readonly remote: number;
  readonly size: number;
}

/** Messages produced by the owned session host. Engine values stay unknown. */
export type GeckoWorkerMessage =
  | GeckoBoot
  | GeckoCommand
  | GeckoScopes
  | GeckoImeMessage
  | {
      readonly type: "reply";
      readonly id: number;
      readonly error?: string;
      readonly value?: unknown;
    }
  | { readonly type: "sock"; readonly sid: number; readonly op: "data"; readonly bytes: Uint8Array }
  | { readonly type: "sock"; readonly sid: number; readonly op: "close"; readonly error?: boolean }
  | ({ readonly type: "input" } & Readonly<Record<string, unknown>>)
  | { readonly type: "frame-due" }
  | { readonly type: "park"; readonly parked: boolean }
  | { readonly type: "quit" };

/** Messages produced by the owned Gecko worker and its audio/frame hosts. */
export type GeckoSessionMessage =
  | GeckoCall
  | { readonly type: "quit-done" | "frame" | "overlay-frame" }
  | {
      readonly type: "ready";
      readonly themeAssetBase: string | null;
      readonly capabilities?: GeckoCapabilities;
    }
  | { readonly type: "fatal" | "log" | "thread-log"; readonly text: string }
  | { readonly type: "event"; readonly event: GeckoEvent }
  | {
      readonly type: "done";
      readonly id: number;
      readonly error?: string;
      readonly value?: unknown;
    }
  | { readonly type: "abort"; readonly id: number }
  | { readonly type: "sock"; readonly sid: number; readonly op: "send"; readonly bytes: Uint8Array }
  | { readonly type: "sock"; readonly sid: number; readonly op: "close" }
  | ({ readonly type: "audio-resume" | "audio-close" | "audio-node" | "audio-port" } & Readonly<
      Record<string, unknown>
    >);
