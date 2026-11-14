// sdk/lib/sh/internal/commands/ifconfig-command.ts — `ifconfig` for the Yore Shell (`ifconfig [iface]`).
// A read-only report of the pc's REAL network state, presented as classic
// BSD-style interfaces. It never brings anything up — every line reflects
// live state at the moment it runs:
//
//   lo0    lwIP loopback — 127.0.0.1 / ::1.
//   lan0   the vnet gateway (sdk/system/vnet/internal lwIP stack): IPv4 gateway + netmask from
//          the configured CIDR, IPv6 gateway under the LAN /64, attached tap
//          ports + DHCP leases. DOWN when the virtual network is off.
//   wan0   the opt-in Wisp uplink TUN: its ULA (<prefix>::2) and the endpoint
//          / flow status. Shown only while the vnet is up (the TUN doesn't
//          exist otherwise); DOWN when no uplink is configured.
//   yore0  the YoreNet bridge identity: this Yore computer's yore6 sink /128, its keyed-LAN
//          /64 gateway address, the net-fs hostname + machine key, and the
//          live peer count. RUNNING while the net-fs lobby is up.
//
// DOM-free at module load: the snapshot → text renderer is a pure leaf
// (bun-tested in ifconfig-command.test.ts); runIfconfig dynamic-imports the
// vnet / net-fs state and hands the renderer a snapshot.

import {
  IDENTITY_YORE,
  toIpv6,
  hostLanAddress,
} from "../../../../system/vnet/internal/yore6-addr.ts";

const enc = new TextEncoder();

const USAGE = "usage: ifconfig [-a] [interface]\n";

// ── snapshot (what the live gatherer supplies) ──────────────────────────────

export interface IfconfigSnapshot {
  vnet: {
    enabled: boolean;
    /** Gateway CIDR, e.g. "10.0.2.1/24". */
    cidr: string;
    /** Gateway IPv6 (under prefix6), null when unparseable. */
    gateway6: string | null;
    /** LAN IPv6 network, e.g. "fdcb:…::/64". */
    prefix6: string;
    /** wan0 TUN ULA (`<prefix>::2`). */
    wan6: string;
    /** Wisp uplink status, null when no uplink is configured/enabled. */
    wan: { endpoint: string; connected: boolean; tcpFlows: number; udpFlows: number } | null;
    /** Why a configured uplink didn't come up (e.g. a bad token), else null. */
    wanError: string | null;
    /** Attached tap-port count (guests with a live NIC). */
    ports: number;
    /** Active DHCP lease count. */
    leases: number;
  };
  /** net-fs machine identity — null before the identity record has loaded. */
  identity: { pubkey: string; hostname: string } | null;
  /** YoreNet lobby state: started + online peer count (0 when down). */
  p2p: { started: boolean; peers: number };
}

// ── pure helpers ────────────────────────────────────────────────────────────

/** Dotted netmask for a prefix length (24 → 255.255.255.0). */
export function netmaskFromPrefix(prefix: number): string {
  const octets = [];
  for (let i = 0; i < 4; i++) {
    const bits = Math.min(8, Math.max(0, prefix - i * 8));
    octets.push(256 - 2 ** (8 - bits));
  }
  return octets.join(".");
}

function splitCidr(cidr: string): { ip: string; prefix: number } | null {
  const slash = cidr.lastIndexOf("/");
  if (slash === -1) return null;
  const prefix = Number(cidr.slice(slash + 1));
  if (!Number.isInteger(prefix)) return null;
  return { ip: cidr.slice(0, slash), prefix };
}

interface Iface {
  name: string;
  flags: string[];
  mtu: number | null;
  lines: string[];
}

