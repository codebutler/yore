// registry.ts — scan APPS manifests (and the system services' own
// declarations, system-proxies.ts) for proxy: bindings; lazy-load modules.
// Inject both in tests — no hard dependency on the real registry graph at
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
/** owner → cached module promise */
const moduleCache = new Map<string, Promise<ProxyModule>>();

/**
 * Rebuild the port→plugin table from an APPS-like map and the proxies the
 * system services declare themselves (keyed by service id, e.g. "yorepost").
 * Throws ProxyPortConflictError on duplicate ports, and on an owner id that
 * is both an app and a system service.
 */
export function rebuildProxyTable(
  apps: ProxyAppTable,
  system: Readonly<Record<string, ProxyManifest>> = {},
): Map<number, ProxyBinding> {
  const next = new Map<number, ProxyBinding>();
  const owners: [string, ProxyManifest | undefined][] = [
    ...Object.entries(system),
    ...Object.entries(apps).map(([id, entry]): [string, ProxyManifest | undefined] => {
      if (id in system) throw new Error(`yore6 proxy: "${id}" is both an app and a system service`);
      return [id, proxyForEntry(entry)];
    }),
  ];
  for (const [owner, proxy] of owners) {
    if (!proxy) continue;
    if (!proxy.identity || typeof proxy.module !== "function") {
      throw new Error(`yore6 proxy: "${owner}" has incomplete proxy manifest`);
    }
    for (const listen of proxy.listen) {
      const port = listen.port;
      if (!Number.isInteger(port) || port <= 0 || port > 65535) {
        throw new Error(`yore6 proxy: "${owner}" has invalid port ${String(port)}`);
      }
      const prev = next.get(port);
      if (prev) throw new ProxyPortConflictError(port, prev.owner, owner);
      next.set(port, {
        owner,
        identity: proxy.identity,
        port,
        protocol: listen.protocol || "tcp",
        neighbors: listen.neighbors === true,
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

/** Lazy-load + cache a plugin module by its owner (app or system service id). */
export function loadProxy(owner: string): Promise<ProxyModule> {
  if (!moduleCache.has(owner)) {
    const binding = [...table.values()].find((b) => b.owner === owner);
    if (!binding) {
      return Promise.reject(new Error(`yore6 proxy: no binding for "${owner}"`));
    }
    moduleCache.set(
      owner,
      Promise.resolve(binding.thunk()).then((module: unknown) => {
        if (!isProxyModule(module)) {
          throw new Error(`yore6 proxy: module for "${owner}" missing handleConnection`);
        }
        return module;
      }),
    );
  }
  return (
    moduleCache.get(owner) ??
    Promise.reject(new Error(`yore6 proxy: missing cached module for "${owner}"`))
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
