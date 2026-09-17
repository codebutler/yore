// Platform access used by the Wine freeze watchdog. The profiler and storage
// hooks stay here so the diagnostic algorithm is independent of browser APIs.

/* eslint-disable */
// @ts-nocheck — the profiler is a browser-only diagnostic capability.

export interface FreezeProfilerTrace {
  frames: { name: string }[];
  stacks: { frameId: number; parentId?: number }[];
  samples: { timestamp: number; stackId?: number }[];
}
export interface FreezeProfiler {
  stop(): Promise<FreezeProfilerTrace>;
}
export interface WineFreezeWatchHost {
  flagEnabled(key: string): boolean;
  now(): number;
  wallClock(): number;
  profilerAvailable(): boolean;
  createProfiler(): FreezeProfiler | null;
  publish<T>(api: T): void;
  unpublish<T>(api: T): void;
}

export function installWineFreezeWatchHost(): WineFreezeWatchHost {
  return {
    flagEnabled(key) {
      try {
        return globalThis.localStorage?.getItem(key) === "1";
      } catch {
        return false;
      }
    },
    now() {
      return performance.now();
    },
    wallClock() {
      return Date.now();
    },
    profilerAvailable() {
      return Boolean(globalThis.Profiler);
    },
    createProfiler() {
      const Ctor = globalThis.Profiler;
      if (!Ctor) return null;
      try {
        return new Ctor({ sampleInterval: 10, maxBufferSize: 400000 });
      } catch {
        return null;
      }
    },
    publish(api) {
      globalThis.yoreFreezeWatch = api;
    },
    unpublish(api) {
      if (globalThis.yoreFreezeWatch === api) delete globalThis.yoreFreezeWatch;
    },
  };
}
