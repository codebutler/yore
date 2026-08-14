// index.js — the self-contained virtual network service (js/vnet).
// Owns ONE tcpip.js lwIP node: an L2 bridge holding the gateway IP, with a tap
// port per attached guest. DHCP + DNS run on the bridge; host TCP services
// (services.js — the 9P VFS export, /Ctl) listen at the gateway. Shared by the
// Linux app, the Machines (v86) app, and the settings-network control panel.
// Do NOT import app code here, and do NOT import this from vendor/linux-wasm.
//
// TAP POOL — the bridge is created ONCE per enable, with a fixed pool of taps,
// and NOTHING is ever removed from the live stack; each guest LEASES a slot
// (./tap-pool.js). The old design rebuilt the bridge on every guest
// attach/detach and shipped that way in #275 — latent, because DHCP/DNS/ICMP
// never arm a new lwIP sys_timeout, so nothing broke until the gateway grew
// TCP listeners; the full story + the corruption regression test live in
// ./tap-pool.js + ./tap-pool.test.js.
import { createStack, createDhcp, createDns } from "../../vendor/tcpip/tcpip.mjs";
import {
  DEFAULT_CONFIG,
  parseCidr,
  parseCidr6,
  dhcpServeOptions,
  validateConfig,
  resolveGatewayCidr6,
  migrateGatewayCidr6,
  GATEWAY_CIDR6_AUTO,
} from "./config.ts";
import { toIpv6, IDENTITY_YORE } from "./yore6-addr.ts";
import { getIdentity, getIdentitySync } from "../net-fs/identity.ts";
import { formatIp, parseIpv6Text } from "./wan/codecs.ts";
import { getOriginator } from "./slirp-originate.ts";
import type { VnetConfig } from "./config.ts";
import { makeSlot } from "./tap-pool.ts";
import { createAddrLearner, type AddrLearner, type AddrLearnEntry } from "./addr-learn.ts";
import { resolveVmLabel } from "./vm-names.ts";
import { classifyDest, adaptByteStream, parseV6Literal, type HostSocket } from "./host-socket.ts";
import * as services from "./services.ts";
import { emit } from "../bus.ts";
import { enableWan, type WanHandle } from "./wan/wan.ts";
import {
  enableProxy,
  disableProxy,
  listProxyBindings,
  answerProxyDns,
  looksLikeProxyZoneName,
  enableYore6Sink,
  proxyStatus,
} from "./proxy/index.ts";
import {
  loadWanPrefs,
  looksLikeInternetName,
  macBytes,
  ipBytes,
  WAN_ROUTER_IP,
  WAN_ROUTER_MAC,
  WAN_ROUTER_IP6,
  WAN_LAN6_PREFIX,
  WAN_LAN6_PREFIX_LEN,
  WAN_DNS_UPSTREAM,
} from "./wan/config.ts";
import { getProvider, type ResolvedProvider } from "./wan/providers.ts";
import { encodeQuery, parseFirstA, parseFirstAAAA, DNS_TYPE_A, DNS_TYPE_AAAA } from "./wan/dns.ts";
import { dbg } from "./wan/debug.ts";

export { registerService } from "./services.ts";
export type { HostSocket } from "./host-socket.ts";

/** A paired readable/writable of ethernet frames (a tap) or bytes (a TCP conn). */
type StreamPair = { readable: ReadableStream; writable: WritableStream };

/** A leasable network interface as tcpip.js hands it back (tap or bridge). */
type TapInterface = StreamPair;

/** Opaque bridge handle — only ever round-tripped back to interfaces.remove(). */
interface BridgeInterface {
  readonly type: string;
}

interface DhcpLease {
  ip: string;
  mac: string;
  expiresAt: number;
}

interface DhcpServer {
  leases: Map<string, DhcpLease>;
}

interface PingSession {
  /** Resolves the PingReply — { host, identifier, sequenceNumber, payload,
   *  roundTripTime } — or rejects on the session timeout. */
  ping(): Promise<{ roundTripTime?: number } | null | undefined>;
  close(): Promise<void>;
}

/**
 * The subset of tcpip.js's NetworkStack this module drives. Hand-declared —
 * tcpip.js is vendored/minified with no shipped .d.ts and `vendor/` is
 * excluded from the project tsconfig, so this is the source of truth for the
 * shape actually used here. `interfaces.createBridge` really can resolve to
 * `undefined` (mirrored from tcpip.js's own inferred signature) — callers
 * already guard on it (see `disable()`).
 */
interface NetworkStack {
  interfaces: {
    createTap(opts: { mac: string }): Promise<TapInterface>;
    // An L3 (routed) interface carrying raw IP packets — the wan0 uplink. Given
    // a non-zero IP with a /0 netmask it becomes lwIP's catch-all default route,
    // so every off-LAN guest packet is forwarded out its readable (pc#714).
    createTun(opts: { ip: string }): Promise<TapInterface>;
    createBridge(opts: {
      ports: TapInterface[];
      mac: string;
      ip: string;
    }): Promise<BridgeInterface | undefined>;
    remove(iface: BridgeInterface): Promise<void>;
  };
  udp: unknown;
  tcp: {
    listen(opts: { port: number }): Promise<AsyncIterable<StreamPair>>;
    connect(opts: { host: string; port: number }): Promise<StreamPair>;
  };
  ping: {
    createSession(opts: { host: string; timeout: number }): Promise<PingSession>;
  };
  /** Stop ICMPv6 RAs on the LAN bridge (wasm `pc_ra_disable`). Optional for
   *  older builds that lack the export. */
  disableRouterAdvertisements?: () => void;
  /** Set the LAN /64 ULA prefix (16 bytes, host bits zero) BEFORE createBridge
   *  (wasm patch 0008, `pc_set_lan6_prefix`). Optional: older builds keep the
   *  compile-time legacy prefix. */
  setLan6Prefix?: (prefix: Uint8Array) => void;
}

/** A registered tap port (addPort's bookkeeping record). */
interface PortRecord {
  id: string;
  stream: StreamPair;
  mac: string;
  release: (() => void) | null;
  waiting: boolean;
  /** Passive per-port guest address learning (plan L5) — fed by the tap wrap in addPort. */
  learner: AddrLearner;
}

export const TOPIC_VNET_STATE = "vnet:state";
const GW_MAC = "52:54:00:cb:00:01";
const STORE_KEY = "yore.vnet.config";
// Persisted user preference for whether the stack should be up. Distinct from
// the live `enabled` flag: a transient guest-boot auto-enable (persist:false)
// must not overwrite the user's explicit choice. Restored at boot via restore().
// Enabled by default: an unset key means "never explicitly toggled" and reads
// as on, so a fresh profile gets the virtual network without a trip to the
// TCP/IP control panel; an explicit "0" (the user turned it off) stays off.
const ENABLED_KEY = "yore.vnet.enabled";

