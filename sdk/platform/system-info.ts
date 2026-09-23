// system-info.ts — performance, network, and device-info access via navigator/performance.
// These APIs are declared standalone in the es2022+webworker lib (unlike localStorage/window),
// but we collect the navigator/performance reads here for isolation and consistency.

// PerformanceMemory — performance.memory interface (non-standard but widely supported).
interface PerformanceMemory {
  usedJSHeapSize: number;
  totalJSHeapSize: number;
  jsHeapSizeLimit: number;
}

// PerfEnabledNavigator — navigator.deviceMemory (non-standard, not in every browser).
interface PerfEnabledNavigator {
  deviceMemory?: number;
}

// NetworkAwareNavigator — navigator.connection (non-standard but widely supported).
interface ConnectionInfo {
  effectiveType?: string;
  downlink?: number;
  rtt?: number;
  addEventListener?: (type: string, fn: () => void) => void;
  removeEventListener?: (type: string, fn: () => void) => void;
}

interface NetworkAwareNavigator {
  connection?: ConnectionInfo;
}

interface ClientHintNavigator {
  userAgentData?: { mobile?: boolean };
  userAgent: string;
  maxTouchPoints?: number;
}

export function heapStats(): { used: number; total: number; limit: number } | null {
  const m = (performance as Performance & { memory?: PerformanceMemory }).memory;
  if (m && m.totalJSHeapSize) {
    return { used: m.usedJSHeapSize, total: m.totalJSHeapSize, limit: m.jsHeapSizeLimit };
  }
  return null;
}

export function heapPct(): number {
  const m = (performance as Performance & { memory?: PerformanceMemory }).memory;
  if (m && m.totalJSHeapSize) return m.usedJSHeapSize / m.totalJSHeapSize;
  return 0;
}

export function deviceMemory(): number | null {
  return (navigator as unknown as PerfEnabledNavigator).deviceMemory ?? null;
}

export function networkStatus(): {
  online: boolean;
  effectiveType: string | null;
  downlink: number | null;
  rtt: number | null;
} {
  const conn = (navigator as unknown as NetworkAwareNavigator).connection;
  return {
    online: navigator.onLine,
    effectiveType: conn?.effectiveType ?? null,
    downlink: conn?.downlink ?? null,
    rtt: conn?.rtt ?? null,
  };
}

export function onNetworkChange(fn: () => void): () => void {
  const conn = (navigator as unknown as NetworkAwareNavigator).connection;
  if (!conn) {
    // No connection API, only listen to window online/offline
    const handleOnline = () => fn();
    const handleOffline = () => fn();
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }
  // Listen to both window events and connection.change
  const handleOnline = () => fn();
  const handleOffline = () => fn();
  const handleChange = () => fn();
  window.addEventListener("online", handleOnline);
  window.addEventListener("offline", handleOffline);
  conn.addEventListener?.("change", handleChange);
  return () => {
    window.removeEventListener("online", handleOnline);
    window.removeEventListener("offline", handleOffline);
    conn.removeEventListener?.("change", handleChange);
  };
}

/** Whether the browser identifies itself as a mobile device, including
 * iPadOS devices that report a desktop Mac user agent. */
export function isMobileUserAgent(): boolean {
  if (typeof navigator === "undefined") return false;
  const browser = navigator as unknown as ClientHintNavigator;
  if (browser.userAgentData?.mobile) return true;
  if (/iPhone|iPad|iPod|Android/i.test(browser.userAgent || "")) return true;
  return /Macintosh/.test(browser.userAgent || "") && (browser.maxTouchPoints ?? 0) > 1;
}

/** Whether the keyboard is an Apple one (⌘ is the accelerator): macOS and
 *  iPadOS/iOS browsers. Shortcut hints spell keys for it ("⇧⌘Z"). */
export function isApplePlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  const browser = navigator as unknown as ClientHintNavigator & {
    userAgentData?: { platform?: string };
    platform?: string;
  };
  const name = browser.userAgentData?.platform || browser.platform || browser.userAgent || "";
  return /Mac|iPhone|iPad|iPod/i.test(name);
}
