// Dedicated module Worker hosting the Go/WASM Tailscale engine
// (vendor/tailscale/tailscale.wasm.gz).
//
// Keeps WireGuard encryption, Noise control-plane handshakes, and DERP
// WebSocket framing completely off the main thread. Raw IP packets cross the
// worker boundary as transferred ArrayBuffers.

import "../../../vendor/tailscale/wasm_exec.js";

interface GoRuntime {
  readonly importObject: WebAssembly.Imports;
  run(instance: WebAssembly.Instance): Promise<void> | void;
}

interface GoRuntimeConstructor {
  new (): GoRuntime;
}

interface TailscaleWasmHandle {
  start(): void;
  sendPacket(bytes: Uint8Array): void;
  login(): void;
  loginWithAuthKey(authKey: string): void;
  logout(): void;
  stop(): void;
}

interface TailscaleWasmApi {
  create(config: {
    controlURL: string;
    hostname: string;
    authKey?: string;
    debug?: boolean;
    stateStorage: {
      get(key: string): string | null;
      set(key: string, value: string): void;
    };
    onPacket(packet: Uint8Array): void;
    onState(state: string): void;
    onNetMap(json: string): void;
    onBrowseToURL(url: string): void;
    onError(message: string): void;
    onLog(message: string): void;
  }): Promise<TailscaleWasmHandle>;
}

interface WorkerScope {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  onmessage: ((event: MessageEvent<WorkerCommand>) => void) | null;
}

type WorkerCommand =
  | {
      type: "start";
      controlURL: string;
      hostname: string;
      authKey?: string;
      debug?: boolean;
      initialState: Record<string, string>;
    }
  | { type: "packet"; data: ArrayBuffer }
  | { type: "login" }
  | { type: "login-auth-key"; authKey: string }
  | { type: "logout" }
  | { type: "stop" };

declare global {
  var Go: GoRuntimeConstructor | undefined;
  var __yoreTailscale: TailscaleWasmApi | undefined;
}

const scope = self as unknown as WorkerScope;

let apiPromise: Promise<TailscaleWasmApi> | null = null;
let activeHandle: TailscaleWasmHandle | null = null;

async function ensureApi(): Promise<TailscaleWasmApi> {
  if (apiPromise) return apiPromise;
  apiPromise = (async () => {
    const GoCtor = globalThis.Go;
    if (!GoCtor) throw new Error("Tailscale Go runtime missing");
    const go = new GoCtor();
    const wasmGzUrl = new URL("../../../vendor/tailscale/tailscale.wasm.gz", import.meta.url);
    const response = await fetch(wasmGzUrl.href);
    if (!response.ok || !response.body) {
      throw new Error(`Failed to fetch Tailscale engine (HTTP ${String(response.status)})`);
    }
    const decompressed = response.body.pipeThrough(new DecompressionStream("gzip"));
    const wasmBytes = await new Response(decompressed).arrayBuffer();
    const { instance } = await WebAssembly.instantiate(wasmBytes, go.importObject);
    void go.run(instance);

    for (let i = 0; i < 100 && !globalThis.__yoreTailscale; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    if (!globalThis.__yoreTailscale) {
      throw new Error("Tailscale engine did not initialize");
    }
    return globalThis.__yoreTailscale;
  })();
  return apiPromise;
}

scope.onmessage = (event: MessageEvent<WorkerCommand>) => {
  const msg = event.data;

  if (msg.type === "packet") {
    activeHandle?.sendPacket(new Uint8Array(msg.data));
    return;
  }

  if (msg.type === "login") {
    activeHandle?.login();
    return;
  }

  if (msg.type === "login-auth-key") {
    activeHandle?.loginWithAuthKey(msg.authKey);
    return;
  }

  if (msg.type === "logout") {
    activeHandle?.logout();
    return;
  }

  if (msg.type === "stop") {
    activeHandle?.stop();
    activeHandle = null;
    return;
  }

  void (async () => {
    try {
      activeHandle?.stop();
      activeHandle = null;
      const api = await ensureApi();
      const store = new Map<string, string>(Object.entries(msg.initialState));
      const handle = await api.create({
        controlURL: msg.controlURL,
        hostname: msg.hostname,
        authKey: msg.authKey,
        debug: msg.debug,
        stateStorage: {
          get(key) {
            return store.get(key) ?? null;
          },
          set(key, value) {
            store.set(key, value);
            scope.postMessage({ type: "state-store", key, value });
          },
        },
        onPacket(packet) {
          const copy = new Uint8Array(packet);
          scope.postMessage({ type: "packet", data: copy.buffer }, [copy.buffer]);
        },
        onState(state) {
          scope.postMessage({ type: "state", state });
        },
        onNetMap(json) {
          try {
            scope.postMessage({ type: "netmap", netMap: JSON.parse(json) as unknown });
          } catch {
            // ignore malformed netmap JSON
          }
        },
        onBrowseToURL(url) {
          scope.postMessage({ type: "browse", url });
        },
        onError(message) {
          scope.postMessage({ type: "error", message });
        },
        onLog(message) {
          scope.postMessage({ type: "log", message });
        },
      });
      activeHandle = handle;
      handle.start();
    } catch (err) {
      scope.postMessage({
        type: "error",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  })();
};

scope.postMessage({ type: "ready" });