let config = loadConfig();
let stack: NetworkStack | null = null;
let bridge: BridgeInterface | null = null;
let dhcpServer: DhcpServer | null = null;
// DnsServer handle — never read after creation (dns.serve()'s only role is
// keeping the server alive), so there's nothing to type beyond "opaque".
let _dnsServer: unknown = null;
// The wan0 uplink handle, non-null while the (opt-in) Wisp bridge is up. The
// DNS request handler reads this live to forward unknown names over Wisp UDP.
let wanHandle: WanHandle | null = null;
/** yore6-only TUN terminator when clearnet uplink is off but proxy bindings exist. */
let cb6SinkHandle: { disable(): void } | null = null;
// The last provider-resolve error (e.g. a bad Puter token) — surfaced in
// getStatus() so the panel can show why the uplink didn't come up. The LAN
// still comes up when the uplink can't; a failed uplink is non-fatal.
let wanError: string | null = null;
let enabled = false;
const ports = new Map<string, PortRecord>();
let nextPortId = 1;

// How many guests can be bridged at once. Each pool slot is an lwIP tap netif
// created at enable; a guest leases one for its lifetime on the LAN. v86 VMs
// are heavyweight — eight concurrent guests is generous headroom, and each
// extra netif costs only a small fixed lwIP allocation (a netif struct + the
// slot's persistent pumps; no per-slot buffers until frames flow), so 8 is a
// deliberate size, not a guess (#434). A port added past the pool WAITS
// (p.waiting) and attaches automatically when a slot frees — see attachPort/
// pumpWaiting.
const POOL_SIZE = 8;
/** @type {Array<ReturnType<typeof makeSlot>>} */
let tapPool: Array<ReturnType<typeof makeSlot>> = [];

function loadConfig() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    const cfg = raw ? { ...DEFAULT_CONFIG, ...JSON.parse(raw) } : { ...DEFAULT_CONFIG };
    // Migration: a stored gatewayCidr6 equal to the pre-keyed default is
    // treated as "auto" (the user never chose it) — see config.ts.
    cfg.gatewayCidr6 = migrateGatewayCidr6(cfg.gatewayCidr6);
    return cfg;
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

// ── identity-derived IPv6 (plan L3) ────────────────────────────────────────
// gatewayCidr6 "auto" resolves against the net-fs identity key at enable time.
// Tests / mocknet inject a fixed key (or null → the legacy shared ULA) via
// setVnetTestIdentity so derived addressing stays byte-stable.
let testIdentityPubkey: string | null | undefined;

/** Test/determinism seam: pin the identity pubkey used for "auto" derivation
 *  (null = behave as if no identity exists → legacy ULA). Call before enable(). */
export function setVnetTestIdentity(pubkeyHex: string | null) {
  testIdentityPubkey = pubkeyHex;
}

/** The identity pubkey for address derivation, sync (null before load). */
function identityPubkeySync(): string | null {
  if (testIdentityPubkey !== undefined) return testIdentityPubkey;
  try {
    return getIdentitySync()?.pubkey ?? null;
  } catch {
    return null;
  }
}

// Pinned at enable() so getStatus/DNS agree with what the live stack actually
// advertises even if the identity record loads later; null while disabled.
let liveCidr6: string | null = null;

/** The concrete gateway CIDR6 text for the current config + identity. */
function activeCidr6(): string {
  return liveCidr6 ?? resolveGatewayCidr6(config, identityPubkeySync());
}

/** The wan0 TUN ULA under the given /64 — `<prefix>::2` (16 bytes). */
function wanUla6Bytes(cidr6Text: string): Uint8Array {
  const bytes = new Uint8Array(parseCidr6(cidr6Text).network);
  bytes[15] = 0x02;
  return bytes;
}
function persist() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(config));
  } catch {}
}
function loadEnabledPref() {
  try {
    return localStorage.getItem(ENABLED_KEY) !== "0";
  } catch {
    return true;
  }
}
function persistEnabled(val: boolean) {
  try {
    localStorage.setItem(ENABLED_KEY, val ? "1" : "0");
  } catch {}
}
function announce() {
  emit(TOPIC_VNET_STATE, getStatus());
}

export function getConfig() {
  return { ...config };
}
export function isEnabled() {
  return enabled;
}

/**
 * Boot-time restore: if the user left the network enabled, bring it back up.
 * Fire-and-forget from main.js; never throws.
 */
export async function restore() {
  if (!loadEnabledPref()) return;
  try {
    await enable();
  } catch (err) {
    console.warn("vnet: restore failed:", err);
  }
}

export async function setConfig(next: VnetConfig) {
  const v = validateConfig(next);
  if (!v.ok) throw new Error(v.error);
  config = { ...next };
  persist();
  if (enabled) {
    // Re-cycle to apply the new config without disturbing the saved
    // enabled-preference (the user is still enabled).
    await disable({ persist: false });
    await enable({ persist: false });
  } else {
    announce();
  }
}

/**
 * Bring the stack up.
 * @param {{ persist?: boolean }} [opts] persist (default true) records the
 *   user's enabled-preference so it auto-restores on reboot; a transient
 *   guest-boot auto-enable passes persist:false to leave the preference alone.
 */
