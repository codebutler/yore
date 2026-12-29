// reach-policy.ts — per-VM cross-pc reachability policy (plan L8, decided
// shape: toggle + port allowlist, default OFF).
//
// A guest VM is reachable from other pcs' guests only when the user flips its
// "Reachable from network" toggle; a port-allowlist next to it narrows the
// exposure (EMPTY list = ALL ports while the toggle is on). No policy entry →
// refuse — a VM is never exposed by default.
//
// Policies are keyed by the guest's MAC (the stable per-VM identity the
// address learner already tracks); resolution from a dest IPv6 to the owning
// MAC/port is the caller's job (sdk/system/vnet.ts findGuestPortByIp6).
// Persisted as ONE localStorage key. The pure core (parse / allow decision /
// (de)serialize) is bun-tested; the storage wrapper degrades to in-memory
// when localStorage is absent (headless).

import { systemPreference } from "../../../platform/system-preferences.ts";
import { emit as busEmit } from "../../bus.ts";
import { readLocalStorage, writeLocalStorage } from "../../../platform/storage.ts";

export const REACH_STORE_KEY = systemPreference("yore.vnet.reach");
export const TOPIC_REACH_CHANGED = "yore.vnet.reach-changed";

export interface ReachPolicy {
  reachable: boolean;
  /** Allowed TCP and UDP ports; EMPTY = all ports (while reachable is true). */
  ports: number[];
}

export type ReachPolicyMap = Record<string, ReachPolicy>;

/** Parse a comma/space-separated port list ("80, 8080 22") → sorted unique ports. */
export function parsePortList(
  text: string | number | boolean | bigint | symbol | null | undefined,
): number[] {
  const out = new Set<number>();
  for (const tok of String(text || "").split(/[\s,]+/)) {
    if (!tok) continue;
    const n = Number(tok);
    if (!Number.isInteger(n) || n < 1 || n > 65535) continue;
    out.add(n);
  }
  return [...out].sort((a, b) => a - b);
}

/**
 * The one allow decision. No policy / toggle off → refuse (default OFF);
 * empty allowlist → all ports; otherwise membership.
 */
export function isPortAllowed(policy: ReachPolicy | null | undefined, port: number): boolean {
  if (!policy || !policy.reachable) return false;
  if (policy.ports.length === 0) return true;
  return policy.ports.includes(port);
}

/** Narrow an untrusted parsed JSON blob to a ReachPolicyMap (drops bad rows). */
export function sanitizePolicyMap(raw: unknown): ReachPolicyMap {
  const out: ReachPolicyMap = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [mac, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!v || typeof v !== "object") continue;
    const p = v as { reachable?: unknown; ports?: unknown };
    const ports = Array.isArray(p.ports)
      ? p.ports.filter((n): n is number => Number.isInteger(n) && n >= 1 && n <= 65535)
      : [];
    out[mac.toLowerCase()] = { reachable: p.reachable === true, ports };
  }
  return out;
}

// ── Storage wrapper ─────────────────────────────────────────────────────────

let memFallback: ReachPolicyMap | null = null;

function load(): ReachPolicyMap {
  const raw = readLocalStorage(REACH_STORE_KEY);
  if (raw != null) {
    try {
      return sanitizePolicyMap(JSON.parse(raw));
    } catch {
      /* fall through */
    }
  }
  return memFallback ?? {};
}

function save(map: ReachPolicyMap) {
  memFallback = map;
  writeLocalStorage(REACH_STORE_KEY, JSON.stringify(map));
  busEmit(TOPIC_REACH_CHANGED);
}

/** The stored policy for a guest MAC, or null (→ refuse). */
export function getReachPolicy(mac: string): ReachPolicy | null {
  return load()[mac.toLowerCase()] ?? null;
}

/** Set (or clear, with null) the policy for a guest MAC. */
export function setReachPolicy(mac: string, policy: ReachPolicy | null): void {
  const map = load();
  const key = mac.toLowerCase();
  if (policy) map[key] = { reachable: policy.reachable, ports: [...policy.ports] };
  else {
    save(Object.fromEntries(Object.entries(map).filter(([storedKey]) => storedKey !== key)));
    return;
  }
  save(map);
}

/** Any VM currently opted in? Drives the net-fs lobby "reach" reason. */
export function hasAnyReachable(): boolean {
  return Object.values(load()).some((p) => p.reachable);
}
