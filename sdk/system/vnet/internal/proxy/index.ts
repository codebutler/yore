// index.ts — enable/disable proxy listeners on the ordinary lwIP TCP stack.

import { rebuildProxyTable, listProxyBindings, resetProxyRegistryForTests } from "./registry.ts";
import { dispatchProxyConnection, yore6ActiveConnections } from "./dispatch.ts";
import { registerService } from "../services.ts";
import type { ProxyBinding, ProxyManifest } from "./types.ts";
import { APPS } from "../../../apps.ts";
import { promiseFrom } from "../../../../std/promise.ts";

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
export { dispatchProxyConnection, yore6ActiveConnections } from "./dispatch.ts";
export {
  answerProxyDns,
  isProxyDnsName,
  looksLikeProxyZoneName,
  parseProxyDnsName,
  formatProxyNodeUrl,
  sanitizeDnsLabel,
} from "./dns.ts";
let enabled = false;
let serviceHandles: { unregister(): void }[] = [];

/**
 * Scan APPS for proxy: manifests and arm dispatch.
 * Safe to call on every vnet enable(); idempotent table rebuild.
 */
export function enableProxy(): Promise<void> {
  return promiseFrom(() => {
    try {
      rebuildProxyTable(APPS as Record<string, { proxy?: ProxyManifest }>);
      for (const handle of serviceHandles) handle.unregister();
      serviceHandles = listProxyBindings().map((binding) =>
        registerService({
          port: binding.port,
          label: `${binding.appId} ${binding.protocol}`,
          onConnection: (conn) => {
            dispatchProxyConnection(conn, binding);
          },
        }),
      );
      enabled = true;
    } catch (err) {
      console.warn("[vnet-yore6] enableProxy failed:", err);
      enabled = false;
    }
  });
}

export function disableProxy(): void {
  for (const handle of serviceHandles) handle.unregister();
  serviceHandles = [];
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