export async function enable({ persist: persistPref = true }: { persist?: boolean } = {}) {
  if (persistPref) persistEnabled(true);
  if (enabled) return;
  const { ip: gw, prefix } = parseCidr(config.gatewayCidr);

  // Load the net-fs identity BEFORE building the v6 config: "auto" derives the
  // keyed LAN /64 from the identity pubkey (plan L3). Best-effort — a headless
  // environment without IndexedDB falls back to the legacy shared ULA. The
  // test seam (setVnetTestIdentity) skips the load entirely.
  if (testIdentityPubkey === undefined) {
    try {
      await getIdentity();
    } catch {
      // no identity available → resolveGatewayCidr6 falls back to legacy
    }
  }
  const cidr6Text = resolveGatewayCidr6(config, identityPubkeySync());
  liveCidr6 = cidr6Text;

  // tcpip.js is vendored/minified with no shipped .d.ts (see the NetworkStack
  // comment above) — cast once at this boundary, then everything below reads
  // through our own hand-declared interface.
  const netStack = (await createStack()) as NetworkStack;
  stack = netStack;

  // The tap pool + bridge, created ONCE for this stack's lifetime (see the
  // TAP POOL note in the header — the live stack never removes an interface).
  tapPool = [];
  for (let i = 0; i < POOL_SIZE; i++) {
    const tap = await netStack.interfaces.createTap({
      mac: `52:54:00:cb:02:${String(i + 1).padStart(2, "0")}`,
    });
    tapPool.push(makeSlot(tap));
  }

  // The wan0 uplink is an OPT-IN L3 TUN (a routed interface, NOT a bridge port).
  // With a non-zero IP + /0 netmask it is lwIP's catch-all default route, so
  // every off-LAN guest packet — which the guest sends to the gateway (10.0.2.1)
  // per its DHCP default route — is FORWARDED out the TUN as raw IP, where the
  // slirp terminator re-originates it as a Wisp stream (see ./wan/). Off by
  // default. This replaces the old bridged-slirp-tap design, which could never
  // receive guest frames because the vendored tcpip.js bridge doesn't switch
  // unicast tap→tap (pc#714, proven by js/vnet/bridge-unicast.test.ts).
  //
  // The provider is resolved HERE (not cached in prefs): a Puter relay token is
  // short-lived, so we re-mint it on each enable(). A resolve failure (bad token,
  // provider unreachable) is non-fatal — the LAN comes up without the uplink and
  // the reason is stashed in wanError for the panel.
  const wanPrefs = loadWanPrefs();
  wanError = null;
  let wanResolved: ResolvedProvider | null = null;
  if (wanPrefs.enabled) {
    const provider = getProvider(wanPrefs.provider);
    if (!provider) {
      wanError = `Unknown uplink provider "${wanPrefs.provider}".`;
    } else {
      try {
        wanResolved = await provider.resolve(wanPrefs.credentials, { custom: wanPrefs.custom });
      } catch (err) {
        wanError = err instanceof Error ? err.message : String(err);
        dbg("wan resolve failed", wanError);
      }
    }
  }
  // Create the TUN BEFORE the bridge: lwIP routes to the FIRST netif whose
  // subnet matches (no longest-prefix), and creating the bridge last puts it
  // ahead of the /0 TUN in that scan — so on-LAN return traffic (a Wisp reply
  // written to the TUN, destined for a guest) routes through the bridge to the
  // guest, while off-LAN traffic falls through to the TUN. Reversing the order
  // makes the /0 TUN shadow the LAN and the return path dies (pc#714).
  //
  // Also create the TUN when yore6 proxy bindings exist (even with uplink off) so
  // fdcb:0000:0009::/48 reaches the sink terminator (js/vnet/proxy/DIVERT.md).
  await enableProxy();
  const needTun = !!wanResolved || listProxyBindings().length > 0;
  const wanTun = needTun ? await netStack.interfaces.createTun({ ip: `${WAN_ROUTER_IP}/0` }) : null;

  // Program the keyed LAN /64 into lwIP BEFORE the bridge exists (the L2
  // contract, wasm patch 0008): the bridge netif's ULA and the RA Prefix Info
  // option both read it. Optional-chained — a build without the export keeps
  // the compile-time legacy prefix.
  try {
    netStack.setLan6Prefix?.(parseCidr6(cidr6Text).network);
  } catch (err) {
    dbg("setLan6Prefix failed", err);
  }

  bridge =
    (await netStack.interfaces.createBridge({
      ports: tapPool.map((s) => s.tap),
      mac: GW_MAC,
      ip: `${gw}/${prefix}`,
    })) ?? null;

  // Bridge create auto-starts ICMPv6 RAs (wasm patch 0007). If the user turned
  // Router Advertisements off, stop them immediately so guests don't SLAAC.
  if (config.routerAdvertisementsEnabled === false) {
    netStack.disableRouterAdvertisements?.();
  }

  // DHCP: createDhcp(transport) → { serve(options) }. The default route
  // (option 3), server identity (54), and DNS (6) all point at the lwIP gateway
  // (10.0.2.1): the guest sends off-LAN traffic to the gateway, which forwards
  // it out the wan0 TUN — no separate router address is advertised (pc#714).
  // Opt-out via "Enable DHCP Server" on the TCP/IP panel — this host is a
  // router; the server is a feature, not an always-on assumption.
  if (config.dhcpServerEnabled !== false) {
    const dhcp = await createDhcp(netStack.udp);
    dhcpServer = (await dhcp.serve(dhcpServeOptions(config))) as DhcpServer;
  } else {
    dhcpServer = null;
  }

  // DNS: createDns(transport) → { serve(DnsServerOptions), lookup, reverse }
  // serve() takes a `request` callback — no static record map. The handler
  // reads the live wanHandle to forward unknown names over Wisp UDP.
  const dns = await createDns(netStack.udp);
  // Bind to the gateway's OWN address (10.0.2.1), NOT all-addresses. The DNS
  // server must only answer queries a guest actually addresses TO the gateway;
  // it must never catch a query a guest sends to a foreign resolver (e.g.
  // `nslookup … 1.1.1.1`) and reply from 10.0.2.1 — that's DNS hijacking, and a
  // strict resolver rejects the wrong-source reply anyway. A query to a foreign
  // resolver falls through to routing instead: it egresses the uplink if UDP
  // gateway egress is available, otherwise it simply fails and the guest must
  // use the gateway resolver (10.0.2.1). No hijacking, no source spoofing.
  _dnsServer = await dns.serve({
    host: gw,
    request: buildDnsRequestHandler(config, cidr6Text),
  });

  // Bring the uplink / yore6 sink up now that the TUN is a live routed interface.
  cb6SinkHandle = null;
  if (wanTun && wanResolved) {
    const cidr = parseCidr(config.gatewayCidr);
    const cidr6 = parseCidr6(cidr6Text);
    wanHandle = enableWan(wanTun, {
      url: wanResolved.url,
      wispVersion: wanResolved.wispVersion,
      auth: wanResolved.auth,
      routerMac: macBytes(WAN_ROUTER_MAC),
      routerIp: ipBytes(WAN_ROUTER_IP),
      // The TUN's ULA is `<prefix>::2` under the SAME resolved /64 (legacy
      // fdcb:0:0:2::2 when the prefix is the legacy shared ULA).
      routerIp6: wanUla6Bytes(cidr6Text),
      // The guest LAN — so broadcast/on-LAN traffic (DHCP, mDNS) isn't uplinked.
      lan: { network: ipBytes(cidr.network), mask: ipBytes(cidr.netmask) },
      lan6: { network: cidr6.network, prefixLen: cidr6.prefix },
      // Re-announce vnet state when the uplink connects/drops so the control
      // panel's status stops reading "Connecting…" once the socket is up.
      onStatusChange: () => {
        if (enabled) announce();
      },
    });
  } else if (wanTun && listProxyBindings().length > 0) {
    const cidr = parseCidr(config.gatewayCidr);
    const cidr6 = parseCidr6(cidr6Text);
    cb6SinkHandle = enableYore6Sink(wanTun, {
      routerMac: macBytes(WAN_ROUTER_MAC),
      routerIp: ipBytes(WAN_ROUTER_IP),
      routerIp6: wanUla6Bytes(cidr6Text),
      lan: { network: ipBytes(cidr.network), mask: ipBytes(cidr.netmask) },
      lan6: { network: cidr6.network, prefixLen: cidr6.prefix },
    });
  }

  enabled = true;

  // Re-attach any ports registered while disabled.
  for (const p of ports.values()) {
    attachPort(p);
  }

  // Host services (the 9P VFS export, the /Ctl desktop-control bridge, …):
  // make sure the built-ins are registered, then start their listeners on the
  // fresh stack. Best-effort — a service failure must not take the LAN down.
  // guest-services is dynamic-imported so this module stays importable without
  // dragging the desktop seams (clipboard/notify/vfs) in at load time.
  // Register and attach are separate so a headless/DOM-less ensureGuestServices
  // failure still leaves liveStack set for later registerService callers
  // (shell-server, tests).
  try {
    await (await import("../guest-services.ts")).ensureGuestServices();
  } catch (err) {
    console.warn("vnet: guest services registration failed:", err);
  }
  try {
    await services.attachAll(netStack);
  } catch (err) {
    console.warn("vnet: host services failed to attach:", err);
  }

  announce();
}

