// tun.ts — Tailscale L3 TUN controller bridging lwIP's tsTun, NAT/firewall,
// dynamic FIB routes, MagicDNS, and the off-thread Tailscale Go/WASM worker.
//
// Headless-testable: inject a fake `createClient` + fake `TailscaleTunDevice`
// (or a real tcpip.js stack) without any browser Worker.

import { readLocalStorage } from "../../../../platform/storage.ts";
import {
  createTailscaleWorkerClient,
  type TailscaleEngineCallbacks,
  type TailscaleEngineClient,
} from "../../../../platform/vendors/tailscale.ts";
import type { OwnNetwork } from "../own-side.ts";
import { openWayIn } from "../services.ts";
import { isTailscaleMagicDnsName, resolveTailscaleDns, type TailscaleDnsAnswer } from "./dns.ts";
import { TailscaleNat, type OpenPortCheck } from "./nat.ts";
import { computeTailscaleRoutes } from "./routes.ts";
import {
  clearTailscaleStateStore,
  loadTailscaleStateStore,
  writeTailscaleStateEntry,
} from "./state-store.ts";
import {
  TAILSCALE_CONTROL_URL,
  defaultTailscaleStatus,
  loadTailscalePrefs,
  normalizeTailscaleHostname,
  saveTailscalePrefs,
  type TailscaleBackendState,
  type TailscaleNetMap,
  type TailscalePhase,
  type TailscalePrefs,
  type TailscaleStatus,
} from "./types.ts";

export interface TailscaleTunDevice {
  readonly addresses: readonly string[];
  addAddress(cidr: string): Promise<void>;
  removeAddress(cidr: string): Promise<void>;
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
}

export interface TailscaleRouteHandle {
  dispose(): void;
}

export interface TailscaleControllerDeps {
  readonly tun: TailscaleTunDevice;
  readonly addRoute: (destination: string) => TailscaleRouteHandle;
  readonly ownNetwork: () => OwnNetwork;
  readonly openPort: OpenPortCheck;
  readonly onChange: () => void;
  readonly createClient?: (callbacks: TailscaleEngineCallbacks) => TailscaleEngineClient;
  readonly loadState?: () => Record<string, string>;
  readonly writeState?: (key: string, value: string) => void;
  readonly clearState?: () => void;
  readonly loadPrefs?: () => TailscalePrefs;
  readonly savePrefs?: (prefs: TailscalePrefs) => void;
  readonly now?: () => number;
}

export interface TailscaleConnectOptions {
  readonly hostname?: string;
  readonly authKey?: string;
  readonly persist?: boolean;
}

export interface TailscaleController {
  status(): TailscaleStatus;
  connect(options?: TailscaleConnectOptions): void;
  loginWithAuthKey(authKey: string): void;
  disconnect(options?: { persist?: boolean }): void;
  logout(): void;
  resolveDns(name: string, type: "A" | "AAAA"): TailscaleDnsAnswer | null;
  isMagicDnsName(name: string): boolean;
  isOwnTailscaleAddress(ip: string): boolean;
  dispose(): void;
}

function isValidBackendState(value: string): value is TailscaleBackendState {
  return (
    value === "NoState" ||
    value === "InUseOtherUser" ||
    value === "NeedsLogin" ||
    value === "NeedsMachineAuth" ||
    value === "Stopped" ||
    value === "Starting" ||
    value === "Running"
  );
}

function isTailscaleNetMap(value: unknown): value is TailscaleNetMap {
  if (!value || typeof value !== "object") return false;
  const nm = value as Record<string, unknown>;
  const self = nm.self as Record<string, unknown> | null | undefined;
  return (
    typeof nm.tailnetName === "string" &&
    typeof nm.magicDNSSuffix === "string" &&
    typeof self === "object" &&
    self !== null &&
    Array.isArray(self.addresses) &&
    Array.isArray(nm.peers)
  );
}

function debugEnabled(): boolean {
  try {
    return readLocalStorage("yore.vnet.tailscaleDebug") === "1";
  } catch {
    return false;
  }
}

