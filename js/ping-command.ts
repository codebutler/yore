// js/ping-command.ts — `ping` for the Yore Shell (`ping <keyId|host|ipv4|ipv6>`).
// One command, two transports, chosen by what the target IS:
//
//   • IPv4 / DNS name        → real ICMP echo through the vnet lwIP stack
//                              (js/vnet pingEcho — gateway, guest leases,
//                              gateway.internal records).
//   • keyId / peer hostname /
//     yore6 IPv6             → an app-level echo over the P2P bridge
//                              (net-fs GC_PING — the bridge carries TCP
//                              streams only, ICMP cannot cross it, so a peer
//                              ping is a protocol round-trip, labeled "p2p").
//
// IPv6 targets resolve through the yore6 address plan (js/vnet/yore6-addr):
// a sink /128 embeds a key hint, a keyed-LAN /64 embeds 40 key bits — both
// map back to the OWNING pc, so pinging one measures the round-trip to that
// pc (the address's P2P gateway), and the output says so. A keyed-LAN
// address under OUR OWN prefix that isn't the gateway `::1` is one of our
// guests — there is no ICMPv6 path to a guest, so that's an honest error,
// not a faked reply.
//
// DOM-free at module load: the pure argv parser + target resolver are leaf
// exports (bun-tested); runPing dynamic-imports vnet / net-fs / network.

import {
  IDENTITY_YORE,
  isYore6Address,
  isKeyedLanAddress,
  fromIpv6,
  fromLanAddress,
  matches,
  matchesLanPrefix,
  hostLanAddress,
  toIpv6,
} from "./vnet/yore6-addr.ts";
import { resolveByLanPrefixIn } from "./net-fs/lan-prefix.ts";
import { buildNameIndex, listingPeers } from "./net-fs/peer-names.ts";
import { parseIpv6Text, formatIp } from "./vnet/wan/codecs.ts";

const enc = new TextEncoder();

export interface PingArgs {
  target: string;
  count: number;
  intervalMs: number;
  timeoutMs: number;
}

const USAGE = "usage: ping [-c count] [-i interval] [-W timeout] <keyId|host|ipv4|ipv6>\n";

/** Parse `ping [-c N] [-i secs] [-W secs] <target>` — null + usage on bad argv. */
export function parsePingArgv(argv: string[]): PingArgs | null {
  let count = 4;
  let intervalMs = 1000;
  let timeoutMs = 3000;
  let target: string | null = null;
  const numArg = (raw: string | undefined, min: number): number | null => {
    const n = Number(raw);
    if (raw === undefined || raw === "" || !Number.isFinite(n) || n < min) return null;
    return n;
  };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-c") {
      const n = numArg(argv[++i], 1);
      if (n === null) return null;
      count = Math.floor(n);
    } else if (a === "-i") {
      const n = numArg(argv[++i], 0.1);
      if (n === null) return null;
      intervalMs = Math.round(n * 1000);
    } else if (a === "-W") {
      const n = numArg(argv[++i], 0.1);
      if (n === null) return null;
      timeoutMs = Math.round(n * 1000);
    } else if (a.startsWith("-")) {
      return null;
    } else if (target === null) {
      target = a;
    } else {
      return null; // one target only
    }
  }
  if (!target) return null;
  return { target, count, intervalMs, timeoutMs };
}

// ── target resolution (pure) ────────────────────────────────────────────────

export interface PingPeerRec {
  pubkey: string;
  hostname: string;
}

export interface PingResolveCtx {
  /** This pc's system identity key (64-hex), or null before identity load. */
  selfPubkey: string | null;
  selfHostname: string | null;
  /** Online net-fs lobby peers. */
  roster: PingPeerRec[];
}

export type PingPlan =
  /** ICMP over the vnet — `host` may still be a name (resolved at run time). */
  | { kind: "icmp4"; host: string }
  /** App-level echo over the P2P bridge to the pc owning `pubkey`. `addr` is
   *  the address form shown in reply lines; `via` labels whose gateway
   *  answers; `loopback` marks our own key (SELF delivery). */
  | { kind: "p2p"; pubkey: string; addr: string; via: string; loopback: boolean }
  /** `retryable` marks "peer not (yet) in the roster" errors — a fresh lobby
   *  fills asynchronously as hellos arrive, so these are worth re-resolving
   *  against a newer roster snapshot for a bounded window. */
  | { kind: "error"; message: string; retryable?: boolean };

const HEX32 = /^[0-9a-f]{32}$/i;
const HEX64 = /^[0-9a-f]{64}$/i;