/**
 * Take the stack down.
 * @param {{ persist?: boolean }} [opts] persist (default true) clears the saved
 *   enabled-preference. See enable() for the persist:false case.
 */
export async function disable({ persist: persistPref = true }: { persist?: boolean } = {}) {
  if (persistPref) persistEnabled(false);
  if (!enabled) return;

  for (const p of ports.values()) {
    detachFromSlot(p);
  }
  tapPool = [];

  // Tear down the wan uplink (closes the Wisp socket + conntrack); its tap dies
  // with the stack below.
  if (wanHandle) {
    wanHandle.disable();
    wanHandle = null;
  }
  if (cb6SinkHandle) {
    cb6SinkHandle.disable();
    cb6SinkHandle = null;
  }
  disableProxy();
  wanError = null;

  // Host-service listeners (like the DHCP/DNS servers below) have no close();
  // they die with the stack. Detach so status reflects it.
  services.detachAll();

  // DhcpServer and DnsServer have no stop()/close() in the public API —
  // tearing down the stack disposes the underlying UDP sockets.
  try {
    if (bridge && stack) await stack.interfaces.remove(bridge);
  } catch {}

  stack = null;
  bridge = null;
  dhcpServer = null;
  _dnsServer = null;
  liveCidr6 = null;
  enabled = false;

  announce();
}

// On-demand dial state (the "connect to the internet?" prompt). Once per session:
// `egressPrompted` latches after the first prompt so a burst of DNS misses can't
// re-ask; `egressConsentBusy` guards the async dialog itself.
let egressConsentBusy = false;
let egressPrompted = false;

/**
 * The first off-LAN name lookup while the uplink is off pops a one-time consent
 * prompt. The consent lives in the network stack (not any one app), so it covers
 * every guest. On consent, re-cycle the stack so enable() re-resolves the provider
 * and brings wan0 up (mirrors settings-network's saveWan); the guest's DNS retry
 * then resolves over it. The DOM prompt is dynamically imported so this module
 * stays headless-importable.
 */
async function maybeOfferUplinkOnEgress(name: string) {
  if (wanHandle || egressConsentBusy || egressPrompted) return;
  egressConsentBusy = true;
  try {
    const consent = await import("./wan/consent.ts");
    if (consent.uplinkConsentDecided()) {
      egressPrompted = true; // already enabled or previously declined
      return;
    }
    egressPrompted = true;
    const consented = await consent.promptUplinkConsent(name);
    if (consented && enabled && !wanHandle) {
      await disable({ persist: false });
      await enable({ persist: false });
    }
  } catch (err) {
    dbg("uplink consent/bring-up failed", err);
  } finally {
    egressConsentBusy = false;
  }
}

/**
 * DNS-over-TCP to the upstream resolver, THROUGH the stack. A 2-byte
 * big-endian length prefix frames the query and the reply (RFC 1035 §4.2.2);
 * TCP (not UDP) because DNS gates everything and some public relays (e.g. Anura)
 * are TCP-only, so a UDP forward could silently never reply. Resolves the raw
 * DNS message (prefix stripped) or null on timeout / disconnect.
 *
 * The connection is opened with `hostConnect(WAN_DNS_UPSTREAM, …)`, so the query
 * is a real IP packet lwIP forwards out the wan0 TUN — not a sidecar Wisp stream.
 * Every byte, DNS included, rides the one stack. No recursion: WAN_DNS_UPSTREAM
 * is a literal IP, so hostConnect never re-enters hostResolve → forwardUpstream.
 */
export function dnsQueryOverStack(
  name: string,
  timeoutMs = 5000,
  connect: (host: string, port: number) => Promise<HostSocket> = hostConnect,
  qtype: number = DNS_TYPE_A,
): Promise<Uint8Array | null> {
  return connect(WAN_DNS_UPSTREAM, 53).then(
    (sock) =>
      new Promise<Uint8Array | null>((resolve) => {
        const chunks: Uint8Array[] = [];
        let total = 0;
        let expected = -1; // message length, once the 2-byte prefix is in
        let done = false;
        const finish = (result: Uint8Array | null) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          sock.close();
          resolve(result);
        };
        const joined = (): Uint8Array => {
          if (chunks.length === 1) return chunks[0];
          const out = new Uint8Array(total);
          let i = 0;
          for (const c of chunks) {
            out.set(c, i);
            i += c.length;
          }
          return out;
        };
        sock.onData = (data) => {
          chunks.push(data);
          total += data.length;
          if (expected < 0 && total >= 2) {
            const b = joined();
            expected = (b[0] << 8) | b[1];
          }
          if (expected >= 0 && total >= expected + 2) finish(joined().subarray(2, 2 + expected));
        };
        sock.onClose = () => finish(null);
        const timer = setTimeout(() => finish(null), timeoutMs);
        // DNS-over-TCP: 2-byte big-endian length prefix on the query.
        const query = encodeQuery(name, 0, qtype);
        const framed = new Uint8Array(2 + query.length);
        framed[0] = (query.length >> 8) & 0xff;
        framed[1] = query.length & 0xff;
        framed.set(query, 2);
        sock.send(framed);
      }),
    () => null, // hostConnect rejected (network down / no uplink)
  );
}

/**
 * The gateway's upstream resolver — the ONE place a name that isn't a local
 * record leaves for the internet. Runs DNS-over-TCP through the stack
 * (dnsQueryOverStack → lwIP → wan0), so DNS egresses exactly like every other
 * byte. Returns { ip, ttl, type } or null. Shared by the guest DNS server
 * (buildDnsRequestHandler) and the host resolver (hostResolve).
 */
