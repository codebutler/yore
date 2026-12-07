import { networkHost } from "./network-host.ts";

export interface HeapStats {
  readonly used: number;
  readonly total: number;
  readonly limit: number;
}

/** Browser device and heap probes. Native and headless hosts have no page
 * user agent or browser heap to report. */
export interface SystemInfoHost {
  heapStats(): HeapStats | null;
  deviceMemory(): number | null;
  hardwareConcurrency?(): number | null;
  isMobileUserAgent(): boolean;
  isApplePlatform(): boolean;
}

let selected: SystemInfoHost | null = null;
export function bindSystemInfoHost(host: SystemInfoHost): () => void {
  if (selected) throw new Error("System info host is already bound");
  selected = host;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (selected === host) selected = null;
  };
}

export function heapStats(): HeapStats | null {
  return selected?.heapStats() ?? null;
}

export function heapPct(): number {
  const heap = heapStats();
  return heap && heap.total ? heap.used / heap.total : 0;
}

export function deviceMemory(): number | null {
  return selected?.deviceMemory() ?? null;
}

export function hardwareConcurrency(): number | null {
  return selected?.hardwareConcurrency?.() ?? null;
}

export function isMobileUserAgent(): boolean {
  return selected?.isMobileUserAgent() ?? false;
}

export function isApplePlatform(): boolean {
  return selected?.isApplePlatform() ?? false;
}

export function networkStatus() {
  return networkHost().read();
}

export function onNetworkChange(fn: () => void): () => void {
  return networkHost().subscribe(fn);
}
