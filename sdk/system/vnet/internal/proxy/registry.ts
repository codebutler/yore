// registry.ts — scan APPS manifests for proxy: bindings; lazy-load modules.
// Inject APPS in tests — no hard dependency on the real registry graph at
// module load beyond the type of the table rebuild input.

import type { ProxyBinding, ProxyManifest, ProxyModule } from "./types.ts";

export interface ProxyAppEntry {
  proxy?: ProxyManifest;
}

export type ProxyAppTable = Record<string, ProxyAppEntry | undefined>;

function proxyForEntry(entry: ProxyAppEntry | undefined): ProxyManifest | undefined {
  return entry?.proxy;
}

export class ProxyPortConflictError extends Error {
  constructor(
    public readonly port: number,
    public readonly a: string,
    public readonly b: string,
  ) {
    super(`yore6 proxy: port ${String(port)} claimed by both "${a}" and "${b}"`);
    this.name = "ProxyPortConflictError";
  }
}

/** port → binding */
let table: Map<number, ProxyBinding> = new Map();
/** appId → cached module promise */
const moduleCache = new Map<string, Promise<ProxyModule>>();

/**
 * Rebuild the port→plugin table from an APPS-like map.
 * Throws ProxyPortConflictError on duplicate ports.
 */
export function rebuildProxyTable(apps: ProxyAppTable): Map<number, ProxyBinding> {
  const next = new Map<number, ProxyBinding>();
  for (const [appId, entry] of Object.entries(apps)) {
    const proxy = proxyForEntry(entry);
    if (!proxy) continue;
    if (!proxy.identity || typeof proxy.module !== "function") {
      throw new Error(`yore6 proxy: app "${appId}" has incomplete proxy manifest`);
    }
    for (const listen of proxy.listen) {
      const port = listen.port;
      if (!Number.isInteger(port) || port <= 0 || port > 65535) {
        throw new Error(`yore6 proxy: app "${appId}" has invalid port ${String(port)}`);
      }
      const prev = next.get(port);
      if (prev) throw new ProxyPortConflictError(port, prev.appId, appId);
      next.set(port, {
        appId,
        identity: proxy.identity,
        port,
        protocol: listen.protocol || "tcp",
        dnsZone: proxy.dns?.zone,
        thunk: proxy.module,
      });
    }
  }
  table = next;
  moduleCache.clear();
  return table;
}

export function getProxyTable(): Map<number, ProxyBinding> {
  return table;
}

export function getProxyBinding(port: number): ProxyBinding | undefined {
  return table.get(port);
}

export function listProxyBindings(): ProxyBinding[] {
  return [...table.values()].sort((a, b) => a.port - b.port);
}

/** DNS zones contributed by plugins (unique). */
export function listProxyDnsZones(): string[] {
  const zones = new Set<string>();
  for (const b of table.values()) {
    if (b.dnsZone) zones.add(b.dnsZone.toLowerCase());
  }
  return [...zones];
}

/** Binding that owns a DNS zone (first wins if duplicates). */
export function bindingForDnsZone(zone: string): ProxyBinding | undefined {
  const want = zone.toLowerCase();
  for (const b of table.values()) {
    if (b.dnsZone && b.dnsZone.toLowerCase() === want) return b;
  }
  return undefined;
}

/** Lazy-load + cache a plugin module by app id. */
export function loadProxy(appId: string): Promise<ProxyModule> {
  if (!moduleCache.has(appId)) {
    const binding = [...table.values()].find((b) => b.appId === appId);
    if (!binding) {
      return Promise.reject(new Error(`yore6 proxy: no binding for "${appId}"`));
    }
    moduleCache.set(
      appId,
      Promise.resolve(binding.thunk()).then((module: unknown) => {
        if (!isProxyModule(module)) {
          throw new Error(`yore6 proxy: module for "${appId}" missing handleConnection`);
        }
        return module;
      }),
    );
  }
  return (
    moduleCache.get(appId) ??
    Promise.reject(new Error(`yore6 proxy: missing cached module for "${appId}"`))
  );
}

function isProxyModule(value: unknown): value is ProxyModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "handleConnection" in value &&
    typeof value.handleConnection === "function"
  );
}

/** Test helper — drop cached modules + table. */
export function resetProxyRegistryForTests() {
  table = new Map();
  moduleCache.clear();
}