async function forwardUpstream(
  name: string,
  qtype: number = DNS_TYPE_A,
): Promise<{ ip: string; ttl: number; type: string } | null> {
  if (!wanHandle) return null;
  try {
    dbg("dns forward (tcp, via stack)", name, "type", qtype, "→", WAN_DNS_UPSTREAM);
    const resp = await dnsQueryOverStack(name, 5000, hostConnect, qtype);
    const answer =
      qtype === DNS_TYPE_AAAA
        ? resp
          ? parseFirstAAAA(resp)
          : null
        : resp
          ? parseFirstA(resp)
          : null;
    if (answer) {
      return {
        ip: answer.ip,
        ttl: answer.ttl,
        type: qtype === DNS_TYPE_AAAA ? "AAAA" : "A",
      };
    }
    dbg("dns forward empty/timeout", name, resp ? "(unparsable answer)" : "(no reply)");
  } catch (err) {
    dbg("dns forward error", name, err);
  }
  return null;
}

/**
 * Build a DNS `request` handler from the config's dnsRecords list.
 * Returns undefined for unknown names so the server sends NXDOMAIN.
 * @param {typeof DEFAULT_CONFIG} cfg
 * @param cidr6Text the resolved (possibly identity-derived) gateway CIDR6
 * @returns {Function}
 */
function buildDnsRequestHandler(cfg: typeof DEFAULT_CONFIG, cidr6Text: string): Function {
  /** @type {Map<string, string>} */
  const aRecords: Map<string, string> = new Map();
  for (const r of cfg.dnsRecords || []) {
    aRecords.set(r.name.toLowerCase(), r.ip);
  }
  // Lazy-bind Oscar hijack matcher (keeps vnet free of a static buzz edge at
  // module load; first DNS query resolves the leaf).
  let oscarHijack: ((n: string) => boolean) | null = null;
  const loadOscarHijack = async () => {
    if (!oscarHijack) {
      const m = await import("../buzz/proxy/oscar-hosts.ts");
      oscarHijack = m.isOscarHijackName;
    }
    return oscarHijack;
  };
  return async ({ name, type }: { name: string; type: string }) => {
    // A and AAAA: local A records win for type A; AAAA has no local map yet
    // (dnsRecords are IPv4) so it always forwards. Unknown names go over the
    // uplink when it's up. Local records (default `*.internal`) stay authoritative.
    dbg("dns query", name, type, "wanUp?", !!wanHandle);

    // Classic AIM hostname hijack — login.oscar.aol.com etc. → gateway.
    // Must run before wan0 forward so Mac AIM 4.x never egresses clearnet.
    if (type === "A" || type === "AAAA") {
      const isHijack = await loadOscarHijack();
      if (isHijack(name)) {
        const gw4 = parseCidr(cfg.gatewayCidr).ip;
        const gw6 = parseCidr6(cidr6Text).ip;
        const ip = type === "A" ? gw4 : gw6;
        dbg("dns oscar-hijack", name, type, "→", ip);
        return { type, ip, ttl: 60 };
      }
    }

    // Proxy plugin zones — name-<fullkey>.zone → A (gateway) + AAAA (yore6);
    // zone apex → gateway on both stacks (directory page). Never wan0.
    if (looksLikeProxyZoneName(name)) {
      const gw4 = parseCidr(cfg.gatewayCidr).ip;
      const gw6 = parseCidr6(cidr6Text).ip;
      // VM names (plan L6): own-key answers resolve from the per-port
      // learning table; foreign keys go through the remote resolver seam
      // (setRemoteVmNameResolver, registered by the guest-connect client —
      // L7). answerProxyDns may return a Promise for that path; this
      // handler is async so awaiting covers both.
      const ans = await answerProxyDns(name, type, {
        gatewayIp: gw4,
        gatewayIp6: gw6,
        ownPubkey: identityPubkeySync() ?? undefined,
        resolveVmLabel: (label) => resolveVmLabel(label, getPortAddrs),
      });
      if (ans) {
        dbg("dns yore6", name, type, "→", ans.ip);
        return { type: ans.type, ip: ans.ip, ttl: ans.ttl };
      }
      dbg("dns yore6 NXDOMAIN", name);
      return undefined;
    }

    if (type !== "A" && type !== "AAAA") return undefined;
    if (type === "A") {
      const local = aRecords.get(name.toLowerCase());
      if (local) {
        dbg("dns local hit", name, "→", local);
        return { type: "A", ip: local, ttl: 300 };
      }
    }
    if (!wanHandle) {
      dbg("dns no uplink → NXDOMAIN", name);
      // On-demand dial: the first off-LAN name lookup while the uplink is off is
      // the first real internet-access attempt — pop the one-time consent prompt.
      if (looksLikeInternetName(name)) void maybeOfferUplinkOnEgress(name);
      return undefined;
    }
    const answer = await forwardUpstream(name, type === "AAAA" ? DNS_TYPE_AAAA : DNS_TYPE_A);
    if (answer) {
      dbg("dns answer", name, "→", answer.ip);
      return { type: answer.type, ip: answer.ip, ttl: answer.ttl };
    }
    return undefined;
  };
}

/**
 * Lease a free pool slot for a port. No bridge mutation — every pool tap is
 * already a bridge member; the slot's persistent pumps just start forwarding.
 * With the pool exhausted the port is queued (`p.waiting`) instead of being
 * silently dropped, and pumpWaiting() attaches it when a slot frees (#434).
 * @param {PortRecord} p port record from addPort
 */
function attachPort(p: PortRecord) {
  const slot = tapPool.find((s) => !s.leased());
  if (!slot) {
    p.waiting = true;
    console.warn(
      `vnet: no free tap slot for ${p.id} (pool of ${POOL_SIZE} in use) — queued for the next free slot`,
    );
    return;
  }
  p.waiting = false;
  p.release = slot.lease(p.stream);
}

/** Release a port's slot lease (idempotent). @param {PortRecord} p */
function detachFromSlot(p: PortRecord) {
  p.release?.();
  p.release = null;
  p.waiting = false;
}

/**
 * Attach queued ports to freed slots, FIFO by registration order (the ports
 * Map preserves insertion order). Called after any slot release while the
 * stack is up.
 */
function pumpWaiting() {
  if (!enabled) return;
  for (const p of ports.values()) {
    if (!p.waiting) continue;
    if (!tapPool.some((s) => !s.leased())) break;
    attachPort(p);
  }
}

/**
 * Add a tap port to the virtual network bridge.
 * @param {{ readable: ReadableStream, writable: WritableStream }} stream
 * @param {{ mac?: string }} [opts]
 * @returns {{ id: string, detach(): void }}
 */