function p2pPlan(ctx: PingResolveCtx, pubkey: string, addr: string): PingPlan {
  const key = pubkey.toLowerCase();
  if (ctx.selfPubkey && key === ctx.selfPubkey.toLowerCase()) {
    return { kind: "p2p", pubkey: key, addr, via: "this pc (loopback)", loopback: true };
  }
  const peer = ctx.roster.find((p) => p.pubkey.toLowerCase() === key);
  if (!peer) return { kind: "error", message: "no online peer with that key", retryable: true };
  return { kind: "p2p", pubkey: key, addr, via: peer.hostname, loopback: false };
}

/**
 * Decide how to ping `target`. Pure: the caller supplies the identity +
 * roster snapshot (empty roster when the lobby is down — key/yore6 targets
 * then resolve to honest "no online peer" errors).
 */
export function resolvePingTarget(target: string, ctx: PingResolveCtx): PingPlan {
  const t = target.trim();

  // A bare 64-hex keyId (the system identity key peers are addressed by).
  if (HEX64.test(t)) {
    return p2pPlan(ctx, t, toIpv6(IDENTITY_YORE, t));
  }
  if (HEX32.test(t)) {
    return {
      kind: "error",
      message: "32-hex keys are retired — peers are addressed by their 64-hex identity key",
    };
  }

  // A /Neighbors display name (or our own hostname) — resolved through the
  // SAME disambiguation the /Neighbors folder uses (peer-names.ts), so a
  // collision-suffixed `TWIN·abcd` pings the peer it labels in the listing.
  const selfPeer =
    ctx.selfPubkey && ctx.selfHostname
      ? { pubkey: ctx.selfPubkey, hostname: ctx.selfHostname }
      : null;
  for (const [name, peer] of buildNameIndex(listingPeers(ctx.roster, selfPeer))) {
    if (name.toUpperCase() === t.toUpperCase()) {
      return p2pPlan(ctx, peer.pubkey, toIpv6(IDENTITY_YORE, peer.pubkey));
    }
  }

  // IPv6 literal.
  if (t.includes(":")) {
    let bytes: Uint8Array;
    try {
      bytes = parseIpv6Text(t);
    } catch {
      return { kind: "error", message: "bad address" };
    }
    const addr = formatIp(bytes);

    // yore6 sink /128 — a pc's identity address; the embedded 8-byte hint
    // narrows the key, matches() against the full roster key confirms it.
    if (isYore6Address(bytes)) {
      const dec = fromIpv6(bytes);
      if (!dec || dec.identity !== IDENTITY_YORE) {
        return { kind: "error", message: "unsupported yore6 identity family" };
      }
      if (ctx.selfPubkey && matches(IDENTITY_YORE, ctx.selfPubkey, bytes)) {
        return p2pPlan(ctx, ctx.selfPubkey, addr);
      }
      const owner = ctx.roster.find((p) => matches(IDENTITY_YORE, p.pubkey, bytes));
      if (!owner) {
        return { kind: "error", message: "no online peer owns this address", retryable: true };
      }
      return p2pPlan(ctx, owner.pubkey, addr);
    }

    // Keyed-LAN /64 — a pc's guest prefix. The ping target is the OWNING pc
    // (the address's P2P gateway); own-prefix guest addresses have no ICMPv6
    // path, so only our gateway ::1 is pingable locally.
    if (isKeyedLanAddress(bytes)) {
      if (!fromLanAddress(bytes)) {
        return { kind: "error", message: "unsupported keyed-LAN identity family" };
      }
      if (ctx.selfPubkey && matchesLanPrefix(IDENTITY_YORE, ctx.selfPubkey, bytes)) {
        if (addr === hostLanAddress(IDENTITY_YORE, ctx.selfPubkey)) {
          return p2pPlan(ctx, ctx.selfPubkey, addr);
        }
        return {
          kind: "error",
          message: "guest addresses are not pingable (the bridge carries TCP only)",
        };
      }
      const res = resolveByLanPrefixIn(
        ctx.roster.map((p) => p.pubkey),
        bytes,
      );
      if (res && "ambiguous" in res) {
        return { kind: "error", message: "ambiguous keyed prefix (40-bit collision)" };
      }
      if (!res)
        return { kind: "error", message: "no online peer owns this prefix", retryable: true };
      return p2pPlan(ctx, res.pubkey, addr);
    }

    return {
      kind: "error",
      message: "IPv6 is pingable only for yore6 YoreNet addresses (fdcb:…)",
    };
  }

  // IPv4 literal or a DNS name (gateway.internal, guest leases) → real ICMP.
  return { kind: "icmp4", host: t };
}

