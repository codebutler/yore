// index.ts — enable/disable yore6 proxy (registry + status). Divert hooks live
// in wan.ts via tryHandleYore6Tcp; this module owns APPS scan + metrics.

import { rebuildProxyTable, listProxyBindings, resetProxyRegistryForTests } from "./registry.ts";
import { yore6ActiveConnections } from "./dispatch.ts";
import type { ProxyBinding, ProxyManifest } from "./types.ts";

export type { ProxyManifest, ProxyModule, ProxyConn, ProxyBinding } from "./types.ts";
export {
  rebuildProxyTable,
  listProxyBindings,
  loadProxy,
  getProxyBinding,
  listProxyDnsZones,
  bindingForDnsZone,
  resetProxyRegistryForTests,
} from "./registry.ts";
export { tryHandleYore6Tcp, yore6ActiveConnections } from "./dispatch.ts";
export {
  answerProxyDns,
  isProxyDnsName,
  looksLikeProxyZoneName,
  parseProxyDnsName,
  formatProxyNodeUrl,
  sanitizeDnsLabel,
  setRemoteVmNameResolver,
  type RemoteVmNameResolver,
} from "./dns.ts";
export { enableYore6Sink } from "./sink.ts";

let enabled = false;

/**
 * Scan APPS for proxy: manifests and arm dispatch.
 * Safe to call on every vnet enable(); idempotent table rebuild.
 */
export async function enableProxy(): Promise<void> {
  try {
    const { APPS } = await import("../../app-registry.ts");
    rebuildProxyTable(APPS as Record<string, { proxy?: ProxyManifest }>);
    enabled = true;
  } catch (err) {
    console.warn("[vnet-yore6] enableProxy failed:", err);
    enabled = false;
  }
}

export function disableProxy(): void {
  enabled = false;
}

export function isProxyEnabled(): boolean {
  return enabled;
}

export function proxyStatus(): {
  enabled: boolean;
  bindings: ProxyBinding[];
  activeConnections: number;
} {
  return {
    enabled,
    bindings: listProxyBindings(),
    activeConnections: yore6ActiveConnections(),
  };
}

/** Test-only. */
export function resetProxyForTests() {
  disableProxy();
  resetProxyRegistryForTests();
}