export function addPort(
  stream: { readable: ReadableStream; writable: WritableStream },
  opts: { mac?: string } = {},
): { id: string; detach(): void } {
  const n = nextPortId++;
  const id = `port${n}`;
  const mac = opts.mac || `52:54:00:cb:01:${String(n).padStart(2, "0")}`;
  // Passive address learning (plan L5): tee every guest→bridge frame through
  // the learner ONCE, here — the wrapped readable is what gets leased, so a
  // stack re-cycle (disable/enable re-leases the same PortRecord) never
  // re-pipes an already-locked stream. learn() bails immediately on non-IP
  // ethertypes, so the hot path stays cheap.
  const learner = createAddrLearner();
  const learned = {
    readable: stream.readable.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(frame, controller) {
          try {
            learner.learn(frame);
          } catch {
            /* learning must never break the frame path */
          }
          controller.enqueue(frame);
        },
      }),
    ),
    writable: stream.writable,
  };
  const p = { id, stream: learned, mac, release: null, waiting: false, learner };
  ports.set(id, p);
  if (enabled) {
    attachPort(p);
  }
  announce();
  return {
    id,
    detach() {
      // Release the slot lease; the tap stays in the bridge (removing a live
      // interface corrupts the stack — see the TAP POOL header note) and is
      // reused by the next guest — starting with any port queued on pool
      // exhaustion (#434).
      detachFromSlot(p);
      ports.delete(id);
      pumpWaiting();
      announce();
    },
  };
}

export function getStatus() {
  const gw4Cfg = parseCidr(config.gatewayCidr).ip;
  const cidr6Text = activeCidr6();
  let gateway6: string | null = null;
  let prefix6 = `${WAN_LAN6_PREFIX}/${WAN_LAN6_PREFIX_LEN}`;
  let wan6 = WAN_ROUTER_IP6;
  try {
    const v6 = parseCidr6(cidr6Text);
    gateway6 = v6.ip;
    prefix6 = `${v6.networkText}/${v6.prefix}`;
    wan6 = formatIp(wanUla6Bytes(cidr6Text));
  } catch {
    // keep defaults
  }
  // This pc's public identity /128 (the yore6 sink form) — null before the
  // identity record has loaded.
  const idPubkey = identityPubkeySync();
  let identityAddress: string | null = null;
  if (idPubkey) {
    try {
      identityAddress = toIpv6(IDENTITY_YORE, idPubkey);
    } catch {
      // malformed key → no identity address
    }
  }
  return {
    enabled,
    gateway: enabled ? gw4Cfg : null,
    gateway6,
    prefix6,
    // Whether the IPv6 addressing is identity-derived ("auto") vs manual.
    gateway6Auto: config.gatewayCidr6 === GATEWAY_CIDR6_AUTO,
    identityAddress,
    dhcpServerEnabled: config.dhcpServerEnabled !== false,
    routerAdvertisementsEnabled: config.routerAdvertisementsEnabled !== false,
    // wan0 TUN's ULA (`<prefix>::2`) — not advertised to guests; surfaced so
    // dual-stack is visible.
    wan6,
    cidr: config.gatewayCidr,
    // attached = holds a tap-slot lease; waiting = registered while the pool
    // was exhausted, auto-attaches when a slot frees (#434).
    ports: [...ports.values()].map((p) => ({
      id: p.id,
      mac: p.mac,
      attached: !!p.release,
      waiting: !!p.waiting,
      // Learned guest addresses behind this tap (plan L5), flattened across
      // MACs. Link-local v6 is deliberately omitted from the status shape —
      // the full per-MAC snapshot (incl. link-local) is getPortAddrs(id).
      addrs: flattenAddrs(p.learner.snapshot()),
    })),
    services: services.listServices(),
    // leases is Map<string, DhcpLease> where DhcpLease = { ip, mac, expiresAt }
    leases: dhcpServer?.leases ? [...dhcpServer.leases.values()].map(leaseShape) : [],
    // The opt-in Wisp uplink, null when not configured/enabled.
    wan: wanHandle ? wanHandle.status() : null,
    // Why the uplink didn't come up (e.g. a bad Puter token), else null.
    wanError,
    // yore6 / YoreNet proxy bindings (manifest-driven).
    yore6: proxyStatus(),
  };
}

/** Union a port's per-MAC learned addresses into the status shape (no link-local). */
function flattenAddrs(entries: AddrLearnEntry[]): { ip4: string[]; ip6: string[] } {
  const ip4 = new Set<string>();
  const ip6 = new Set<string>();
  for (const e of entries) {
    for (const a of e.ip4) ip4.add(a);
    for (const a of e.ip6) ip6.add(a);
  }
  return { ip4: [...ip4], ip6: [...ip6] };
}

/**
 * Full learned-address snapshot for one port, per guest MAC and INCLUDING
 * IPv6 link-local (which getStatus().ports[].addrs omits). Null for an
 * unknown port id. Consumers: the Machines per-VM UI, VM DNS names (L6).
 */
export function getPortAddrs(portId: string): AddrLearnEntry[] | null {
  const p = ports.get(portId);
  return p ? p.learner.snapshot() : null;
}

/**
 * Normalize a DhcpLease to the public { mac, ip, hostname } shape.
 * DhcpLease = { ip, mac, expiresAt } — no hostname field; we expose null.
 * @param {{ mac: string, ip: string, expiresAt: number }} l
 */
function leaseShape(l: { mac: string; ip: string; expiresAt: number }) {
  return { mac: l.mac, ip: l.ip, hostname: null };
}

/**
 * Ping an IP address using ICMP echo. Returns true if a reply is received.
 * PingSession.ping() returns a PingReply directly; the native session timeout
 * (PingSessionOptions.timeout) rejects ping() on its own, so no manual race —
 * and the session is closed on every path via finally.
 * @param {string} ip
 * @param {{ timeoutMs?: number }} [opts]
 * @returns {Promise<boolean>}
 */
export async function ping(
  ip: string,
  { timeoutMs = 3000 }: { timeoutMs?: number } = {},
): Promise<boolean> {
  return (await pingEcho(ip, { timeoutMs })) !== null;
}

/**
 * ICMP echo with timing — the shell `ping` command's IPv4 path. Same
 * session/timeout mechanics as ping() above, but surfaces the reply's
 * roundTripTime (lwIP reports it in ms). Resolves { rttMs }, or null when
 * the network is down / no reply arrived in time.
 * @param {string} ip
 * @param {{ timeoutMs?: number }} [opts]
 */
export async function pingEcho(
  ip: string,
  { timeoutMs = 3000 }: { timeoutMs?: number } = {},
): Promise<{ rttMs: number } | null> {
  if (!enabled || !stack) return null;
  let session: PingSession | null = null;
  try {
    session = await stack.ping.createSession({ host: ip, timeout: timeoutMs });
    const reply = await session.ping();
    if (!reply) return null;
    return { rttMs: typeof reply.roundTripTime === "number" ? reply.roundTripTime : 0 };
  } catch {
    return null;
  } finally {
    try {
      await session?.close();
    } catch {}
  }
}

