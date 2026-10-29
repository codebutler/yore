// The Gecko session's worker protocol: plain values between the page side
// (sdk/lib/gecko/session.ts) and the engine worker (gecko-worker.ts).

/** Starts the engine. Frame ports ride along under WORKER_FRAME_PORTS. */
export interface GeckoBoot {
  readonly type: "boot";
  readonly canvas: unknown;
  readonly width: number;
  readonly height: number;
  readonly displayPaced: boolean;
  /** gecko.js and the engine wasm, read from the installed disc. */
  readonly js: Blob;
  readonly wasm: Blob;
  readonly compressed: boolean;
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

export type GeckoCommandOp = "load" | "eval" | "save" | "theme" | "resize" | "first-paint";

/** Something the engine reported. */
export type GeckoEvent =
  | { readonly name: "location"; readonly href: string }
  | { readonly name: "console"; readonly level: "log" | "error"; readonly text: string }
  | { readonly name: "context-menu"; readonly info: unknown }
  | { readonly name: "new-window"; readonly url: string }
  | { readonly name: "cursor"; readonly cursor: string };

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
