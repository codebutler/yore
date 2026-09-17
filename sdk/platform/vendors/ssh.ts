// Platform-owned loading seam for the vendored Go SSH engines.
//
// wasm_exec.js and the generated Go exports are classic browser globals. Keep
// that native realization here; callers exchange only closed byte-stream and
// terminal capabilities with this module.

import { loadRuntimeBundle } from "./runtime-bundle.ts";

export interface SshClientDialOptions {
  readonly user: string;
  readonly password: string;
  readonly cols: number;
  readonly rows: number;
  readonly read: () => Promise<Uint8Array | null>;
  readonly write: (bytes: Uint8Array) => void;
  readonly close: () => void;
  readonly onData: (bytes: Uint8Array) => void;
  readonly onClose: () => void;
  readonly stdinRead: () => Promise<Uint8Array | null>;
}

export interface SshClientEngine {
  dial(options: SshClientDialOptions): Promise<void>;
}

export interface SshServerSession {
  readonly cols: number;
  readonly rows: number;
  write(bytes: Uint8Array): void;
  onData(callback: (bytes: Uint8Array) => void): void;
  onResize(callback: (cols: number, rows: number) => void): void;
  close(): void;
}

export interface SshServerOptions {
  readonly hostKeyPem: string;
  readonly password: string;
  readonly read: () => Promise<Uint8Array | null>;
  readonly write: (bytes: Uint8Array) => void;
  readonly close: () => void;
  readonly onShell: (session: SshServerSession) => void;
}

export interface SshServerEngine {
  serve(options: SshServerOptions): Promise<void>;
  generateHostKey(): { readonly pem?: string; readonly error?: string };
}

let clientPromise: Promise<SshClientEngine> | null = null;
let serverPromise: Promise<SshServerEngine> | null = null;

interface GoRuntime {
  readonly importObject: WebAssembly.Imports;
  run(instance: WebAssembly.Instance): Promise<void> | void;
}

interface GoRuntimeConstructor {
  new (): GoRuntime;
}

declare global {
  var Go: GoRuntimeConstructor | undefined;
  var __cbSshClient: SshClientEngine | undefined;
  var __cbSshServer: SshServerEngine | undefined;
}

async function loadGoEngine<T>(
  readEngine: () => T | undefined,
  exportName: string,
  execPath: string,
  wasmPath: string,
  pollMs: number,
): Promise<T> {
  const existing = readEngine();
  if (existing) return existing;

  await loadRuntimeBundle(new URL(execPath, import.meta.url).href);

  const Go = globalThis.Go;
  if (!Go) throw new Error("ssh: Go runtime missing");
  const go = new Go();
  const wasmUrl = new URL(wasmPath, import.meta.url);
  const result = await WebAssembly.instantiateStreaming(fetch(wasmUrl.href), go.importObject);
  void go.run(result.instance);
  for (let i = 0; i < 50 && !readEngine(); i++) {
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  const engine = readEngine();
  if (!engine) throw new Error("ssh: engine did not export " + exportName);
  return engine;
}

export function loadSshClient(): Promise<SshClientEngine> {
  if (!clientPromise) {
    clientPromise = loadGoEngine<SshClientEngine>(
      () => globalThis.__cbSshClient,
      "__cbSshClient",
      "../../../vendor/ssh-client/wasm_exec.js",
      "../../../vendor/ssh-client/ssh-client.wasm",
      20,
    );
  }
  return clientPromise;
}

export function loadSshServer(): Promise<SshServerEngine> {
  if (!serverPromise) {
    serverPromise = loadGoEngine<SshServerEngine>(
      () => globalThis.__cbSshServer,
      "__cbSshServer",
      "../../../vendor/ssh-server/wasm_exec.js",
      "../../../vendor/ssh-server/ssh-server.wasm",
      10,
    );
  }
  return serverPromise;
}