/** Local DNS records (name→ip) as a lowercased Map, for classifyDest. */
function recordMap(cfg: typeof DEFAULT_CONFIG): Map<string, string> {
  const m = new Map<string, string>();
  for (const r of cfg.dnsRecords || []) m.set(r.name.toLowerCase(), r.ip);
  return m;
}

/** The live DestClassifier (v4 subnet + the resolved v6 LAN /64). */
function destClassifier() {
  const cidr = parseCidr(config.gatewayCidr);
  const c: import("./host-socket.ts").DestClassifier = {
    lanNetwork: cidr.network,
    lanNetmask: cidr.netmask,
    gatewayIp: cidr.ip,
    localRecords: recordMap(config),
  };
  try {
    const v6 = parseCidr6(activeCidr6());
    c.lan6Network = v6.network;
    c.lan6PrefixLen = v6.prefix;
  } catch {
    /* v6 config unusable — classify without it */
  }
  return c;
}

/**
 * The guest port whose learned addresses include `ip6Text` (plan L8 —
 * dest IPv6 → owning tap for the reachability policy). Non-link-local only.
 */
export function findGuestPortByIp6(ip6Text: string): { portId: string; mac: string } | null {
  const want = ip6Text.toLowerCase();
  for (const p of ports.values()) {
    for (const e of p.learner.snapshot()) {
      if (e.ip6.some((a) => a.toLowerCase() === want)) return { portId: p.id, mac: e.mac };
    }
  }
  return null;
}

/**
 * Resolve a host FROM pc, exactly the way the gateway resolves for a guest — the
 * one host-side name-resolution seam (curl's getaddrinfo, any pure-JS resolver).
 * A literal IPv4 or a local DNS record answers without leaving; anything else
 * forwards over the wan uplink (bringing it up on demand). Returns a dotted IPv4
 * or null (unresolvable / no uplink / declined). Never opens a second Wisp
 * client — resolution rides the single gateway resolver (forwardUpstream).
 */
export async function hostResolve(host: string): Promise<string | null> {
  if (!enabled || !stack) return null;
  const dest = classifyDest(host, destClassifier());
  // A literal IP or a local record is already an address (classifyDest returns
  // the resolved IP as dest.ip for lan, and passes a literal IP through as
  // dest.host for an off-LAN literal).
  if (dest.kind === "lan" || dest.kind === "lan6") return dest.ip;
  if (dest.kind === "reject") return null;
  if (ipLiteral(dest.host)) return dest.host;
  // Proxy-zone names (yore.internal / local.<zone> / name-<key>.…) are
  // gateway-authoritative — same as the guest DNS path. Never wan0, never
  // an uplink prompt (#875 Surf/Gecko file:// + yore:// via hostConnect).
  if (looksLikeProxyZoneName(dest.host)) {
    const ans = await answerProxyDns(dest.host, "A", {
      gatewayIp: parseCidr(config.gatewayCidr).ip,
      gatewayIp6: parseCidr6(activeCidr6()).ip,
      ownPubkey: identityPubkeySync() ?? undefined,
      resolveVmLabel: (label) => resolveVmLabel(label, getPortAddrs),
    });
    if (ans?.ip) return ans.ip;
    return null;
  }
  await ensureUplink(dest.host);
  const answer = await forwardUpstream(dest.host);
  return answer?.ip ?? null;
}

/**
 * pc's own IPv4 address on the virtual network — the gateway IP (10.0.2.1),
 * the identity every app runtime's sockets originate from. This is what
 * "what's my IP" answers with for a pc app: winsock's getsockname, MacTCP's
 * ipctlGetAddr. Returns the dotted gateway address, or null when the network
 * is down (no identity to report). Pure config read, no I/O.
 */
export function hostAddress(): string | null {
  if (!enabled) return null;
  return parseCidr(config.gatewayCidr).ip;
}

/**
 * Open a TCP connection FROM pc (the gateway) to `host:port`, as a pc app would.
 * The one shared "pc host-socket" seam for app runtimes — Wine's winsock,
 * Executor's MacTCP .ipp, the terminal's curl, any pure-JS raw-socket app. Apps
 * are treated as pc apps: their sockets originate from pc's network identity
 * (the gateway, 10.0.2.1), no per-runtime DHCP lease or virtual NIC.
 *
 * ONE router: every destination is originated via `stack.tcp.connect` and lwIP
 * routes it — a LAN destination switches across the bridge to the target guest;
 * an off-LAN destination is forwarded out the wan0 TUN and re-originated by the
 * slirp terminator as a Wisp stream (js/vnet/wan/). There is no separate Wisp
 * path: names resolve through the gateway resolver (hostResolve), the resulting
 * literal IP is handed to the stack, and the stack decides the route.
 *
 * `host` may be a hostname or a dotted IP. Rejects when the network is down,
 * when an off-LAN destination has no internet uplink, or when a name can't be
 * resolved. Loopback (`127.0.0.1` / `localhost` / `::1`) is rewritten to the
 * gateway by classifyDest — same "this pc" meaning Executor/Flynn use.
 */
/** Bound on stack.tcp.connect. lwIP hairpin/WAN connects that never complete
 *  (nothing listening, black-hole route) would otherwise park a sync guest
 *  forever — Flynn's TCPActiveOpen freezes the whole Mac UI. Slightly above
 *  Flynn's default 10s ULP timeout so a healthy connect still wins. */
const HOST_CONNECT_MS = 15_000;

