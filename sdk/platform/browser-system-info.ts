import type { SystemInfoHost } from "./system-info.ts";

interface PerformanceMemory {
  usedJSHeapSize: number;
  totalJSHeapSize: number;
  jsHeapSizeLimit: number;
}

interface ClientHintNavigator {
  deviceMemory?: number;
  hardwareConcurrency?: number;
  userAgentData?: { mobile?: boolean; platform?: string };
  userAgent: string;
  platform?: string;
  maxTouchPoints?: number;
}

export const browserSystemInfo: SystemInfoHost = {
  heapStats() {
    const memory = (performance as Performance & { memory?: PerformanceMemory }).memory;
    if (!memory?.totalJSHeapSize) return null;
    return {
      used: memory.usedJSHeapSize,
      total: memory.totalJSHeapSize,
      limit: memory.jsHeapSizeLimit,
    };
  },
  deviceMemory() {
    return (navigator as unknown as ClientHintNavigator).deviceMemory ?? null;
  },
  hardwareConcurrency() {
    const cores = (navigator as unknown as ClientHintNavigator).hardwareConcurrency;
    return typeof cores === "number" && Number.isFinite(cores) && cores > 0 ? cores : null;
  },
  isMobileUserAgent() {
    const browser = navigator as unknown as ClientHintNavigator;
    if (browser.userAgentData?.mobile) return true;
    if (/iPhone|iPad|iPod|Android/i.test(browser.userAgent || "")) return true;
    return /Macintosh/.test(browser.userAgent || "") && (browser.maxTouchPoints ?? 0) > 1;
  },
  isApplePlatform() {
    const browser = navigator as unknown as ClientHintNavigator;
    const name = browser.userAgentData?.platform || browser.platform || browser.userAgent || "";
    return /Mac|iPhone|iPad|iPod/i.test(name);
  },
};

export function isBrowserTabDisplay(
  matches: (query: string) => boolean = (query) => {
    const browser: Partial<Window> = window;
    return browser.matchMedia?.(query).matches ?? false;
  },
): boolean {
  return !["standalone", "minimal-ui", "window-controls-overlay", "fullscreen"].some((mode) =>
    matches(`(display-mode: ${mode})`),
  );
}
