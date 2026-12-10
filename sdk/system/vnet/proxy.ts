/**
 * Virtual network DNS proxy, zone, and local TLS CA helpers.
 */

export { formatProxyNodeUrl, sanitizeDnsLabel } from "./internal/proxy/dns.ts";
export {
  listProxyDnsZones,
  getLocalCaPem,
  LOCAL_CA_HTTP_PATH,
  LOCAL_CA_FILENAME,
} from "./internal/proxy/index.ts";