export async function hostConnect(host: string, port: number): Promise<HostSocket> {
  if (!enabled || !stack) throw new Error("vnet: network is down");
  const cidr = parseCidr(config.gatewayCidr);
  const dest = classifyDest(host, destClassifier());
  if (dest.kind === "reject") {
    // Foreign keyed-overlay v6 — never egress from a host socket (would loop
    // divert-only traffic through the relay). Host-side cross-pc dials are
    // future work; guests already reach these via the TUN divert.
    throw new Error(`vnet: destination not routable from host sockets: ${host}`);
  }
  if (dest.kind === "lan6") {
    return hostConnect6(dest.ip, port);
  }
  let ip: string;
  if (dest.kind === "lan") {
    ip = dest.ip;
  } else {
    // On-demand dial: an off-LAN connect with the uplink off is a real
    // internet-access attempt, so pop the same one-time cross-guest consent
    // prompt (#694) the DNS path uses. hostConnect is the first internet touch
    // for a runtime that never hit vnet's DNS handler, so the offer lives here
    // too. Already-decided (enabled or previously declined) resolves without a
    // prompt; a decline leaves wanHandle null and we surface "no uplink".
    // Off-LAN IPv6 literals can't be dialed from a host socket: the vendored
    // tcpip.mjs stack.tcp.connect only parses IPv4 (see slirp-originate.ts).
    if (parseV6Literal(dest.host)) {
      throw new Error(`vnet: IPv6 WAN connect unsupported from host sockets: ${dest.host}`);
    }
    // Proxy-zone names resolve to the gateway without wan0 (hostResolve).
    // Real internet names still need the uplink consent / wanHandle path.
    if (looksLikeProxyZoneName(dest.host)) {
      const resolved = await hostResolve(dest.host);
      if (!resolved) throw new Error(`vnet: cannot resolve ${dest.host}`);
      ip = resolved;
    } else {
      await ensureUplink(dest.host);
      if (!wanHandle) throw new Error("vnet: no internet uplink");
      // Resolve the name to a literal so the stack routes it out wan0 (its own
      // resolver points at 127.0.0.1 by default and can't reach the gateway DNS).
      const resolved = ipLiteral(dest.host) ? dest.host : await hostResolve(dest.host);
      if (!resolved) throw new Error(`vnet: cannot resolve ${dest.host}`);
      ip = resolved;
    }
  }
  // Host services (shell-server :23/:22, 9P, /Ctl, …) listen via registerService.
  // A connect TO the gateway's own address from a socket that also originates
  // there never completes — lwIP won't handshake with itself (same class of
  // bug as DNS-to-own-IP). Guests on a real lease reach those listeners fine;
  // hostConnect (Wine / ash / curl) short-circuits to the service handler with
  // a paired stream. classifyDest already rewrote 127.0.0.1/localhost → gateway,
  // so this path covers both the literal gateway and "localhost" dials.
  if (ip === cidr.ip) {
    return adaptByteStream(services.connectLocalService(port));
  }
  const duplexP = stack.tcp.connect({ host: ip, port });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = await Promise.race([
    duplexP.then((d) => ({ ok: true as const, d })),
    new Promise<{ ok: false }>((resolve) => {
      timer = setTimeout(() => resolve({ ok: false }), HOST_CONNECT_MS);
    }),
  ]);
  if (timer) clearTimeout(timer);
  if (!timedOut.ok) {
    // Best-effort abort of the still-pending connect so it doesn't leak a
    // half-open stream if lwIP eventually answers.
    duplexP
      .then((d) => {
        try {
          void d.readable.cancel();
        } catch {
          /* ignore */
        }
        try {
          void d.writable.close();
        } catch {
          /* ignore */
        }
      })
      .catch(() => {});
    throw new Error(`vnet: connect to ${ip}:${port} timed out`);
  }
  return adaptByteStream(timedOut.d);
}

/**
 * Connected UDP for Wine SOCK_DGRAM (Phase 2). Opens stack.udp, sends every
 * `send()` to host:port, and delivers inbound payloads whose source matches
 * (best-effort — unmatched datagrams are dropped). Same HostSocket shape as
 * TCP so createSockServicer can reuse attachStream.
 */
/**
 * Host-side TCP connect to an ON-LAN IPv6 destination (this pc's keyed /64 or
 * the legacy shared ULA). The vendored tcpip.mjs stack.tcp.connect cannot
 * dial v6 (IPv4-only parser + 4-byte create_tcp_connection — audited in
 * slirp-originate.ts), so the connect is a host-originated TCP injected onto
 * the wan0 TUN via the slirp originator; lwIP routes it across the bridge to
 * the guest. `<prefix>::1` (the gateway's own v6) hairpins to the local
 * service table like the v4 gateway does. Requires the TUN terminator (wan
 * uplink or yore6 sink) to be up; the source address is this pc's identity
 * /128 (off-LAN for the guest, so replies route back out the TUN).
 */
async function hostConnect6(ipText: string, port: number): Promise<HostSocket> {
  // Gateway hairpin (`<prefix>::1` — and the legacy fdcb:0:0:2::1).
  try {
    const gw6 = parseCidr6(activeCidr6()).ip;
    if (formatIp(parseIpv6Text(ipText)) === formatIp(parseIpv6Text(gw6))) {
      return adaptByteStream(services.connectLocalService(port));
    }
  } catch {
    /* fall through to the guest path */
  }
  const orig = getOriginator();
  if (!orig) throw new Error("vnet: no IPv6 path (wan0 TUN terminator is down)");
  const me = identityPubkeySync();
  if (!me) throw new Error("vnet: no identity for an IPv6 source address");
  const src = parseIpv6Text(toIpv6(IDENTITY_YORE, me));
  const duplex = await orig.connect6({ srcIp: src, dstIp: parseIpv6Text(ipText), dstPort: port });
  return adaptByteStream(duplex);
}

export async function hostUdpConnect(host: string, port: number): Promise<HostSocket> {
  if (!enabled || !stack) throw new Error("vnet: network is down");
  const dest = classifyDest(host, destClassifier());
  if (dest.kind === "lan6" || dest.kind === "reject") {
    throw new Error(`vnet: IPv6 UDP not supported from host sockets: ${host}`);
  }
  let ip: string;
  if (dest.kind === "lan") {
    ip = dest.ip;
  } else {
    await ensureUplink(dest.host);
    if (!wanHandle) throw new Error("vnet: no internet uplink");
    const resolved = ipLiteral(dest.host) ? dest.host : await hostResolve(dest.host);
    if (!resolved) throw new Error(`vnet: cannot resolve ${dest.host}`);
    ip = resolved;
  }
  type UdpDatagram = { host: string; port: number; data: Uint8Array };
  type UdpSock = {
    readable: ReadableStream<UdpDatagram>;
    writable: WritableStream<UdpDatagram>;
    close?: () => Promise<void>;
  };
  const udpApi = stack.udp as { open: (opts?: { port?: number }) => Promise<UdpSock> };
  const raw = await udpApi.open();
  const writer = raw.writable.getWriter();
  const reader = raw.readable.getReader();
  let closed = false;
  const sock: HostSocket = {
    onData: null,
    onClose: null,
    send(bytes) {
      writer.write({ host: ip, port, data: bytes }).catch(() => {});
    },
    close() {
      if (closed) return;
      closed = true;
      writer.close().catch(() => {});
      reader.cancel().catch(() => {});
      void raw.close?.();
    },
  };
  queueMicrotask(async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        if (!value) continue;
        // Connected filter — accept replies from the peer (or any, if WAN NAT
        // rewrites the source). Prefer exact host+port match.
        if (value.host === ip && value.port === port) {
          sock.onData?.(value.data);
        } else if (value.port === port) {
          sock.onData?.(value.data);
        }
      }
      if (!closed) sock.onClose?.(false);
    } catch {
      if (!closed) sock.onClose?.(true);
    }
  });
  return sock;
}

/** True for a strict dotted-quad IPv4 literal (each octet ≤ 255). */
function ipLiteral(host: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host.trim());
  return !!m && m.slice(1).every((o) => Number(o) <= 255);
}

/** Bring the wan uplink up on demand (consent + dial), idempotent. */
async function ensureUplink(name: string): Promise<void> {
  if (!wanHandle) await maybeOfferUplinkOnEgress(name);
}
