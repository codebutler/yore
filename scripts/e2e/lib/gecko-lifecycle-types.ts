/** Observer-owned data. The historical engine object remains opaque; every
 * consumed capability is checked by the lifecycle instrumentation. */
export interface LifecycleInstance {
  g: Record<string, unknown>;
  sockets: { closed: boolean; held: boolean }[];
  ready: boolean;
  settled: boolean;
  script: unknown;
  audio?: { state: "running" | "closed" } | null;
  heap?: WeakRef<ArrayBufferLike>;
  destroyStartedAt?: number;
  destroyReturnedAt?: number;
}
export interface LifecycleState {
  workers: number;
  aliveWorkers: number;
  lastWorkerTerminationAt: number;
  destroyStartedAt: number | null;
  destroyReturnedAt: number | null;
  module: boolean;
  startingModule: boolean;
  scriptUrl: boolean;
  sockets: number;
  queue: number;
  destroyed: unknown;
  settled: boolean;
}
export interface LifecycleProbe {
  instances: LifecycleInstance[];
  workers: { url: string; terminated: boolean; terminatedAt: number | null }[];
  urls: Set<string>;
  holdWasm: boolean;
  holdProvider: boolean;
  cleanupErrors: string[];
  importEvents: { stage: string; at: number; bytes?: number; error?: string }[];
  badWasm?: boolean;
  fetchHeld?: boolean;
  fetchAborted?: boolean;
  providerWork?: Promise<unknown>;
  providerHeld?: boolean;
  state?: (index: number) => LifecycleState;
}
