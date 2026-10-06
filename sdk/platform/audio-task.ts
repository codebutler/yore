/** A graph task owns its DSP and returns plain snapshots across the host boundary. */
export interface AudioTaskDefinition {
  call(method: string, args: unknown[]): Promise<unknown>;
  snapshot(): unknown;
  dispose(): Promise<void>;
}
export interface AudioTask {
  call<T>(method: string, args?: unknown[]): Promise<T>;
  setRunning(running: boolean): void;
  /** Abort pending asset reads before an application awaits initialization. */
  cancelPending(): void;
  readonly queuedSeconds: number;
  onSnapshot: ((snapshot: unknown) => void) | null;
  onError: ((error: unknown) => void) | null;
  dispose(): Promise<void>;
}
export type AudioTaskFactory = (module: string, options: unknown) => AudioTask;
let factory: AudioTaskFactory | null = null;
export function bindAudioTasks(next: AudioTaskFactory): () => void {
  if (factory) throw new Error("Audio tasks already bound");
  factory = next;
  return () => {
    if (factory === next) factory = null;
  };
}
export function createAudioTask(module: string, options: unknown): AudioTask | null {
  return factory?.(module, options) ?? null;
}