/** True when the target's SHAPE needs the P2P transport brought up before it
 *  can even be resolved (keys + yore6/keyed-LAN literals). Hostnames stay
 *  ambiguous — they resolve against whatever roster is already live, falling
 *  back to the vnet's DNS. */
export function needsP2pTransport(target: string): boolean {
  const t = target.trim();
  if (HEX32.test(t) || HEX64.test(t)) return true;
  if (!t.includes(":")) return false;
  try {
    const bytes = parseIpv6Text(t);
    return isYore6Address(bytes) || isKeyedLanAddress(bytes);
  } catch {
    return true; // malformed v6 → let resolvePingTarget report "bad address"
  }
}

// ── the command ─────────────────────────────────────────────────────────────

export interface PingCtx {
  argv: string[];
  stdout: { write: (b: Uint8Array) => void };
  stderr: { write: (b: Uint8Array) => void };
  signal?: AbortSignal;
}

function fmtMs(ms: number): string {
  return ms < 10 ? ms.toFixed(3) : ms < 100 ? ms.toFixed(2) : ms.toFixed(1);
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    signal?.addEventListener("abort", done, { once: true });
  });
}

/** Bring the network + net-fs lobby up for a P2P ping; resolves once the
 *  lobby is started (bounded wait) or throws with a shell-worthy message. */
async function ensureP2p(): Promise<void> {
  const net = await import("./network/index.ts");
  try {
    await net.ensureOnline();
  } catch {
    throw new Error("YoreNet is down");
  }
  const boot = await import("./net-fs/bootstrap.ts");
  boot.ensureGuestConnectTransport();
  const lobby = await import("./net-fs/lobby.ts");
  for (let i = 0; i < 50 && !lobby.isStarted(); i++) await sleep(100);
  if (!lobby.isStarted()) throw new Error("YoreNet transport did not come up");
}

/**
 * Run `ping`. Exit 0 when at least one reply arrived, 1 otherwise (usage /
 * resolution errors included). ^C (ctx.signal) stops the loop and prints the
 * statistics for what ran.
 */
