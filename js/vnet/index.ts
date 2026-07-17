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
import { DEFAULT_CONFIG, parseCidr, dhcpServeOptions, validateConfig } from "./config.ts";
import type { VnetConfig } from "./config.ts";
import { makeSlot } from "./tap-pool.ts";
import * as services from "./services.ts";
import { emit } from "../bus.js";

export { registerService } from "./services.ts";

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
  ping(): Promise<unknown>;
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
  };
  ping: {
    createSession(opts: { host: string; timeout: number }): Promise<PingSession>;
  };
}

/** A registered tap port (addPort's bookkeeping record). */
interface PortRecord {
  id: string;
  stream: StreamPair;
  mac: string;
  release: (() => void) | null;
  waiting: boolean;
}

export const TOPIC_VNET_STATE = "vnet:state";
const GW_MAC = "52:54:00:cb:00:01";
const STORE_KEY = "cb.vnet.config";
// Persisted user preference for whether the stack should be up. Distinct from
// the live `enabled` flag: a transient guest-boot auto-enable (persist:false)
// must not overwrite the user's explicit choice. Restored at boot via restore().
// Enabled by default: an unset key means "never explicitly toggled" and reads
// as on, so a fresh profile gets the virtual network without a trip to the
// TCP/IP control panel; an explicit "0" (the user turned it off) stays off.
const ENABLED_KEY = "cb.vnet.enabled";

let config = loadConfig();
let stack: NetworkStack | null = null;
let bridge: BridgeInterface | null = null;
let dhcpServer: DhcpServer | null = null;
// DnsServer handle — never read after creation (dns.serve()'s only role is
// keeping the server alive), so there's nothing to type beyond "opaque".
let _dnsServer: unknown = null;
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
    return raw ? { ...DEFAULT_CONFIG, ...JSON.parse(raw) } : { ...DEFAULT_CONFIG };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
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
  bridge =
    (await netStack.interfaces.createBridge({
      ports: tapPool.map((s) => s.tap),
      mac: GW_MAC,
      ip: `${gw}/${prefix}`,
    })) ?? null;

  // DHCP: createDhcp(transport) → { serve(options) }
  const dhcp = await createDhcp(netStack.udp);
  dhcpServer = (await dhcp.serve(dhcpServeOptions(config))) as DhcpServer;

  // DNS: createDns(transport) → { serve(DnsServerOptions), lookup, reverse }
  // serve() takes a `request` callback — no static record map.
  const dns = await createDns(netStack.udp);
  _dnsServer = await dns.serve({
    request: buildDnsRequestHandler(config),
  });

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
  try {
    await (await import("../guest-services.ts")).ensureGuestServices();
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
  enabled = false;

  announce();
}

/**
 * Build a DNS `request` handler from the config's dnsRecords list.
 * Returns undefined for unknown names so the server sends NXDOMAIN.
 * @param {typeof DEFAULT_CONFIG} cfg
 * @returns {Function}
 */
function buildDnsRequestHandler(cfg: typeof DEFAULT_CONFIG): Function {
  /** @type {Map<string, string>} */
  const aRecords: Map<string, string> = new Map();
  for (const r of cfg.dnsRecords || []) {
    aRecords.set(r.name.toLowerCase(), r.ip);
  }
  return async ({ name, type }: { name: string; type: string }) => {
    if (type !== "A") return undefined;
    const ip = aRecords.get(name.toLowerCase());
    if (!ip) return undefined;
    return { type: "A", ip, ttl: 300 };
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
  const p = { id, stream, mac, release: null, waiting: false };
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
  return {
    enabled,
    gateway: enabled ? parseCidr(config.gatewayCidr).ip : null,
    cidr: config.gatewayCidr,
    // attached = holds a tap-slot lease; waiting = registered while the pool
    // was exhausted, auto-attaches when a slot frees (#434).
    ports: [...ports.values()].map((p) => ({
      id: p.id,
      mac: p.mac,
      attached: !!p.release,
      waiting: !!p.waiting,
    })),
    services: services.listServices(),
    // leases is Map<string, DhcpLease> where DhcpLease = { ip, mac, expiresAt }
    leases: dhcpServer?.leases ? [...dhcpServer.leases.values()].map(leaseShape) : [],
  };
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
  if (!enabled || !stack) return false;
  let session: PingSession | null = null;
  try {
    session = await stack.ping.createSession({ host: ip, timeout: timeoutMs });
    const reply = await session.ping();
    return !!reply;
  } catch {
    return false;
  } finally {
    try {
      await session?.close();
    } catch {}
  }
}
