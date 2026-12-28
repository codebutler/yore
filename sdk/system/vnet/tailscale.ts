/**
 * Tailscale virtual network types and preference helpers.
 */

export {
  TAILSCALE_CGNAT_CIDR,
  TAILSCALE_CONTROL_URL,
  TAILSCALE_IPV6_CIDR,
  defaultTailscaleStatus,
  loadTailscalePrefs,
  normalizeTailscaleHostname,
  saveTailscalePrefs,
  type TailscaleBackendState,
  type TailscaleExtraDnsRecord,
  type TailscaleNetMap,
  type TailscalePeer,
  type TailscalePhase,
  type TailscalePrefs,
  type TailscaleSelfNode,
  type TailscaleStatus,
} from "./internal/tailscale/types.ts";
export type { TailscaleConnectOptions } from "./internal/tailscale/tun.ts";