export function createTailscaleController(deps: TailscaleControllerDeps): TailscaleController {
  const createClient = deps.createClient ?? createTailscaleWorkerClient;
  const loadState = deps.loadState ?? loadTailscaleStateStore;
  const writeState = deps.writeState ?? writeTailscaleStateEntry;
  const clearState = deps.clearState ?? clearTailscaleStateStore;
  const loadPrefs = deps.loadPrefs ?? loadTailscalePrefs;
  const savePrefs = deps.savePrefs ?? saveTailscalePrefs;

  const nat = new TailscaleNat({ now: deps.now });
  const arrivals = openWayIn("tailnet");
  const reader = deps.tun.readable.getReader();
  const writer = deps.tun.writable.getWriter();

  let disposed = false;
  let prefs = loadPrefs();
  let client: TailscaleEngineClient | null = null;
  let phase: TailscalePhase = "off";
  let backendState: TailscaleBackendState = "NoState";
  let netMap: TailscaleNetMap | null = null;
  let authUrl: string | null = null;
  let error: string | null = null;
  let loginTriggered = false;

  const installedAddrs = new Set<string>();
  const installedRoutes = new Map<string, TailscaleRouteHandle>();
  let applyChain: Promise<void> = Promise.resolve();

  const selfIp4 = (): string | null => netMap?.self.addresses.find((a) => !a.includes(":")) ?? null;
  const selfIp6 = (): string | null => netMap?.self.addresses.find((a) => a.includes(":")) ?? null;

  const emitChange = (): void => {
    if (!disposed) deps.onChange();
  };

  const enqueueNetApply = (task: () => Promise<void>): void => {
    applyChain = applyChain.then(task).catch(() => {});
  };

  const clearInstalledNet = (): void => {
    for (const handle of installedRoutes.values()) {
      try {
        handle.dispose();
      } catch {
        // ignore route teardown errors
      }
    }
    installedRoutes.clear();
    const toRemove = [...installedAddrs];
    installedAddrs.clear();
    if (toRemove.length > 0) {
      enqueueNetApply(async () => {
        for (const cidr of toRemove) {
          try {
            await deps.tun.removeAddress(cidr);
          } catch {
            // stack may already be tearing down
          }
        }
      });
    }
  };

  const syncNetConfig = (nextMap: TailscaleNetMap | null): void => {
    if (disposed) return;
    if (!nextMap) {
      nat.setSelfAddresses(null, null);
      clearInstalledNet();
      return;
    }

    const v4 = nextMap.self.addresses.find((a) => !a.includes(":")) ?? null;
    const v6 = nextMap.self.addresses.find((a) => a.includes(":")) ?? null;
    nat.setSelfAddresses(v4, v6);

    const desiredAddrs = new Set<string>();
    if (v4) desiredAddrs.add(`${v4}/32`);
    if (v6) desiredAddrs.add(`${v6}/128`);

    const desiredRoutes = new Set(computeTailscaleRoutes(nextMap, deps.ownNetwork()));

    // Remove obsolete routes synchronously.
    for (const [cidr, handle] of installedRoutes) {
      if (!desiredRoutes.has(cidr)) {
        try {
          handle.dispose();
        } catch {
          // ignore
        }
        installedRoutes.delete(cidr);
      }
    }

    // Add missing routes synchronously.
    for (const cidr of desiredRoutes) {
      if (!installedRoutes.has(cidr)) {
        try {
          installedRoutes.set(cidr, deps.addRoute(cidr));
        } catch {
          // ignore invalid/duplicate route
        }
      }
    }

    // Reconcile TUN interface addresses asynchronously in order.
    const toRemove = [...installedAddrs].filter((a) => !desiredAddrs.has(a));
    const toAdd = [...desiredAddrs].filter((a) => !installedAddrs.has(a));
    for (const a of toRemove) installedAddrs.delete(a);
    for (const a of toAdd) installedAddrs.add(a);

    if (toRemove.length > 0 || toAdd.length > 0) {
      enqueueNetApply(async () => {
        for (const cidr of toRemove) {
          if (disposed) return;
          try {
            await deps.tun.removeAddress(cidr);
          } catch {
            // ignore
          }
        }
        for (const cidr of toAdd) {
          if (disposed) return;
          try {
            await deps.tun.addAddress(cidr);
          } catch {
            // ignore
          }
        }
      });
    }
  };

  const isDisposed = (): boolean => disposed;
  const currentPhase = (): TailscalePhase => phase;
  const currentClient = (): TailscaleEngineClient | null => client;

  // Always drain the TUN readable stream while alive so queued packets never
  // pile up when Tailscale is off or reconnecting.
  void (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done || isDisposed()) break;
        const active = currentClient();
        if (!active || currentPhase() !== "running") continue;
        const out = nat.outbound(value);
        if (out) active.sendPacket(out);
      }
    } catch {
      // Interface teardown cancels the reader.
    }
  })();

  const stopSession = (): void => {
    const active = client;
    client = null;
    active?.stop();
    loginTriggered = false;
    backendState = "NoState";
    netMap = null;
    authUrl = null;
    error = null;
    phase = "off";
    syncNetConfig(null);
  };

  const connect = (options: TailscaleConnectOptions = {}): void => {
    if (disposed) return;
    const hostname =
      options.hostname !== undefined
        ? normalizeTailscaleHostname(options.hostname)
        : prefs.hostname;
    prefs = { enabled: true, hostname };
    if (options.persist !== false) savePrefs(prefs);

    stopSession();
    phase = "starting";
    error = null;
    emitChange();

    const activeClient = createClient({
      onPacket(packet) {
        if (disposed || client !== activeClient) return;
        const decision = nat.inbound(packet, deps.openPort);
        if (decision.action !== "deliver") return;
        if (decision.kind === "host-inbound") {
          arrivals.packet(decision.packet);
        }
        writer.write(new Uint8Array(decision.packet)).catch(() => {});
      },
      onState(rawState) {
        if (disposed || client !== activeClient) return;
        if (!isValidBackendState(rawState)) return;
        backendState = rawState;
        if (rawState === "Running") {
          phase = "running";
          authUrl = null;
          error = null;
          loginTriggered = false;
        } else if (rawState === "NeedsLogin" || rawState === "NeedsMachineAuth") {
          phase = "needs-login";
          if (rawState === "NeedsLogin" && !loginTriggered && !options.authKey) {
            loginTriggered = true;
            activeClient.login();
          }
        } else if (rawState === "Starting") {
          phase = "starting";
        } else if (rawState === "Stopped") {
          phase = "stopped";
        }
        emitChange();
      },
      onNetMap(rawNetMap) {
        if (disposed || client !== activeClient) return;
        if (!isTailscaleNetMap(rawNetMap)) return;
        netMap = rawNetMap;
        syncNetConfig(netMap);
        emitChange();
      },
      onBrowseToURL(url) {
        if (disposed || client !== activeClient) return;
        authUrl = url;
        if (phase !== "running") phase = "needs-login";
        emitChange();
      },
      onError(message) {
        if (disposed || client !== activeClient) return;
        error = message;
        if (phase !== "running") phase = "error";
        emitChange();
      },
      onStateStoreWrite(key, value) {
        if (disposed || client !== activeClient) return;
        writeState(key, value);
      },
      onLog(message) {
        if (debugEnabled()) console.log("[tailscale]", message);
      },
    });
    client = activeClient;

    activeClient.start({
      controlURL: TAILSCALE_CONTROL_URL,
      hostname: prefs.hostname,
      authKey: options.authKey?.trim() || undefined,
      debug: debugEnabled(),
      initialState: loadState(),
    });
  };

  const loginWithAuthKey = (authKey: string): void => {
    if (disposed) return;
    const trimmed = authKey.trim();
    if (!trimmed) return;
    if (!client) {
      connect({ authKey: trimmed });
      return;
    }
    error = null;
    phase = "starting";
    authUrl = null;
    loginTriggered = true;
    emitChange();
    client.loginWithAuthKey(trimmed);
  };

  const disconnect = (options: { persist?: boolean } = {}): void => {
    if (disposed) return;
    prefs = { ...prefs, enabled: false };
    if (options.persist !== false) savePrefs(prefs);
    stopSession();
    emitChange();
  };

  const logout = (): void => {
    if (disposed) return;
    const active = client;
    if (active) {
      try {
        active.logout();
      } catch {
        // ignore
      }
    }
    clearState();
    prefs = { ...prefs, enabled: false };
    savePrefs(prefs);
    stopSession();
    emitChange();
  };

  const status = (): TailscaleStatus => {
    const base = defaultTailscaleStatus(prefs);
    return {
      ...base,
      enabled: prefs.enabled,
      phase,
      backendState,
      hostname: prefs.hostname,
      tailnetName: netMap?.tailnetName || null,
      magicDNSSuffix: netMap?.magicDNSSuffix || null,
      magicDNSEnabled: Boolean(netMap?.magicDNSEnabled),
      ipv4: selfIp4(),
      ipv6: selfIp6(),
      dnsName: netMap?.self.name || null,
      authUrl,
      error,
      peers: netMap ? [...netMap.peers] : [],
      routes: [...installedRoutes.keys()],
    };
  };

  // Auto-start if the user left Tailscale enabled before reload.
  if (prefs.enabled) {
    connect({ persist: false });
  }

  return {
    status,
    connect,
    loginWithAuthKey,
    disconnect,
    logout,
    resolveDns(name, type) {
      if (phase !== "running") return null;
      return resolveTailscaleDns(name, type, netMap);
    },
    isMagicDnsName(name) {
      if (phase !== "running") return false;
      return isTailscaleMagicDnsName(name, netMap);
    },
    isOwnTailscaleAddress(ip) {
      const normalized = ip.trim().toLowerCase();
      const v4 = selfIp4();
      const v6 = selfIp6();
      return (
        (v4 !== null && normalized === v4.toLowerCase()) ||
        (v6 !== null && normalized === v6.toLowerCase())
      );
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      stopSession();
      arrivals.close();
      reader.cancel().catch(() => {});
      writer.close().catch(() => {});
    },
  };
}
