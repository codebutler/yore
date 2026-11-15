// vm-names.ts — sanitized VM DNS labels → vnet ports (plan L6).
//
// Machines registers a per-VM label (derived from the VM's display name via
// sanitizeDnsLabel) against the vnet port its guest NIC is attached to; the
// proxy DNS resolver consults this registry to answer
// `<vmlabel>.<host>-<key>.<zone>` AAAA queries from the per-port learning
// table (sdk/system/vnet/internal/addr-learn.ts). Pure browser-free leaf (bun-tested): the
// address lookup is INJECTED (`getAddrs`, backed by sdk/system/vnet.ts's
// getPortAddrs in production) so this module never imports the stack.

import type { AddrLearnEntry } from "./addr-learn.ts";
import { sanitizeDnsLabel } from "./proxy/dns.ts";

export interface VmNameTarget {
  /** vnet port id (sdk/system/vnet/internal addPort's `id`) whose learned addresses back the label. */
  portId?: string;
  /** Optional guest MAC filter — restrict to one NIC behind the port. */
  mac?: string;
}

interface VmNameEntry extends VmNameTarget {
  token: symbol;
}

const registry = new Map<string, VmNameEntry>();

/**
 * Register a VM under a DNS label derived from its display name (sanitized
 * here — pass the raw VM name). Last registration for a label wins. Returns
 * an unregister function that removes only ITS OWN registration (a later
 * re-register of the same label is not clobbered by a stale dispose). A name
 * that sanitizes to nothing registers nothing (no-op dispose).
 */
export function registerVmName(rawName: string, target: VmNameTarget): () => void {
  const label = sanitizeDnsLabel(rawName);
  if (!label) return () => {};
  const entry: VmNameEntry = { ...target, token: Symbol(label) };
  registry.set(label, entry);
  return () => {
    if (registry.get(label)?.token === entry.token) registry.delete(label);
  };
}

/** Remove a label unconditionally (prefer the dispose from registerVmName). */
export function unregisterVmName(rawName: string): void {
  const label = sanitizeDnsLabel(rawName);
  if (label) registry.delete(label);
}

/** The registered target for a (sanitized) label, or null. */
export function lookupVmName(rawLabel: string): VmNameTarget | null {
  const e = registry.get(sanitizeDnsLabel(rawLabel));
  return e ? { portId: e.portId, mac: e.mac } : null;
}

/** All registered labels (for status/UI surfaces). */
export function listVmNames(): { label: string; portId?: string; mac?: string }[] {
  return [...registry.entries()].map(([label, e]) => ({
    label,
    portId: e.portId,
    mac: e.mac,
  }));
}

export function resetVmNamesForTests(): void {
  registry.clear();
}

/**
 * Resolve a VM label to a learned guest IPv6, or null (→ NXDOMAIN).
 * `getAddrs` is sdk/system/vnet.ts's getPortAddrs (injected — pure leaf).
 * Prefers a non-link-local (ULA/global) address; falls back to link-local
 * only when nothing else has been learned yet.
 */
export function resolveVmLabel(
  label: string,
  getAddrs: (portId: string) => AddrLearnEntry[] | null,
): string | null {
  const target = registry.get(sanitizeDnsLabel(label));
  if (!target?.portId) return null;
  const entries = getAddrs(target.portId);
  if (!entries) return null;
  const mac = target.mac;
  const wanted = mac ? entries.filter((e) => e.mac.toLowerCase() === mac.toLowerCase()) : entries;
  let linkLocal: string | null = null;
  for (const e of wanted) {
    const global = e.ip6[0];
    if (global) return global;
    if (!linkLocal) linkLocal = e.ip6LinkLocal[0] ?? null;
  }
  return linkLocal;
}
