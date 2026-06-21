// index.js — the self-contained virtual network service (js/vnet).
// Owns ONE tcpip.js lwIP node: an L2 bridge holding the gateway IP, with a tap
// port per attached guest. DHCP + DNS run on the bridge. Shared by the Linux
// app, the Machines (v86) app, and the settings-network control panel.
// Do NOT import app code here, and do NOT import this from vendor/linux-wasm.
import { createStack, createDhcp, createDns } from "../../vendor/tcpip/tcpip.mjs";
import { DEFAULT_CONFIG, parseCidr, dhcpServeOptions, validateConfig } from "./config.js";
import { emit } from "../bus.js";

export const TOPIC_VNET_STATE = "vnet:state";
const GW_MAC = "52:54:00:cb:00:01";
const STORE_KEY = "cb.vnet.config";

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
function announce() {
  emit(TOPIC_VNET_STATE, getStatus());
}

export function getConfig() {
  return { ...config };
}
export function isEnabled() {
  return enabled;
}

export async function setConfig(next) {
  const v = validateConfig(next);
  if (!v.ok) throw new Error(v.error);
  config = { ...next };
  persist();
  if (enabled) {
    await disable();
    await enable();
  } else {
    announce();
  }
}

export async function enable() {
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

  announce();
}

export async function disable() {
  if (!enabled) return;

  for (const p of ports.values()) {
    p.abort?.abort();
    p.tap = null;
    p.abort = null;
  }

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
 * Create a tap, add it to the bridge, and pipe the stream.
 * The bridge is re-created each time a new tap is added because
 * BridgeInterfaceOptions.ports is the only way to associate taps.
 * @param {{ id: string, stream: {readable: ReadableStream, writable: WritableStream}, mac: string, tap: object | null, abort: AbortController | null }} p
 */
async function attachPort(p) {
  const { ip: gw, prefix } = parseCidr(config.gatewayCidr);

  const tap = await stack.interfaces.createTap({ mac: p.mac });
  p.tap = tap;
  p.abort = new AbortController();

  // Pipe: guest stream → tap (inbound) and tap → guest stream (outbound).
  p.stream.readable.pipeTo(tap.writable, { signal: p.abort.signal }).catch(() => {});
  tap.readable.pipeTo(p.stream.writable, { signal: p.abort.signal }).catch(() => {});

  // Re-create the bridge with all current taps so the new tap is bridged.
  if (bridge) {
    await stack.interfaces.remove(bridge);
  }
  bridge = await stack.interfaces.createBridge({
    ports: currentTaps(),
    mac: GW_MAC,
    ip: `${gw}/${prefix}`,
  });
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
  const id = `port${nextPortId++}`;
  const mac = opts.mac || `52:54:00:cb:01:${String(nextPortId).padStart(2, "0")}`;
  const p = { id, stream, mac, tap: null, abort: null };
  ports.set(id, p);
  if (enabled) {
    attachPort(p)
      .then(announce)
      .catch(() => {});
  }
  return {
    id,
    detach() {
      p.abort?.abort();
      p.tap = null;
      p.abort = null;
      ports.delete(id);
      announce();
    },
  };
}

export function getStatus() {
  return {
    enabled,
    gateway: enabled ? parseCidr(config.gatewayCidr).ip : null,
    cidr: config.gatewayCidr,
    ports: [...ports.values()].map((p) => ({ id: p.id, mac: p.mac })),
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
 * PingSession.ping() returns a PingReply directly (confirmed from types.d.ts).
 * @param {string} ip
 * @param {{ timeoutMs?: number }} [opts]
 * @returns {Promise<boolean>}
 */
export async function ping(ip, { timeoutMs = 3000 } = {}) {
  if (!enabled || !stack) return false;
  try {
    const session = await stack.ping.createSession({ host: ip });
    const reply = await Promise.race([
      session.ping(),
      new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), timeoutMs)),
    ]);
    await session.close();
    return !!reply;
  } catch {
    return false;
  }
}
