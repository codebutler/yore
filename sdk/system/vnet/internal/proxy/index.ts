// index.ts — enable/disable proxy listeners on the ordinary lwIP TCP stack.

import { rebuildProxyTable, listProxyBindings, resetProxyRegistryForTests } from "./registry.ts";
import { dispatchProxyConnection, yore6ActiveConnections } from "./dispatch.ts";
import { registerService } from "../services.ts";
import type { ProxyBinding, ProxyManifest } from "./types.ts";
import { APPS } from "../../../apps.ts";
import { SYSTEM_PROXIES } from "./system-proxies.ts";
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
export {
  DEFAULT_TLS_ZONES,
  isAllowedTlsHostname,
  normalizeTlsHostname,
  generateLocalCa,
  mintLeafCertificate,
  type LocalCa,
  type MintedLeafCert,
  type StoredLocalCa,
} from "./tls-x509.ts";
export {
  LOCAL_CA_STORAGE_KEY,
  LOCAL_CA_HTTP_PATH,
  LOCAL_CA_FILENAME,
  createLocalCaStore,
  getLocalCa,
  getLocalCaPem,
  getLeafCertForHostname,
  resetLocalCaForTests,
  type LocalCaStore,
} from "./local-ca.ts";
export {
  acceptTls13Connection,
  TlsAlertError,
  TLS_ALERT,
  type TlsServerOptions,
  type TlsServerSession,
} from "./tls13.ts";
let enabled = false;
let serviceHandles: { unregister(): void }[] = [];

/**
 * Scan APPS for proxy: manifests, add the system services' own (YorePost's
 * mail bridge), and arm dispatch.
 * Safe to call on every vnet enable(); idempotent table rebuild.
 */
export function enableProxy(): Promise<void> {
  return promiseFrom(() => {
    try {
      rebuildProxyTable(APPS as Record<string, { proxy?: ProxyManifest }>, SYSTEM_PROXIES);
      for (const handle of serviceHandles) handle.unregister();
      serviceHandles = listProxyBindings().map((binding) =>
        registerService({
          port: binding.port,
          label: `${binding.owner} ${binding.protocol}`,
          service: binding.protocol,
          onConnection: (conn, opener) => {
            dispatchProxyConnection(conn, binding, opener);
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