export async function runPing(ctx: PingCtx): Promise<number> {
  const out = (s: string) => ctx.stdout.write(enc.encode(s));
  const err = (s: string) => ctx.stderr.write(enc.encode(s));

  const args = parsePingArgv(ctx.argv);
  if (!args) {
    err(USAGE);
    return 1;
  }
  const { target, count, intervalMs, timeoutMs } = args;

  // ── Resolve the target to a plan ──────────────────────────────────────
  // A fresh lobby's roster fills asynchronously as peer hellos arrive, so
  // "peer not found" right after start is usually "not YET" — discoverPlan
  // re-resolves against fresh roster snapshots for a bounded window.
  const DISCOVERY_MS = 8000;
  const snapshotCtx = async (wantIdentity: boolean): Promise<PingResolveCtx> => {
    let selfPubkey: string | null = null;
    let selfHostname: string | null = null;
    let roster: PingPeerRec[] = [];
    try {
      const identity = await import("./net-fs/identity.ts");
      const me = identity.getIdentitySync() ?? (wantIdentity ? await identity.getIdentity() : null);
      selfPubkey = me?.pubkey ?? null;
      selfHostname = me?.hostname ?? null;
      const lobby = await import("./net-fs/lobby.ts");
      if (lobby.isStarted()) {
        roster = lobby.getRoster().map((r) => ({ pubkey: r.pubkey, hostname: r.hostname }));
      }
    } catch {
      /* identity/lobby unavailable → resolve with what we have */
    }
    return { selfPubkey, selfHostname, roster };
  };
  const discoverPlan = async (): Promise<PingPlan> => {
    const deadline = Date.now() + DISCOVERY_MS;
    let plan = resolvePingTarget(target, await snapshotCtx(true));
    while (
      plan.kind === "error" &&
      plan.retryable &&
      Date.now() < deadline &&
      !ctx.signal?.aborted
    ) {
      await sleep(250, ctx.signal);
      plan = resolvePingTarget(target, await snapshotCtx(true));
    }
    return plan;
  };

  let p2pReady = false;
  const wantP2p = needsP2pTransport(target);
  let plan: PingPlan;
  if (wantP2p) {
    try {
      await ensureP2p();
      p2pReady = true;
    } catch (e) {
      err(`ping: ${target}: ${(e as Error).message}\n`);
      return 1;
    }
    plan = await discoverPlan();
  } else {
    plan = resolvePingTarget(target, await snapshotCtx(false));
  }

  // ICMP names resolve through the vnet; when that fails for a dot-free
  // name, it may be a /Neighbors peer whose lobby just isn't up yet — bring
  // the P2P transport up and re-resolve before declaring "unknown host".
  let resolvedIp: string | null = null;
  if (plan.kind === "icmp4") {
    const vnet = await import("./vnet/index.ts");
    const vnetUp = vnet.isEnabled();
    const ip = vnetUp ? await vnet.hostResolve(plan.host) : null;
    if (ip && !ip.includes(":")) {
      resolvedIp = ip;
    } else if (!ip && !plan.host.includes(".")) {
      try {
        await ensureP2p();
        p2pReady = true;
        const retry = await discoverPlan();
        if (retry.kind === "p2p") plan = retry;
      } catch {
        /* transport didn't come up — fall through to the vnet-side error */
      }
    }
    if (plan.kind === "icmp4" && resolvedIp === null) {
      if (ip?.includes(":")) {
        // hostResolve answered with a LAN v6 (a learned guest address) —
        // same honest gap as the keyed-LAN guest case.
        err(`ping: ${target}: resolves to an IPv6 guest address (not pingable)\n`);
      } else if (!vnetUp) {
        err(`ping: ${target}: Network is unreachable (virtual network is down)\n`);
      } else {
        err(`ping: ${target}: unknown host\n`);
      }
      return 1;
    }
  }

  if (plan.kind === "error") {
    err(`ping: ${target}: ${plan.message}\n`);
    return 1;
  }

  // Per-echo probe + header, per transport.
  let header: string;
  let probe: (seq: number) => Promise<{ rttMs: number; from: string; tag: string } | null>;

  if (plan.kind === "p2p") {
    const gc = await import("./net-fs/guest-connect.ts");
    if (!p2pReady) {
      // A roster-hostname target resolved off an already-running lobby
      // without the ensure step; the engine still needs the transport
      // reason latched before pinging.
      try {
        await ensureP2p();
      } catch (e) {
        err(`ping: ${target}: ${(e as Error).message}\n`);
        return 1;
      }
    }
    const { pubkey, addr, via } = plan;
    header = `PING ${target} (${addr}): YoreNet echo via ${via}\n`;
    probe = async () => {
      let rtt: number | null;
      try {
        rtt = await gc.pingPeer(pubkey, { timeoutMs });
      } catch (e) {
        const code = (e as Error).message;
        throw new Error(code === "EHOSTUNREACH" ? "peer went offline" : "YoreNet transport lost");
      }
      return rtt === null ? null : { rttMs: rtt, from: addr, tag: " (yorenet)" };
    };
  } else {
    const vnet = await import("./vnet/index.ts");
    const ip = resolvedIp!; // resolved (and error-handled) in the plan step
    // lwIP's default echo payload is 56 bytes → 64 with the ICMP header.
    header = `PING ${target} (${ip}): 56 data bytes\n`;
    probe = async () => {
      const r = await vnet.pingEcho(ip, { timeoutMs });
      return r === null ? null : { rttMs: r.rttMs, from: ip, tag: "" };
    };
  }

  out(header);
  let sent = 0;
  let received = 0;
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;
  for (let seq = 0; seq < count; seq++) {
    if (ctx.signal?.aborted) break;
    sent++;
    let reply: { rttMs: number; from: string; tag: string } | null;
    try {
      reply = await probe(seq);
    } catch (e) {
      err(`ping: ${target}: ${(e as Error).message}\n`);
      break;
    }
    if (reply) {
      received++;
      min = Math.min(min, reply.rttMs);
      max = Math.max(max, reply.rttMs);
      sum += reply.rttMs;
      const prefix = plan.kind === "p2p" ? "reply" : "64 bytes";
      out(`${prefix} from ${reply.from}: seq=${seq} time=${fmtMs(reply.rttMs)} ms${reply.tag}\n`);
    } else {
      out(`Request timeout for seq ${seq}\n`);
    }
    if (seq < count - 1 && !ctx.signal?.aborted) await sleep(intervalMs, ctx.signal);
  }

  const loss = sent === 0 ? 100 : Math.round(((sent - received) / sent) * 100);
  out(`--- ${target} ping statistics ---\n`);
  out(`${sent} packets transmitted, ${received} packets received, ${loss}% packet loss\n`);
  if (received > 0) {
    out(`round-trip min/avg/max = ${fmtMs(min)}/${fmtMs(sum / received)}/${fmtMs(max)} ms\n`);
  }
  return received > 0 ? 0 : 1;
}
