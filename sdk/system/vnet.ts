// index.js — the self-contained virtual network service (sdk/system/vnet/internal).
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
import { systemPreference } from "../platform/system-preferences.ts";
import * as tcpip from "../../vendor/tcpip/tcpip.mjs";
import { HostScopeError, HostScopeRegistry } from "./vnet/internal/scope-registry.ts";
import {
  DEFAULT_CONFIG,
  parseCidr,
  parseCidr6,
  dhcpServeOptions,
  validateConfig,
  resolveGatewayCidr6,
  storedConfig,
  GATEWAY_CIDR6_AUTO,
  LEGACY_GATEWAY_CIDR6,
} from "./vnet/internal/config.ts";
import { toIpv6, matches, IDENTITY_YORE } from "./vnet/internal/yore6-addr.ts";
import { getIdentity, getIdentitySync } from "./neighbors/identity.ts";
import { formatIp, parseIpv6Text } from "./vnet/internal/wan/codecs.ts";
import type { VnetConfig } from "./vnet/internal/config.ts";
import { makeSlot } from "./vnet/internal/tap-pool.ts";
import { frameDebugOn, logFrame, refreshFrameDebug } from "./vnet/internal/frame-debug.ts";
import { checkStationMac } from "./vnet/internal/station-mac.ts";
import {
  createAddrLearner,
  type AddrLearner,
  type AddrLearnEntry,
} from "./vnet/internal/addr-learn.ts";
import { readLocalStorage, writeLocalStorage } from "../platform/storage.ts";
import { loadEnabledPref, persistEnabled } from "./vnet/internal/enabled-pref.ts";
import { resolveVmLabel } from "./vnet/internal/vm-names.ts";
import { adaptByteStream, type HostSocket } from "./vnet/internal/host-socket.ts";
import * as services from "./vnet/internal/services.ts";
import { emit } from "./bus.ts";
import { enableWan, type WanHandle } from "./vnet/internal/wan/wan.ts";
import {
  enableProxy,
  disableProxy,
  answerProxyDns,
  looksLikeProxyZoneName,
  proxyStatus,
} from "./vnet/internal/proxy/index.ts";
import {
  loadWanPrefs,
  saveWanPrefs,
  type WanPrefs,
  looksLikeInternetName,
  macBytes,
  ipBytes,
  WAN_ROUTER_IP,
  WAN_ROUTER_MAC,
  WAN_ROUTER_IP6,
  WAN_LAN6_PREFIX,
  WAN_LAN6_PREFIX_LEN,
  WAN_DNS_UPSTREAM,
} from "./vnet/wan/config.ts";
import {
  CUSTOM_PROVIDER_ID,
  getProvider,
  validateWispUrl,
  type ResolvedProvider,
} from "./vnet/internal/wan/providers.ts";
import {
  encodeQuery,
  parseFirstA,
  parseFirstAAAA,
  DNS_TYPE_A,
  DNS_TYPE_AAAA,
} from "./vnet/internal/wan/dns.ts";
import { dbg } from "./vnet/internal/wan/debug.ts";
import { withinTime } from "./vnet/internal/time-limit.ts";
import { heldAddress, inOwnNetworks, linkLocalOf } from "./vnet/internal/own-side.ts";
import type { Opener } from "./vnet/internal/reach.ts";
import { attachYoreNetTun, type YoreNetTunHandle } from "./vnet/internal/yorenet-tun.ts";
import {
  createTailscaleController,
  type TailscaleConnectOptions,
  type TailscaleController,
} from "./vnet/internal/tailscale/tun.ts";
import {
  defaultTailscaleStatus,
  loadTailscalePrefs,
  normalizeTailscaleHostname,
  saveTailscalePrefs,
  type TailscaleStatus,
} from "./vnet/internal/tailscale/types.ts";
import type {
  TailscaleEngineCallbacks,
  TailscaleEngineClient,
} from "../platform/vendors/tailscale.ts";
import { isOscarHijackName } from "./chat-proxy/internal/oscar-hosts.ts";
import { vnetWorkerTransport } from "./vnet/internal/transport.ts";

/** A paired readable/writable of ethernet frames (a tap) or bytes (a TCP conn). */
type StreamPair = { readable: ReadableStream<Uint8Array>; writable: WritableStream<Uint8Array> };
// The pinned lwIP connection also owns full-duplex shutdown.
type TcpConnection = StreamPair & {
  close(): Promise<void>;
  /** This side's end and the other's. */
  readonly local?: { address: string; port: number };
  readonly remote?: { address: string; port: number };
};

interface NetworkInterface {
  readonly addresses: readonly string[];
  readonly mtu: number;
  addAddress(cidr: string): Promise<void>;
  removeAddress(cidr: string): Promise<void>;
  setMtu(mtu: number): Promise<void>;
  setRouterAdvertisements(
    options:
      | {
          prefixes: readonly {
            prefix: string;
            validLifetime?: number;
            preferredLifetime?: number;
            initialOnly?: boolean;
          }[];
        }
      | { prefix: string }
      | null,
  ): Promise<void>;
}

/** A leasable network interface as tcpip.js hands it back (tap or bridge). */
type TapInterface = StreamPair & NetworkInterface;

/** Opaque bridge handle — only ever round-tripped back to interfaces.remove(). */
interface BridgeInterface extends NetworkInterface {
  readonly type: string;
}

type TunInterface = TapInterface & { readonly type: "tun" };

