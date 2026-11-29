/** Structured-clone protocol shared by the WASI/ash workers and their owners. */
export interface WasiWorkerStart {
  module: WebAssembly.Module;
  sab: SharedArrayBuffer;
  argv: string[];
  env?: Record<string, string>;
  cwd?: string;
  tty?: boolean;
  stdinIsTty?: boolean;
  hasTerminal?: boolean;
  caBundle?: Uint8Array;
  commands?: WasiCommandImage[];
}

export interface WasiCommandImage {
  name: string;
  module: WebAssembly.Module;
  argv0: string;
  multicall?: boolean;
  defaults?: Record<string, string>;
  caBundle?: Uint8Array;
}

export interface AshWorkerStart extends Omit<WasiWorkerStart, "commands"> {
  commands?: string[];
  forkBlock?: Uint8Array;
  blockingStdout?: boolean;
}

export type WasiWorkerMessage =
  | { t: "go" }
  | { t: "out" | "err"; b: Uint8Array }
  | { t: "exit"; code: number };

/** Keep foreign thrown values useful in terminal diagnostics, including plain objects. */
export function workerFaultText(reason: unknown): string {
  if (reason !== null && (typeof reason === "object" || typeof reason === "function")) {
    const stack: unknown = "stack" in reason ? reason.stack : undefined;
    if (stack !== null && stack !== undefined) return diagnosticString(stack);
    const message: unknown = "message" in reason ? reason.message : undefined;
    if (message !== null && message !== undefined) return diagnosticString(message);
  }
  return String(reason);
}

// Diagnostic coercion intentionally accepts foreign objects and their toString hooks.
function diagnosticString(value: unknown): string {
  return String(value);
}

/** An ErrorEvent may carry an arbitrary thrown value, not just an Error. */
export function workerEventDetail(event: ErrorEvent, fallback: string): string {
  const error: unknown = event.error;
  const message: unknown =
    error !== null &&
    (typeof error === "object" || typeof error === "function") &&
    "message" in error
      ? error.message
      : undefined;
  return diagnosticString(event.message || message || fallback);
}
