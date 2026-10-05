export type MediaEvent = "metadata" | "time" | "ended";
export interface AudioMediaPeer {
  readonly currentTime: number;
  readonly duration: number;
  play(): Promise<void>;
  pause(): void;
  seek(seconds: number): void;
  dispose(): void | Promise<void>;
}
export type AudioMediaFactory = (
  source: string,
  emit: (event: MediaEvent) => void,
  fail: (error: unknown) => void,
) => AudioMediaPeer;
