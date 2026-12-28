// Platform-owned worker host for the Go/WASM Tailscale engine.
//
// Keeps Worker creation, Transferable framing, and COOP/COEP module-worker
// shimming below sdk/platform/ so sdk/system/vnet/internal/tailscale/ stays
// pure and headless-testable with a fake engine.

import { createBrowserModuleWorker } from "../browser-module-worker.ts";

export interface TailscaleEngineCallbacks {
  readonly onPacket: (packet: Uint8Array) => void;
  readonly onState: (state: string) => void;
  readonly onNetMap: (netMap: unknown) => void;
  readonly onBrowseToURL: (url: string) => void;
  readonly onError: (message: string) => void;
  readonly onStateStoreWrite: (key: string, value: string) => void;
  readonly onLog?: (message: string) => void;
}

export interface TailscaleEngineStartOptions {
  readonly controlURL: string;
  readonly hostname: string;
  readonly authKey?: string;
  readonly debug?: boolean;
  readonly initialState: Record<string, string>;
}

export interface TailscaleEngineClient {
  start(options: TailscaleEngineStartOptions): void;
  sendPacket(packet: Uint8Array): void;
  login(): void;
  loginWithAuthKey(authKey: string): void;
  logout(): void;
  stop(): void;
}

type WorkerEvent =
  | { type: "ready" }
  | { type: "packet"; data: ArrayBuffer }
  | { type: "state"; state: string }
  | { type: "netmap"; netMap: unknown }
  | { type: "browse"; url: string }
  | { type: "error"; message: string }
  | { type: "state-store"; key: string; value: string }
  | { type: "log"; message: string };

/**
 * Spawn a dedicated Tailscale worker client. Lazy-spawned only when the user
 * enables Tailscale, and terminated cleanly on stop() or worker crash.
 */
export function createTailscaleWorkerClient(
  callbacks: TailscaleEngineCallbacks,
): TailscaleEngineClient {
  let worker: Worker | null = null;
  let ready = false;
  let pendingStart: TailscaleEngineStartOptions | null = null;

  const ensureWorker = (): Worker => {
    if (worker) return worker;
    ready = false;
    const url = new URL("./tailscale-worker.ts", import.meta.url);
    const w = createBrowserModuleWorker(url);
    w.onmessage = (event: MessageEvent<WorkerEvent>) => {
      const msg = event.data;
      switch (msg.type) {
        case "ready":
          ready = true;
          if (pendingStart) {
            const opts = pendingStart;
            pendingStart = null;
            w.postMessage({ type: "start", ...opts });
          }
          break;
        case "packet":
          callbacks.onPacket(new Uint8Array(msg.data));
          break;
        case "state":
          callbacks.onState(msg.state);
          break;
        case "netmap":
          callbacks.onNetMap(msg.netMap);
          break;
        case "browse":
          callbacks.onBrowseToURL(msg.url);
          break;
        case "error":
          callbacks.onError(msg.message);
          break;
        case "state-store":
          callbacks.onStateStoreWrite(msg.key, msg.value);
          break;
        case "log":
          callbacks.onLog?.(msg.message);
          break;
      }
    };
    w.onerror = (event: ErrorEvent) => {
      const message = event.message || "Tailscale worker crashed";
      terminateWorker();
      callbacks.onError(message);
    };
    worker = w;
    return w;
  };

  const terminateWorker = (): void => {
    ready = false;
    pendingStart = null;
    if (!worker) return;
    const w = worker;
    worker = null;
    w.onmessage = null;
    w.onerror = null;
    w.terminate();
  };

  return {
    start(options) {
      const w = ensureWorker();
      if (ready) {
        w.postMessage({ type: "start", ...options });
      } else {
        pendingStart = options;
      }
    },
    sendPacket(packet) {
      if (!worker || !ready) return;
      const copy = new Uint8Array(packet);
      worker.postMessage({ type: "packet", data: copy.buffer }, [copy.buffer]);
    },
    login() {
      if (!worker || !ready) return;
      worker.postMessage({ type: "login" });
    },
    loginWithAuthKey(authKey) {
      if (!worker || !ready) return;
      worker.postMessage({ type: "login-auth-key", authKey });
    },
    logout() {
      if (!worker || !ready) return;
      worker.postMessage({ type: "logout" });
    },
    stop() {
      if (worker && ready) {
        try {
          worker.postMessage({ type: "stop" });
        } catch {
          // ignore post failure during teardown
        }
      }
      terminateWorker();
    },
  };
}