interface RouteHandle {
  dispose(): void;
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

interface UdpDatagram {
  host: string;
  port: number;
  local?: { address: string; port: number };
  data: Uint8Array;
}

interface UdpSocket {
  readonly local: { address: string; port: number };
  readonly readable: ReadableStream<UdpDatagram>;
  readonly writable: WritableStream<UdpDatagram>;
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
export interface NetworkStack {
  interfaces: {
    createTap(opts: { mac: string }): Promise<TapInterface>;
    createTun(opts: { ip?: string }): Promise<TunInterface>;
    createBridge(opts: {
      ports: TapInterface[];
      mac: string;
      ip: string;
    }): Promise<BridgeInterface | undefined>;
    remove(iface: BridgeInterface): Promise<void>;
  };
  /** Stops the stack: timers, pending work and every binding (fork #1). */
  dispose(): Promise<void>;
  routes: {
    add(opts: { destination: string; via: NetworkInterface; metric?: number }): RouteHandle;
    list(): readonly { destination: string }[];
    lookup(address: string): unknown;
    lookupOnInterface(address: string, netInterface: NetworkInterface): unknown;
  };
  udp: {
    open(opts?: { host?: string; port?: number }): Promise<UdpSocket>;
  };
  tcp: {
    listen(opts: {
      host?: string;
      port: number;
    }): Promise<AsyncIterable<TcpConnection> & { close(): Promise<void> }>;
    connect(opts: {
      host: string;
      port: number;
      interface?: NetworkInterface;
      /** Gives the attempt up, and what the stack holds for it. */
      signal?: AbortSignal;
    }): Promise<TcpConnection>;
  };
  ping: {
    createSession(opts: { host: string; timeout: number }): Promise<PingSession>;
  };
}

interface TcpipApi {
  createStack: () => Promise<NetworkStack>;
  createDhcp: (transport: NetworkStack["udp"]) => Promise<{
    serve(options: ReturnType<typeof dhcpServeOptions>): Promise<DhcpServer>;
  }>;
  createDns: (transport: NetworkStack["udp"]) => Promise<{
    serve(options: {
      host: string;
      request: ReturnType<typeof buildDnsRequestHandler>;
    }): Promise<unknown>;
  }>;
}
// The pinned vendor has no declarations. Check its export boundary before
// applying the transport signatures exercised by the real lwIP tests.
const rawTcpip: unknown = tcpip;
if (
  typeof rawTcpip !== "object" ||
  rawTcpip === null ||
  !("createStack" in rawTcpip) ||
  typeof rawTcpip.createStack !== "function" ||
  !("createDhcp" in rawTcpip) ||
  typeof rawTcpip.createDhcp !== "function" ||
  !("createDns" in rawTcpip) ||
  typeof rawTcpip.createDns !== "function"
) {
  throw new Error("tcpip is missing its transport factories");
}
const { createStack, createDhcp, createDns } = rawTcpip as TcpipApi;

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
const STORE_KEY = systemPreference("yore.vnet.config");

let config: VnetConfig = loadConfig();
let stack: NetworkStack | null = null;
// Calls and awaits can replace the shared stack after a caller narrowed it.
function currentStack(): NetworkStack | null {
  return stack;
}
let hostScopes: HostScopeRegistry<NetworkInterface> | null = null;
let bridge: BridgeInterface | null = null;
let dhcpServer: DhcpServer | null = null;
// The optional Wisp terminator handle. Route selection never reads this;
// default-gateway state comes from the FIB's ordinary /0 entry.
let wanHandle: WanHandle | null = null;
/** Raw YoreNet TUN pump. */
let yoreNetTunHandle: YoreNetTunHandle | null = null;
/** Optional Tailscale L3 TUN controller (lazy-loaded Go/WASM worker). */
let tailscaleController: TailscaleController | null = null;
let testTailscaleClientFactory:
  | ((callbacks: TailscaleEngineCallbacks) => TailscaleEngineClient)
  | null = null;

/** Test seam: inject a fake Tailscale engine client before enable()/connectTailscale(). */
export function setTailscaleClientFactoryForTests(
  factory: ((callbacks: TailscaleEngineCallbacks) => TailscaleEngineClient) | null,
): void {
  testTailscaleClientFactory = factory;
}
/** The identity installed on the current TUN, which may differ from a record
 * loaded later in the session. */
let liveYoreIdentity: string | null = null;
let routeHandles: RouteHandle[] = [];
// The last provider-resolve error (e.g. a bad Puter token) — surfaced in
// getStatus() so the panel can show why the uplink didn't come up. The LAN
// still comes up when the uplink can't; a failed uplink is non-fatal.
let wanError: string | null = null;
let enabled = false;
// enable() and disable() are long async sequences, and `enabled` flips partway
// through enable() — before its guest services and host-service listeners are
// attached. Callers overlap them: boot's restore() is fire-and-forget, VM boots
// enable transiently, setConfig() and the uplink consent re-cycle the stack.
// Overlapped, a disable()+enable() landing in an earlier enable()'s tail left
// that tail attaching every listener to the DEAD stack and marking it
// listening, so the fresh stack's attachAll skipped them and guests got a RST
// (keyed-prefix-slaac under CI load); two concurrent enable()s built two
// stacks. Every transition runs to completion, in call order, on this chain.
let lifecycle: Promise<void> = Promise.resolve();
let enableGeneration = 0;
const enableCancelled = new Error("vnet enable cancelled");
function serializeLifecycle(step: () => Promise<void>): Promise<void> {
  const run = lifecycle.then(step);
  lifecycle = run.catch(() => {});
  return run;
}
const ports = new Map<string, PortRecord>();
let nextPortId = 1;

function hasDefaultGateway(): boolean {
  return stack?.routes.list().some((route) => route.destination === "0.0.0.0/0") ?? false;
}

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
let tapPool: Array<ReturnType<typeof makeSlot<TapInterface>>> = [];
/** The pool taps' own hardware addresses: 52:54:00:cb:02:01 … :08. */
const poolTapMac = (i: number) => `52:54:00:cb:02:${String(i + 1).padStart(2, "0")}`;

// HOST STATION PORT — one more bridge tap, created with the pool and reserved
// for a station that runs on the host (a protocol engine in a worker that
// speaks on the LAN as a peer of the guests). It never takes a guest slot, so
// guests keep all POOL_SIZE. Like a pool tap it lives as long as the stack and
// is leased, never removed; the station's registration outlives a
// disable()/enable() cycle and is re-leased on enable. See addHostPort().
const HOST_TAP_MAC = "52:54:00:cb:03:01";
let hostSlot: ReturnType<typeof makeSlot<TapInterface>> | null = null;
interface HostStationRecord {
  id: string;
  mac: string;
  stream: StreamPair;
  release: (() => void) | null;
}
let hostStation: HostStationRecord | null = null;

function loadConfig() {
  try {
    return storedConfig(readLocalStorage(STORE_KEY));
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
    writeLocalStorage(STORE_KEY, JSON.stringify(config));
  } catch {}
}
export { loadEnabledPref };
function announce() {
  emit(TOPIC_VNET_STATE, getStatus());
}

export function getConfig() {
  const remote = vnetWorkerTransport();
  if (remote) return remote.getConfig();
  return { ...config };
}
export function isEnabled() {
  const remote = vnetWorkerTransport();
  if (remote) return remote.isEnabled();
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

/**
 * Saves the Internet uplink's prefs and, when the network is up, re-cycles it
 * so enable() re-resolves the provider and rebuilds the wan tap. Returns an
 * error string, or null. A custom relay's URL is vetted here (a typo reads as
 * "that isn't a URL", not "the uplink failed"; what was typed is kept).
 */
export async function applyWanPrefs(prefs: WanPrefs): Promise<string | null> {
  const remote = vnetWorkerTransport();
  if (remote) return remote.applyWanPrefs(prefs);
  if (prefs.enabled && prefs.provider === CUSTOM_PROVIDER_ID) {
    const checked = validateWispUrl(prefs.custom?.url ?? "");
    if (!checked.ok) {
      saveWanPrefs(prefs);
      return checked.error;
    }
  }
  saveWanPrefs(prefs);
  if (!enabled) return null;
  try {
    await disable({ persist: false });
    await enable({ persist: false });
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

/** Current Tailscale client status snapshot. */
export function getTailscaleStatus(): TailscaleStatus {
  const remote = vnetWorkerTransport();
  if (remote) {
    const remoteStatus = remote.getStatus() as { tailscale?: TailscaleStatus | null } | null;
    return remoteStatus?.tailscale ?? defaultTailscaleStatus(loadTailscalePrefs());
  }
  return tailscaleController
    ? tailscaleController.status()
    : defaultTailscaleStatus(loadTailscalePrefs());
}

/**
 * Enable and connect Tailscale on the virtual network's `tailscale0` TUN.
 * Persists prefs even when the virtual network is currently disabled so the
 * next enable() brings Tailscale up automatically.
 */
export async function connectTailscale(opts: TailscaleConnectOptions = {}): Promise<string | null> {
  const remote = vnetWorkerTransport();
  if (remote) return remote.connectTailscale(opts);
  const current = loadTailscalePrefs();
  const hostname =
    opts.hostname !== undefined ? normalizeTailscaleHostname(opts.hostname) : current.hostname;
  if (opts.persist !== false) {
    saveTailscalePrefs({ enabled: true, hostname });
  }
  if (!enabled || !tailscaleController) {
    announce();
    return null;
  }
  try {
    tailscaleController.connect({ ...opts, hostname });
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

/** Authenticate an active (or freshly started) Tailscale session with an auth key. */
export async function loginTailscaleWithAuthKey(authKey: string): Promise<string | null> {
  const remote = vnetWorkerTransport();
  if (remote) return remote.loginTailscaleWithAuthKey(authKey);
  const trimmed = authKey.trim();
  if (!trimmed) return "Enter a Tailscale auth key.";
  if (!enabled || !tailscaleController) {
    return "Turn on the virtual network first.";
  }
  try {
    tailscaleController.loginWithAuthKey(trimmed);
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

/** Disconnect Tailscale while keeping saved machine keys for quick reconnect. */
export async function disconnectTailscale(): Promise<void> {
  const remote = vnetWorkerTransport();
  if (remote) {
    await remote.disconnectTailscale();
    return;
  }
  const current = loadTailscalePrefs();
  saveTailscalePrefs({ ...current, enabled: false });
  if (tailscaleController) {
    tailscaleController.disconnect();
  } else {
    announce();
  }
}

/** Sign out of Tailscale, clearing stored machine/node keys. */
export async function logoutTailscale(): Promise<void> {
  const remote = vnetWorkerTransport();
  if (remote) {
    await remote.logoutTailscale();
    return;
  }
  const current = loadTailscalePrefs();
  saveTailscalePrefs({ ...current, enabled: false });
  if (tailscaleController) {
    tailscaleController.logout();
  } else {
    const { clearTailscaleStateStore } = await import("./vnet/internal/tailscale/state-store.ts");
    clearTailscaleStateStore();
    announce();
  }
}

export async function setConfig(next: VnetConfig) {
  const remote = vnetWorkerTransport();
  if (remote) {
    await remote.setConfig(next);
    return;
  }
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
export function enable({ persist: persistPref = true }: { persist?: boolean } = {}): Promise<void> {
  const remote = vnetWorkerTransport();
  if (remote) return remote.enable({ persist: persistPref });
  if (persistPref) persistEnabled(true);
  const generation = enableGeneration;
  return serializeLifecycle(async () => {
    if (generation !== enableGeneration) return;
    try {
      await enableNow(generation);
    } catch (error) {
      try {
        await disableNow();
      } catch (cleanupError) {
        throw new AggregateError(
          error === enableCancelled ? [cleanupError] : [error, cleanupError],
          "Virtual network startup cleanup failed",
        );
      }
      if (error !== enableCancelled) throw error;
    }
  });
}

async function enableNow(generation: number) {
  if (enabled) return;
  const checkCurrent = () => {
    if (generation !== enableGeneration) throw enableCancelled;
  };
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
  checkCurrent();
  const cidr6Text = resolveGatewayCidr6(config, identityPubkeySync());
  liveCidr6 = cidr6Text;

  // tcpip.js is vendored/minified with no shipped .d.ts (see the NetworkStack
  // comment above) — cast once at this boundary, then everything below reads
  // through our own hand-declared interface.
  const netStack = await createStack();
  stack = netStack;
  checkCurrent();
  routeHandles = [];

  // The tap pool + bridge, created ONCE for this stack's lifetime (see the
  // TAP POOL note in the header — the live stack never removes an interface).
  tapPool = [];
  for (let i = 0; i < POOL_SIZE; i++) {
    const tap = await netStack.interfaces.createTap({ mac: poolTapMac(i) });
    tapPool.push(makeSlot(tap));
    checkCurrent();
  }
  const stationSlot = makeSlot(await netStack.interfaces.createTap({ mac: HOST_TAP_MAC }));
  hostSlot = stationSlot;
  checkCurrent();

  // The wan0 uplink is an OPT-IN L3 TUN (a routed interface, NOT a bridge port).
  // With a non-zero IP + /0 netmask it is lwIP's catch-all default route, so
  // every off-LAN guest packet — which the guest sends to the gateway (10.0.2.1)
  // per its DHCP default route — is FORWARDED out the TUN as raw IP, where the
  // slirp terminator re-originates it as a Wisp stream (see ./wan/). On by
  // default (until the user turns it off). This replaces the old bridged-slirp-tap
  // design (pc#714), which never received guest frames: that slirp answered as
  // its tap's OWN hardware address, and lwIP's bridge hands a unicast for any
  // port's own address to the CPU, by design (bridgeif_is_local_mac; see
  // bridge-unicast.test.ts). Unicast between guests' own MACs IS switched —
  // see sdk/system/vnet/internal/bridge-switching.test.ts.
  //
  // The provider is resolved HERE (not cached in prefs): a Puter relay token is
  // short-lived, so we re-mint it on each enable(). A resolve failure (bad token,
  // provider unreachable) is non-fatal — the LAN comes up without the uplink and
  // the reason is stashed in wanError for the panel.
  const wanPrefs = loadWanPrefs();
  wanError = null;
  let wanResolved: ResolvedProvider | null = null;
  const wanLabel = getProvider(wanPrefs.provider)?.label ?? wanPrefs.provider;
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
  // Each external path gets its own L3 interface. Route selection is entirely
  // in tcpip.js/lwIP's FIB: YoreNet owns two IPv6 prefixes, while Wisp installs
  // ordinary /0 routes only for the lifetime of an enabled clearnet adapter.
  checkCurrent();
  await enableProxy();
  checkCurrent();
  const yoreTun = await netStack.interfaces.createTun({});
  await yoreTun.setMtu(1280);
  const identity = identityPubkeySync();
  if (identity) {
    await yoreTun.addAddress(`${toIpv6(IDENTITY_YORE, identity)}/128`);
  }
  routeHandles.push(
    netStack.routes.add({ destination: "fdcb:0:9::/48", via: yoreTun }),
    netStack.routes.add({ destination: "fdcb:a000::/20", via: yoreTun }),
  );
  yoreNetTunHandle = attachYoreNetTun(yoreTun);

  const tsTun = await netStack.interfaces.createTun({});
  await tsTun.setMtu(1280);
  tailscaleController = createTailscaleController({
    tun: tsTun,
    addRoute: (destination) => netStack.routes.add({ destination, via: tsTun }),
    ownNetwork: () => ({ gatewayCidr: config.gatewayCidr, gatewayCidr6: activeCidr6() }),
    openPort: services.tailnetMayReach,
    onChange: () => {
      if (enabled) announce();
    },
    createClient: testTailscaleClientFactory ?? undefined,
  });

  let wanTun: TunInterface | null = null;
  if (wanResolved) {
    wanTun = await netStack.interfaces.createTun({});
    await wanTun.addAddress(`${WAN_ROUTER_IP}/32`);
    await wanTun.addAddress(`${formatIp(wanUla6Bytes(cidr6Text))}/128`);
    routeHandles.push(
      netStack.routes.add({ destination: "0.0.0.0/0", via: wanTun }),
      netStack.routes.add({ destination: "::/0", via: wanTun }),
    );
  }

  bridge =
    (await netStack.interfaces.createBridge({
      ports: [...tapPool.map((s) => s.tap), stationSlot.tap],
      mac: GW_MAC,
      ip: `${gw}/${String(prefix)}`,
    })) ?? null;

  if (bridge) {
    await bridge.addAddress(cidr6Text);
    // tcpip.js creates the bridge's EUI-64 link-local address in lwIP, but
    // that implicit address does not install a route in its JS route table.
    // Scoped host connections need this on-link route on the LAN interface.
    routeHandles.push(netStack.routes.add({ destination: "fe80::/64", via: bridge }));
    const cidr6 = parseCidr6(cidr6Text);
    if (config.routerAdvertisementsEnabled) {
      const prefixes: Array<{
        prefix: string;
        validLifetime?: number;
        preferredLifetime?: number;
        initialOnly?: boolean;
      }> = [{ prefix: `${cidr6.networkText}/${String(cidr6.prefix)}` }];
      const legacy = parseCidr6(LEGACY_GATEWAY_CIDR6);
      if (cidr6.networkText !== legacy.networkText) {
        prefixes.push({
          prefix: `${legacy.networkText}/${String(legacy.prefix)}`,
          validLifetime: 0,
          preferredLifetime: 0,
          initialOnly: true,
        });
      }
      await bridge.setRouterAdvertisements({
        prefixes,
      });
    }
  }

  // DHCP: createDhcp(transport) → { serve(options) }. The default route
  // (option 3), server identity (54), and DNS (6) all point at the lwIP gateway
  // (10.0.2.1): the guest sends off-LAN traffic to the gateway, which forwards
  // it out the wan0 TUN — no separate router address is advertised (pc#714).
  // Opt-out via "Enable DHCP Server" on the TCP/IP panel — this host is a
  // router; the server is a feature, not an always-on assumption.
  if (config.dhcpServerEnabled) {
    const dhcp = await createDhcp(netStack.udp);
    dhcpServer = await dhcp.serve(dhcpServeOptions(config));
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
  await dns.serve({
    host: gw,
    request: buildDnsRequestHandler(config, cidr6Text),
  });

  // Bring the uplink / yore6 sink up now that the TUN is a live routed interface.
  if (wanTun && wanResolved) {
    const cidr = parseCidr(config.gatewayCidr);
    const cidr6 = parseCidr6(cidr6Text);
    wanHandle = enableWan(wanTun, {
      url: wanResolved.url,
      label: wanLabel,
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
      // Re-announce vnet state whenever the relay connection changes phase
      // (dialing, ready, waiting, idle): the control panel's status and the
      // shell's dial toast (shell/internet-toast.ts) both follow it.
      onStatusChange: () => {
        if (enabled) announce();
      },
    });
  }

  checkCurrent();
  const scopes = new HostScopeRegistry<NetworkInterface>();
  if (bridge) scopes.add("lan", bridge);
  scopes.add("yorenet", yoreTun);
  scopes.add("tailscale", tsTun);
  if (wanTun) scopes.add("wan", wanTun);
  hostScopes = scopes;
  liveYoreIdentity = identity;
  enabled = true;

  // Re-attach any ports registered while disabled.
  refreshFrameDebug();
  for (const p of ports.values()) {
    attachPort(p);
  }
  if (hostStation) leaseHostStation(hostStation);

  // Host services (the 9P VFS export, the /Ctl desktop-control bridge, …):
  // make sure the built-ins are registered, then start their listeners on the
  // fresh stack. Best-effort — a service failure must not take the LAN down.
  // guest-services is dynamic-imported so this module stays importable without
  // dragging the desktop seams (clipboard/notify/vfs) in at load time.
  // Register and attach are separate so a headless/DOM-less ensureGuestServices
  // failure still leaves liveStack set for later registerService callers
  // (shell-server, tests).
  try {
    await (await import("./vnet/internal/guest-services.ts")).ensureGuestServices();
  } catch (err) {
    console.warn("vnet: guest services registration failed:", err);
  }
  checkCurrent();
  try {
    await services.attachAll(netStack, isOwnAddress);
  } catch (err) {
    console.warn("vnet: host services failed to attach:", err);
  }

  checkCurrent();
  announce();
}

/**
 * Take the stack down.
 * @param {{ persist?: boolean }} [opts] persist (default true) clears the saved
 *   enabled-preference. See enable() for the persist:false case.
 */
export function disable({
  persist: persistPref = true,
}: { persist?: boolean } = {}): Promise<void> {
  const remote = vnetWorkerTransport();
  if (remote) return remote.disable({ persist: persistPref });
  if (persistPref) persistEnabled(false);
  // Invalidate queued/in-flight startup before its next publication, even while
  // the serialized cleanup is waiting for that startup to release its resources.
  enableGeneration++;
  return serializeLifecycle(disableNow);
}

async function disableNow() {
  if (!stack && !enabled && liveCidr6 === null) return;
  const closingStack = stack;
  const closingWan = wanHandle;
  const closingTun = yoreNetTunHandle;
  const closingTailscale = tailscaleController;
  const closingRoutes = routeHandles;
  // Retire public admission before any cleanup callback can reenter the service.
  enabled = false;
  hostScopes?.retire();
  hostScopes = null;
  wanHandle = null;
  yoreNetTunHandle = null;
  tailscaleController = null;
  liveYoreIdentity = null;
  routeHandles = [];
  const failures: unknown[] = [];
  const release = async (stop: () => void | Promise<void>) => {
    try {
      await stop();
    } catch (error) {
      failures.push(error);
    }
  };
  for (const p of ports.values())
    await release(() => {
      detachFromSlot(p);
    });
  tapPool = [];
  const station = hostStation;
  if (station) {
    await release(() => station.release?.());
    station.release = null;
  }
  hostSlot = null;
  await release(() => closingWan?.disable());
  await release(() => closingTun?.close());
  await release(() => closingTailscale?.dispose());
  await release(async () => {
    const overlay = await import("./neighbors/internal/overlay.ts");
    overlay.clearOverlayFlowState();
  });
  for (const route of closingRoutes)
    await release(() => {
      route.dispose();
    });
  await release(disableProxy);
  await release(services.detachAll);

  // Whole-stack disposal owns DHCP/DNS sockets, service listeners, interface
  // pumps, pending operations, WASM references and the packet-processing timer.
  // It must run even if any independent service above failed to release.
  await release(() => closingStack?.dispose());
  stack = null;
  bridge = null;
  dhcpServer = null;
  wanError = null;
  liveCidr6 = null;
  await release(announce);
  if (failures.length) throw new AggregateError(failures, "Virtual network cleanup failed");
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
async function maybeOfferDefaultGateway(name: string) {
  if (hasDefaultGateway() || egressConsentBusy || egressPrompted) return;
  egressConsentBusy = true;
  try {
    const consent = await import("./vnet/internal/wan/consent.ts");
    if (consent.uplinkConsentDecided()) {
      egressPrompted = true; // already enabled or previously declined
      return;
    }
    egressPrompted = true;
    const consented = await consent.promptUplinkConsent(name);
    if (consented && enabled && !hasDefaultGateway()) {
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
  connect: (host: string, port: number) => Promise<HostSocket> = (host, port) =>
    hostConnect(host, port, "desktop"),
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
          if (chunks.length === 1) {
            const only = chunks[0];
            if (!only) throw new Error("DNS response chunk is missing");
            return only;
          }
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
            const high = b[0],
              low = b[1];
            if (high === undefined || low === undefined)
              throw new Error("DNS response length prefix is incomplete");
            expected = (high << 8) | low;
          }
          if (expected >= 0 && total >= expected + 2) finish(joined().subarray(2, 2 + expected));
        };
        sock.onClose = () => {
          finish(null);
        };
        const timer = setTimeout(() => {
          finish(null);
        }, timeoutMs);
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
  if (!hasDefaultGateway()) return null;
  try {
    dbg("dns forward (tcp, via stack)", name, "type", qtype, "→", WAN_DNS_UPSTREAM);
    const resp = await dnsQueryOverStack(name, 5000, undefined, qtype);
    const answer =
      qtype === DNS_TYPE_AAAA
        ? resp
          ? parseFirstAAAA(resp)
          : null
        : resp
          ? parseFirstA(resp)
          : null;
    if (
      answer &&
      inOwnNetworks(answer.ip, { gatewayCidr: config.gatewayCidr, gatewayCidr6: activeCidr6() })
    ) {
      dbg("dns refused: an Internet name led into Yore's own networks", name, answer.ip);
      return null;
    }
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

type DnsAddress = { ip: string; ttl: number; type: string };

/**
 * What Yore itself answers for a name: the zones of its services, the user's
 * own records and the names of the old AIM servers. Null when the name is
 * Yore's and there is no such address, undefined when it is not Yore's. This
 * computer (hostResolve) and its guests (the DNS server) both ask here first,
 * so nothing a neighbor calls itself and nothing on the Internet can answer
 * for one of these names.
 */
function answerOwnName(
  name: string,
  type: "A" | "AAAA",
  cfg: VnetConfig,
  cidr6Text: string,
): DnsAddress | null | undefined {
  const gatewayIp = parseCidr(cfg.gatewayCidr).ip;
  const gatewayIp6 = parseCidr6(cidr6Text).ip;
  if (isOscarHijackName(name)) {
    return { type, ip: type === "A" ? gatewayIp : gatewayIp6, ttl: 60 };
  }
  if (looksLikeProxyZoneName(name)) {
    // VM names for our own key resolve from the per-port learning table.
    // Foreign guest names are not advertised out of band.
    return (
      answerProxyDns(name, type, {
        gatewayIp,
        gatewayIp6,
        ownPubkey: identityPubkeySync() ?? undefined,
        resolveVmLabel: (label) => resolveVmLabel(label, getPortAddrs),
      }) ?? null
    );
  }
  const record = recordMap(cfg).get(name.toLowerCase().replace(/\.$/, ""));
  if (record === undefined) return undefined;
  const ip = normalizeIpLiteral(record);
  const recordType = ip?.includes(":") ? "AAAA" : "A";
  return ip && recordType === type ? { type, ip, ttl: 300 } : null;
}

/** The DNS server's answers for guests; undefined sends NXDOMAIN. */
function buildDnsRequestHandler(cfg: VnetConfig, cidr6Text: string) {
  return async ({ name, type }: { name: string; type: string }) => {
    dbg("dns query", name, type, "defaultGateway?", hasDefaultGateway());
    if (type !== "A" && type !== "AAAA") return undefined;
    const own = answerOwnName(name, type, cfg, cidr6Text);
    if (own !== undefined) {
      dbg("dns own name", name, type, "→", own?.ip ?? "NXDOMAIN");
      return own ?? undefined;
    }
    const tsAnswer = tailscaleController?.resolveDns(name, type);
    if (tsAnswer) {
      dbg("dns tailscale", name, type, "→", tsAnswer.ip);
      return tsAnswer;
    }
    if (tailscaleController?.isMagicDnsName(name)) {
      dbg("dns tailscale suffix miss → NXDOMAIN", name);
      return undefined;
    }
    if (!hasDefaultGateway()) {
      dbg("dns no default gateway → NXDOMAIN", name);
      // On-demand dial: the first off-LAN name lookup while the uplink is off is
      // the first real internet-access attempt — pop the one-time consent prompt.
      if (looksLikeInternetName(name)) void maybeOfferDefaultGateway(name);
      return undefined;
    }
    const answer = await forwardUpstream(name, type === "AAAA" ? DNS_TYPE_AAAA : DNS_TYPE_A);
    if (answer) {
      dbg("dns answer", name, "→", answer.ip);
      return answer;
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
      `vnet: no free tap slot for ${p.id} (pool of ${String(POOL_SIZE)} in use) — queued for the next free slot`,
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
  const id = `port${String(n)}`;
  const mac = opts.mac || `52:54:00:cb:01:${String(n).padStart(2, "0")}`;
  // Passive address learning (plan L5): tee every guest→bridge frame through
  // the learner ONCE, here — the wrapped readable is what gets leased, so a
  // stack re-cycle (disable/enable re-leases the same PortRecord) never
  // re-pipes an already-locked stream. learn() bails immediately on non-IP
  // ethertypes, so the hot path stays cheap.
  const learner = createAddrLearner();
  const wayIn = services.openWayIn("guest");
  const learned = {
    readable: stream.readable.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(frame, controller) {
          try {
            learner.learn(frame);
          } catch {
            /* learning must never break the frame path */
          }
          // Noted before the stack has it, and only while the machine is here:
          // the listeners know a guest by this.
          wayIn.frame(frame);
          if (frameDebugOn()) logFrame(id, frame);
          controller.enqueue(frame);
        },
      }),
    ),
    writable: stream.writable,
  };
  const p = { id, stream: learned, mac, release: null, waiting: false, learner };
  ports.set(id, p);
  refreshFrameDebug();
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
      wayIn.close();
      ports.delete(id);
      pumpWaiting();
      announce();
    },
  };
}

function leaseHostStation(station: HostStationRecord) {
  if (!hostSlot || station.release) return;
  station.release = hostSlot.lease(station.stream);
}

/**
 * Attach a HOST station to the LAN on the bridge port reserved for it: a peer
 * of the guests that runs on the host (a protocol engine in a worker), not a
 * guest. It is just a port. Frames the station writes enter the bridge and are
 * switched or flooded like a guest's; frames for its MAC, broadcast, multicast
 * and unknown unicast come back. vnet reads no ethertype for it.
 *
 * - **Guest slots are untouched:** the station has a tap of its own beside the
 *   pool, so all POOL_SIZE guest slots stay free for VMs.
 * - **`mac` is required:** the address the station transmits from. It may not
 *   be the gateway's, a pool tap's or the station tap's own hardware address
 *   (lwIP hands a unicast for any of those to the gateway stack, never to the
 *   port), nor a group address; such a MAC throws. Only this declared address
 *   is checked.
 * - **One station at a time:** a second call while one is registered throws,
 *   whether or not the network is up. `detach()` frees it (idempotent).
 * - **Survives a stack re-cycle:** registered while disabled, it attaches on
 *   the next enable(); a disable()/enable() releases and re-leases it.
 * - **Not a guest in status:** it is not in `getStatus().ports` and gets no
 *   address learning, so it never appears in the VM roster, VM DNS names or
 *   the reach policy's guest lookup. `getStatus().hostStation` reports it.
 */
export function addHostPort(
  stream: { readable: ReadableStream<Uint8Array>; writable: WritableStream<Uint8Array> },
  opts: { mac: string },
): { id: string; detach(): void } {
  if (hostStation) {
    throw new Error(`vnet: a host station (${hostStation.mac}) is already attached`);
  }
  const reserved = [GW_MAC, HOST_TAP_MAC];
  for (let i = 0; i < POOL_SIZE; i++) reserved.push(poolTapMac(i));
  const mac = checkStationMac(opts.mac, reserved);
  const id = "host-station";
  refreshFrameDebug();
  // Wrapped ONCE here, never per lease: a re-lease after a stack re-cycle must
  // not re-pipe an already-locked stream (see addPort's learner note).
  const traced: StreamPair = {
    readable: stream.readable.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(frame, controller) {
          if (frameDebugOn()) logFrame(id, frame);
          controller.enqueue(frame);
        },
      }),
    ),
    writable: stream.writable,
  };
  const station: HostStationRecord = { id, mac, stream: traced, release: null };
  hostStation = station;
  if (enabled) leaseHostStation(station);
  announce();
  return {
    id,
    detach() {
      if (hostStation !== station) return;
      station.release?.();
      station.release = null;
      hostStation = null;
      announce();
    },
  };
}

export function getStatus() {
  const remote = vnetWorkerTransport();
  if (remote) return remote.getStatus() as ReturnType<typeof readLocalStatus>;
  return readLocalStatus();
}

function readLocalStatus() {
  const gw4Cfg = parseCidr(config.gatewayCidr).ip;
  const cidr6Text = activeCidr6();
  let gateway6: string | null = null;
  let prefix6 = `${WAN_LAN6_PREFIX}/${String(WAN_LAN6_PREFIX_LEN)}`;
  let wan6 = WAN_ROUTER_IP6;
  try {
    const v6 = parseCidr6(cidr6Text);
    gateway6 = v6.ip;
    prefix6 = `${v6.networkText}/${String(v6.prefix)}`;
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
    dhcpServerEnabled: config.dhcpServerEnabled,
    routerAdvertisementsEnabled: config.routerAdvertisementsEnabled,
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
      waiting: p.waiting,
      // Learned guest addresses behind this tap (plan L5), flattened across
      // MACs. Link-local v6 is deliberately omitted from the status shape —
      // the full per-MAC snapshot (incl. link-local) is getPortAddrs(id).
      addrs: flattenAddrs(p.learner.snapshot()),
    })),
    // The host station on its reserved port (addHostPort); not a guest.
    hostStation: hostStation ? { mac: hostStation.mac, attached: !!hostStation.release } : null,
    services: services.listServices(),
    // leases is Map<string, DhcpLease> where DhcpLease = { ip, mac, expiresAt }
    leases: dhcpServer?.leases ? [...dhcpServer.leases.values()].map(leaseShape) : [],
    // The opt-in Wisp uplink, null when not configured/enabled.
    wan: wanHandle ? wanHandle.status() : null,
    // Why the uplink didn't come up (e.g. a bad Puter token), else null.
    wanError,
    // Tailscale VPN client status (null-free snapshot for control panels).
    tailscale: tailscaleController
      ? tailscaleController.status()
      : defaultTailscaleStatus(loadTailscalePrefs()),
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

/** Local DNS records (name→ip) as a lowercased Map. */
function recordMap(cfg: VnetConfig): Map<string, string> {
  const m = new Map<string, string>();
  for (const r of cfg.dnsRecords || []) m.set(r.name.toLowerCase(), r.ip);
  return m;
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
 * Addresses and Yore's own names answer first, then the computers on YoreNet by
 * the name they are shown under; anything else uses the
 * configured resolver through the stack (bringing its default adapter up on
 * demand). Returns an IPv4/IPv6 literal or null. It never opens a side-channel
 * transport: DNS packets use the same FIB as every other packet.
 */
export async function hostResolve(host: string): Promise<string | null> {
  if (!enabled || !stack) return null;
  const name = host.trim();
  if (/^localhost\.?$/i.test(name)) return "127.0.0.1";
  const literal = normalizeIpLiteral(name);
  if (literal) return literal;
  // Only an address has a colon. One in a form that is not read here
  // (::ffff:10.0.2.1, fe80::1%2) is no name either: nobody is asked for it.
  if (name.includes(":")) return null;
  // A computer of YoreNet answers by its IPv6 address, everything else by IPv4.
  const ask = (type: "A" | "AAAA") => answerOwnName(name, type, config, activeCidr6());
  const own = looksLikeProxyZoneName(name) ? ask("AAAA") : (ask("A") ?? ask("AAAA"));
  if (own !== undefined) return own?.ip ?? null;
  const yoreAddress = await resolveYoreNetHost(name);
  if (yoreAddress) return yoreAddress;
  const tsAddress =
    tailscaleController?.resolveDns(name, "A")?.ip ??
    tailscaleController?.resolveDns(name, "AAAA")?.ip ??
    null;
  if (tsAddress) return tsAddress;
  if (tailscaleController?.isMagicDnsName(name)) return null;
  await ensureDefaultGateway(name);
  const answer = await forwardUpstream(name);
  return answer?.ip ?? null;
}

/** Resolve online YoreNet names/keys to their node /128. Routing remains a
 * separate FIB lookup after this function returns the literal address. A
 * computer's name is one label: a dotted name is never a neighbor's. */
async function resolveYoreNetHost(name: string): Promise<string | null> {
  if (/[.:]/.test(name)) return null;
  const me = getIdentitySync();
  const lobby = await import("./neighbors/internal/lobby.ts");
  const roster = lobby.isStarted() ? lobby.getRoster() : [];
  const keys = [me?.pubkey, ...roster.map((peer) => peer.pubkey)].filter(
    (key): key is string => typeof key === "string",
  );
  if (/^[0-9a-f]{64}$/i.test(name)) {
    const key = keys.find((candidate) => candidate.toLowerCase() === name.toLowerCase());
    return key ? toIpv6(IDENTITY_YORE, key) : null;
  }
  const { buildNameIndex, listingPeers } = await import("./neighbors/internal/peer-names.ts");
  const index = buildNameIndex(
    listingPeers(
      roster.map((peer) => ({ hostname: peer.hostname, pubkey: peer.pubkey })),
      me ? { hostname: me.hostname, pubkey: me.pubkey } : null,
    ),
  );
  for (const [displayName, peer] of index) {
    if (displayName.toLowerCase() === name.toLowerCase()) {
      return toIpv6(IDENTITY_YORE, peer.pubkey);
    }
  }
  return null;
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
 * slirp terminator as a Wisp stream (sdk/system/vnet/internal/wan/). There is no separate Wisp
 * path: names resolve through the gateway resolver (hostResolve), the resulting
 * literal IP is handed to the stack, and the stack decides the route.
 *
 * `host` may be a hostname or an IP literal. Rejects when the network is down,
 * when an off-LAN destination has no internet uplink, or when a name can't be
 * resolved. Loopback is an ordinary connected interface in lwIP.
 */
/** Bound on stack.tcp.connect. lwIP hairpin/WAN connects that never complete
 *  (nothing listening, black-hole route) would otherwise park a sync guest
 *  forever — Flynn's TCPActiveOpen freezes the whole Mac UI. Slightly above
 *  Flynn's default 10s ULP timeout so a healthy connect still wins. */
const HOST_CONNECT_MS = 15_000;

/** Whether the live stack holds this address itself: its loopback, those of its
 *  interfaces, and the one the LAN interface gave itself. */
const isOwnAddress = heldAddress(() => [
  linkLocalOf(GW_MAC),
  ...(hostScopes?.interfaces() ?? []).flatMap((netInterface) => netInterface.addresses),
]);

/** Names persist across rebuilds; indexes do not. A removed uplink has no index. */
export function getHostScopes(): readonly {
  name: "lan" | "yorenet" | "tailscale" | "wan0";
  index: number;
}[] {
  return (
    hostScopes?.list().map((scope) => ({
      name: scope.name === "wan" ? "wan0" : scope.name,
      index: scope.index,
    })) ?? []
  );
}

/**
 * Opens a TCP connection from this computer. `opener` says for whom (reach.ts):
 * this computer's own listeners answer by it, so a caller that runs somebody
 * else's program says so.
 */
export async function hostConnect(
  host: string,
  port: number,
  opener: Opener,
  scopeIndex?: number,
): Promise<HostSocket> {
  if (!enabled || !stack) throw new Error("vnet: network is down");
  const admittedStack = stack;
  const admittedScopes = hostScopes;
  const scopedInterface =
    scopeIndex === undefined ? undefined : admittedScopes?.resolve(scopeIndex);
  if (scopeIndex !== undefined && !scopedInterface) {
    throw new HostScopeError(`vnet: unknown or stale scope index ${String(scopeIndex)}`, "ENODEV");
  }
  const ip = await hostResolve(host);
  if (!ip) throw new Error(`vnet: cannot resolve ${host}`);
  if (scopeIndex === undefined && ip.includes(":")) {
    const address = parseIpv6Text(ip);
    const first = address[0],
      second = address[1];
    if (first === undefined || second === undefined)
      throw new Error("IPv6 parser returned an incomplete address");
    if (first === 0xfe && (second & 0xc0) === 0x80) {
      throw new HostScopeError(
        `vnet: IPv6 link-local destination ${ip} requires a scope`,
        "EINVAL",
      );
    }
  }
  let liveStack = currentStack();
  if (!liveStack) throw new Error("vnet: network is down");
  if (scopeIndex !== undefined) {
    if (!ip.includes(":")) {
      throw new HostScopeError("vnet: scope requires an IPv6 destination", "EINVAL");
    }
    if (!isEnabled() || liveStack !== admittedStack || admittedScopes !== hostScopes) {
      throw new HostScopeError("vnet: network changed while resolving scope", "ENODEV");
    }
    if (!scopedInterface) {
      throw new HostScopeError(
        `vnet: unknown or stale scope index ${String(scopeIndex)}`,
        "ENODEV",
      );
    }
    if (!liveStack.routes.lookupOnInterface(ip, scopedInterface)) {
      throw new HostScopeError(`vnet: no route to ${ip} on scope ${String(scopeIndex)}`, "ENODEV");
    }
  } else if (!liveStack.routes.lookup(ip)) {
    await ensureDefaultGateway(host);
    liveStack = currentStack();
    if (!liveStack?.routes.lookup(ip)) throw new Error(`vnet: no route to ${ip}`);
  }
  // A host-originated connection to this desktop's own YoreNet /128 or own
  // Tailscale IP must use the local listener instead of hairpinning through a TUN.
  const connectIp =
    scopeIndex === undefined && liveYoreIdentity && matches(IDENTITY_YORE, liveYoreIdentity, ip)
      ? "::1"
      : scopeIndex === undefined && tailscaleController?.isOwnTailscaleAddress(ip)
        ? ip.includes(":")
          ? "::1"
          : "127.0.0.1"
        : ip;
  // Every host TCP listener on this stack is registered through services, so a
  // port of this computer's nobody listens on is refused without asking. One
  // that does not answer this opener is refused the same way; the listener
  // checks for itself, whatever address led to it.
  if (isOwnAddress(connectIp) && !services.answersOnTcp(port, opener)) {
    throw connectError("ECONNREFUSED", ip, port);
  }
  const connectOn = liveStack;
  const attempt = (signal: AbortSignal) => {
    const connecting = connectOn.tcp.connect({
      host: connectIp,
      port,
      interface: scopedInterface,
      signal,
    });
    services.trackOpener(connectOn, opener, connecting);
    return connecting;
  };
  try {
    // One that is given up takes no place among the connections any more.
    const connection = await withinTime(attempt, {
      ms: HOST_CONNECT_MS,
      late: () => connectError("ETIMEDOUT", ip, port),
      discard: (made) => {
        adaptByteStream(made).close();
      },
    });
    return adaptByteStream(connection);
  } catch (error) {
    const { code } = error as { code?: string };
    if (code === "ECONNREFUSED" || code === "ETIMEDOUT" || code === "ENOBUFS") {
      throw connectError(code, ip, port);
    }
    throw error;
  }
}

/** Why a connection was not made. A shell or a program shows the message. */
function connectError(
  code: "ECONNREFUSED" | "ETIMEDOUT" | "ENOBUFS",
  ip: string,
  port: number,
): Error {
  const at = `${ip.includes(":") ? `[${ip}]` : ip}:${String(port)}`;
  const message = {
    ECONNREFUSED: `connection refused by ${at}`,
    ETIMEDOUT: `${at} did not answer`,
    ENOBUFS: "too many connections are open; close some and try again",
  }[code];
  return Object.assign(new Error(message), { code });
}

/** Opens a UDP socket from this computer to one host. `opener`: as hostConnect(). */
export async function hostUdpConnect(
  host: string,
  port: number,
  opener: Opener,
): Promise<HostSocket> {
  if (!enabled || !stack) throw new Error("vnet: network is down");
  const ip = await hostResolve(host);
  if (!ip) throw new Error(`vnet: cannot resolve ${host}`);
  let liveStack = currentStack();
  if (!liveStack) throw new Error("vnet: network is down");
  if (!liveStack.routes.lookup(ip)) {
    await ensureDefaultGateway(host);
    liveStack = currentStack();
    if (!liveStack?.routes.lookup(ip)) throw new Error(`vnet: no route to ${ip}`);
  }
  const raw = await liveStack.udp.open();
  services.noteUdpOpener(raw.local.port, opener);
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
      void raw.close();
    },
  };
  queueMicrotask(() => {
    void (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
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
    })();
  });
  return sock;
}

/** True for a strict dotted-quad IPv4 literal (each octet ≤ 255). */
function ipLiteral(host: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host.trim());
  return !!m && m.slice(1).every((o) => Number(o) <= 255);
}

function normalizeIpLiteral(host: string): string | null {
  const name = host.trim();
  if (ipLiteral(name)) return name;
  const unwrapped = name.startsWith("[") && name.endsWith("]") ? name.slice(1, -1) : name;
  if (!unwrapped.includes(":")) return null;
  try {
    return formatIp(parseIpv6Text(unwrapped));
  } catch {
    return null;
  }
}

/** Request a default gateway on demand (consent + configured adapter), idempotent. */
async function ensureDefaultGateway(name: string): Promise<void> {
  if (!hasDefaultGateway()) await maybeOfferDefaultGateway(name);
}