/** Build the interface list from a snapshot. Pure. */
export function buildInterfaces(snap: IfconfigSnapshot): Iface[] {
  const ifaces: Iface[] = [];

  // Loopback belongs to the lwIP stack, so it is reachable while that stack is up.
  ifaces.push({
    name: "lo0",
    flags: snap.vnet.enabled ? ["UP", "LOOPBACK", "RUNNING"] : ["LOOPBACK"],
    mtu: 65536,
    lines: ["inet 127.0.0.1 netmask 255.0.0.0", "inet6 ::1 prefixlen 128"],
  });

  const v = snap.vnet;
  const lanPrefix6 = splitCidr(v.prefix6)?.prefix ?? 64;
  if (v.enabled) {
    const cidr = splitCidr(v.cidr);
    const lines: string[] = [];
    if (cidr) lines.push(`inet ${cidr.ip} netmask ${netmaskFromPrefix(cidr.prefix)}`);
    if (v.gateway6) lines.push(`inet6 ${v.gateway6} prefixlen ${String(lanPrefix6)}`);
    const port = `${String(v.ports)} port${v.ports === 1 ? "" : "s"}`;
    const lease = `${String(v.leases)} lease${v.leases === 1 ? "" : "s"}`;
    lines.push(`status: active (${port}, ${lease})`);
    ifaces.push({ name: "lan0", flags: ["UP", "BROADCAST", "RUNNING"], mtu: 1500, lines });

    // The wan0 TUN only exists while the stack is up.
    const wanLines = [`inet6 ${v.wan6} prefixlen ${String(lanPrefix6)}`];
    let wanFlags: string[];
    if (v.wan) {
      wanFlags = ["UP", "POINTOPOINT", ...(v.wan.connected ? ["RUNNING"] : [])];
      wanLines.push(`wisp ${v.wan.endpoint}`);
      wanLines.push(
        v.wan.connected
          ? `status: connected (${String(v.wan.tcpFlows)} tcp / ${String(v.wan.udpFlows)} udp flows)`
          : "status: connecting",
      );
    } else if (v.wanError) {
      // A configured uplink that failed to come up — not the same as none.
      wanFlags = ["POINTOPOINT"];
      wanLines.push(`status: uplink error (${v.wanError})`);
    } else {
      wanFlags = ["POINTOPOINT"];
      wanLines.push("status: no uplink configured");
    }
    ifaces.push({ name: "wan0", flags: wanFlags, mtu: 1500, lines: wanLines });
  } else {
    ifaces.push({
      name: "lan0",
      flags: ["BROADCAST"],
      mtu: 1500,
      lines: ["status: inactive (virtual network is down)"],
    });
  }

  const yore: Iface = { name: "yore0", flags: ["POINTOPOINT"], mtu: null, lines: [] };
  if (snap.identity) {
    const { pubkey, hostname } = snap.identity;
    try {
      yore.lines.push(`inet6 ${toIpv6(IDENTITY_YORE, pubkey)} prefixlen 128`);
      yore.lines.push(`inet6 ${hostLanAddress(IDENTITY_YORE, pubkey)} prefixlen 64`);
    } catch {
      // malformed key → no addresses, the key line below still shows it
    }
    yore.lines.push(`hostname ${hostname}`);
    yore.lines.push(`key ${pubkey.toLowerCase()}`);
    if (snap.p2p.started) {
      yore.flags = ["UP", "POINTOPOINT", "RUNNING"];
      const n = snap.p2p.peers;
      yore.lines.push(`status: active (${String(n)} peer${n === 1 ? "" : "s"} online)`);
    } else {
      yore.lines.push("status: inactive (YoreNet bridge is down)");
    }
  } else {
    yore.lines.push("status: inactive (no machine identity yet)");
  }
  ifaces.push(yore);

  return ifaces;
}

/**
 * Render `ifconfig` output for a snapshot. Pure — returns the text streams +
 * exit status so the whole command is unit-testable without a shell.
 */
export function renderIfconfig(
  snap: IfconfigSnapshot,
  argv: string[],
): { stdout: string; stderr: string; status: number } {
  let filter: string | null = null;
  for (const a of argv.slice(1)) {
    if (a === "-a") continue; // we always show every interface
    if (a.startsWith("-")) return { stdout: "", stderr: USAGE, status: 1 };
    if (filter !== null) return { stdout: "", stderr: USAGE, status: 1 };
    filter = a;
  }
  let ifaces = buildInterfaces(snap);
  if (filter !== null) {
    ifaces = ifaces.filter((i) => i.name === filter);
    if (ifaces.length === 0) {
      return { stdout: "", stderr: `ifconfig: interface ${filter} does not exist\n`, status: 1 };
    }
  }
  const stdout = ifaces
    .map((i) => {
      const mtu = i.mtu === null ? "" : ` mtu ${String(i.mtu)}`;
      const head = `${i.name}: flags=<${i.flags.join(",")}>${mtu}`;
      return [head, ...i.lines.map((l) => "        " + l)].join("\n");
    })
    .join("\n")
    .concat("\n");
  return { stdout, stderr: "", status: 0 };
}

// ── the command ─────────────────────────────────────────────────────────────

export interface IfconfigCtx {
  argv: string[];
  stdout: { write: (b: Uint8Array) => void };
  stderr: { write: (b: Uint8Array) => void };
}

/** Gather the live snapshot (dynamic imports keep this module a headless leaf). */
async function gatherSnapshot(): Promise<IfconfigSnapshot> {
  const vnet = await import("../../../../system/vnet.ts");
  const st = vnet.getStatus();
  const snap: IfconfigSnapshot = {
    vnet: {
      enabled: st.enabled,
      cidr: st.cidr,
      gateway6: st.gateway6,
      prefix6: st.prefix6,
      wan6: st.wan6,
      wan: st.wan
        ? {
            endpoint: st.wan.endpoint,
            connected: st.wan.connected,
            tcpFlows: st.wan.tcpFlows,
            udpFlows: st.wan.udpFlows,
          }
        : null,
      wanError: st.wanError ?? null,
      ports: st.ports.filter((p: { attached: boolean }) => p.attached).length,
      leases: st.leases.length,
    },
    identity: null,
    p2p: { started: false, peers: 0 },
  };
  try {
    const identity = await import("../../../../system/neighbors/identity.ts");
    // Sync read first; fall back to the (local, IDB-backed) load so ifconfig
    // shows the machine's addresses even before anything else touched net-fs.
    const me = identity.getIdentitySync() ?? (await identity.getIdentity());
    if (me) snap.identity = { pubkey: me.pubkey, hostname: me.hostname };
    const lobby = await import("../../../../system/neighbors/internal/lobby.ts");
    if (lobby.isStarted()) {
      snap.p2p = { started: true, peers: lobby.getRoster().length };
    }
  } catch {
    /* identity/lobby unavailable → report what we have */
  }
  return snap;
}

/** Run `ifconfig`. Exit 0 on success, 1 on usage error / unknown interface. */
export async function runIfconfig(ctx: IfconfigCtx): Promise<number> {
  const snap = await gatherSnapshot();
  const r = renderIfconfig(snap, ctx.argv);
  if (r.stdout) ctx.stdout.write(enc.encode(r.stdout));
  if (r.stderr) ctx.stderr.write(enc.encode(r.stderr));
  return r.status;
}
