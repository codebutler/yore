// index.js — the self-contained virtual network service (js/vnet).
// Owns ONE tcpip.js lwIP node: an L2 bridge holding the gateway IP, with a tap
// port per attached guest. DHCP + DNS run on the bridge. Shared by the Linux
// app, the Machines (v86) app, and the settings-network control panel.
// Do NOT import app code here, and do NOT import this from vendor/linux-wasm.
import { createStack, createDhcp, createDns } from "../../vendor/tcpip/tcpip.mjs";
import { DEFAULT_CONFIG, parseCidr, dhcpServeOptions, validateConfig } from "./config.js";
import * as services from "./services.js";
import { emit } from "../bus.js";

export { registerService } from "./services.js";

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
// NetworkStack | null (tcpip types not resolvable from project tsconfig — vendor-excluded)
let stack = null;
// BridgeInterface | null
let bridge = null;
// DhcpServer | null
let dhcpServer = null;
// DnsServer | null
let _dnsServer = null;
let enabled = false;
const ports = new Map();
let nextPortId = 1;

// Serialize bridge-mutating operations (attach/detach both remove+recreate the
// shared `bridge` across awaits; concurrent callers would race/double-remove).
let bridgeMutex = Promise.resolve();
/** @param {() => Promise<void>} fn */
function withBridgeLock(fn) {
  const run = bridgeMutex.then(fn, fn);
  // Keep the chain alive even if fn rejects, so later ops still serialize.
  bridgeMutex = run.catch(() => {});
  return run;
}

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
function persistEnabled(val) {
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

export async function setConfig(next) {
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
export async function enable({ persist: persistPref = true } = {}) {
  if (persistPref) persistEnabled(true);
  if (enabled) return;
  const { ip: gw, prefix } = parseCidr(config.gatewayCidr);

  stack = await createStack();

  // Bridge with no ports yet; tap ports are attached via addPort.
  bridge = await stack.interfaces.createBridge({
    ports: [],
    mac: GW_MAC,
    ip: `${gw}/${prefix}`,
  });

  // DHCP: createDhcp(transport) → { serve(options) }
  const dhcp = await createDhcp(stack.udp);
  dhcpServer = await dhcp.serve(dhcpServeOptions(config));

  // DNS: createDns(transport) → { serve(DnsServerOptions), lookup, reverse }
  // serve() takes a `request` callback — no static record map.
  const dns = await createDns(stack.udp);
  _dnsServer = await dns.serve({
    request: buildDnsRequestHandler(config),
  });

  enabled = true;

  // Re-attach any ports registered while disabled.
  for (const p of ports.values()) {
    await attachPort(p);
  }

  // Host services (the 9P VFS export, the /Ctl desktop-control bridge, …):
  // make sure the built-ins are registered, then start their listeners on the
  // fresh stack. Best-effort — a service failure must not take the LAN down.
  // guest-services is dynamic-imported so this module stays importable without
  // dragging the desktop seams (clipboard/notify/vfs) in at load time.
  try {
    await (await import("../guest-services.js")).ensureGuestServices();
    await services.attachAll(stack);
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
export async function disable({ persist: persistPref = true } = {}) {
  if (persistPref) persistEnabled(false);
  if (!enabled) return;

  for (const p of ports.values()) {
    p.abort?.abort();
    p.tap = null;
    p.abort = null;
  }

  // Host-service listeners (like the DHCP/DNS servers below) have no close();
  // they die with the stack. Detach so status reflects it.
  services.detachAll();

  // DhcpServer and DnsServer have no stop()/close() in the public API —
  // tearing down the stack disposes the underlying UDP sockets.
  try {
    if (bridge) await stack.interfaces.remove(bridge);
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
function buildDnsRequestHandler(cfg) {
  /** @type {Map<string, string>} */
  const aRecords = new Map();
  for (const r of cfg.dnsRecords || []) {
    aRecords.set(r.name.toLowerCase(), r.ip);
  }
  return async ({ name, type }) => {
    if (type !== "A") return undefined;
    const ip = aRecords.get(name.toLowerCase());
    if (!ip) return undefined;
    return { type: "A", ip, ttl: 300 };
  };
}

/**
 * Re-create the bridge from the current tap set. BridgeInterfaceOptions.ports
 * is the only way to associate taps, so adding/removing a port means rebuilding
 * the bridge. Callers MUST hold the bridge lock (withBridgeLock).
 */
async function rebuildBridge() {
  const { ip: gw, prefix } = parseCidr(config.gatewayCidr);
  if (bridge) {
    await stack.interfaces.remove(bridge);
    bridge = null;
  }
  bridge = await stack.interfaces.createBridge({
    ports: currentTaps(),
    mac: GW_MAC,
    ip: `${gw}/${prefix}`,
  });
}

/**
 * Create a tap, pipe the stream, and bridge it in.
 * @param {{ id: string, stream: {readable: ReadableStream, writable: WritableStream}, mac: string, tap: object | null, abort: AbortController | null }} p
 */
async function attachPort(p) {
  const tap = await stack.interfaces.createTap({ mac: p.mac });
  p.tap = tap;
  p.abort = new AbortController();

  // Pipe: guest stream → tap (inbound) and tap → guest stream (outbound).
  p.stream.readable.pipeTo(tap.writable, { signal: p.abort.signal }).catch(() => {});
  tap.readable.pipeTo(p.stream.writable, { signal: p.abort.signal }).catch(() => {});

  // Re-create the bridge with all current taps so the new tap is bridged.
  await withBridgeLock(rebuildBridge);
}

function currentTaps() {
  return [...ports.values()].map((p) => p.tap).filter(/** @param {unknown} t */ (t) => t !== null);
}

/**
 * Add a tap port to the virtual network bridge.
 * @param {{ readable: ReadableStream, writable: WritableStream }} stream
 * @param {{ mac?: string }} [opts]
 * @returns {{ id: string, detach(): void }}
 */
export function addPort(stream, opts = {}) {
  const n = nextPortId++;
  const id = `port${n}`;
  const mac = opts.mac || `52:54:00:cb:01:${String(n).padStart(2, "0")}`;
  const p = { id, stream, mac, tap: null, abort: null };
  ports.set(id, p);
  if (enabled) {
    attachPort(p)
      .then(announce)
      .catch((err) => {
        // Don't throw from the fire-and-forget path; surface + re-announce so
        // getStatus reflects that this port failed to attach (tap stays null).
        console.warn(`vnet: failed to attach ${id}:`, err);
        announce();
      });
  }
  return {
    id,
    detach() {
      p.abort?.abort();
      const tap = p.tap;
      p.tap = null;
      p.abort = null;
      ports.delete(id);
      // When enabled, the tap is still a bridge member + registered in the
      // stack — remove it and rebuild the bridge so no dead member lingers.
      if (enabled && tap) {
        withBridgeLock(async () => {
          try {
            await stack.interfaces.remove(tap);
          } catch {}
          await rebuildBridge();
        })
          .then(announce)
          .catch((err) => {
            console.warn(`vnet: failed to detach ${id}:`, err);
            announce();
          });
      } else {
        announce();
      }
    },
  };
}

export function getStatus() {
  return {
    enabled,
    gateway: enabled ? parseCidr(config.gatewayCidr).ip : null,
    cidr: config.gatewayCidr,
    ports: [...ports.values()].map((p) => ({ id: p.id, mac: p.mac })),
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
function leaseShape(l) {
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
export async function ping(ip, { timeoutMs = 3000 } = {}) {
  if (!enabled || !stack) return false;
  let session = null;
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
