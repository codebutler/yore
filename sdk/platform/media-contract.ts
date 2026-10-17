export type MediaEvent = "metadata" | "time" | "ended";
export interface AudioMediaPeer {
  readonly currentTime: number;
  readonly duration: number;
  play(): Promise<void>;
  pause(): void;
  seek(seconds: number): void;
  /** Output gain, 0 (silent) to 1 (as decoded). */
  setVolume(volume: number): void;
  /** Speed, 1 as recorded. The browser keeps the pitch; the native host
   *  plays faster or slower at a higher or lower pitch (varispeed). */
  setPlaybackRate(rate: number): void;
  dispose(): void | Promise<void>;
}
export type AudioMediaFactory = (
  source: string,
  emit: (event: MediaEvent) => void,
  fail: (error: unknown) => void,
) => AudioMediaPeer;

/** One program's audio transport over whichever host decodes it. */
export type Dispose = () => void;
export interface AudioMedia {
  source(value: string | null): void;
  readonly currentTime: number;
  readonly duration: number;
  play(): Promise<void>;
  pause(): void;
  seek(seconds: number): void;
  /** Output gain, 0 (silent) to 1 (as decoded); it carries over to a new source. */
  volume: number;
  /** Speed, 1 as recorded (0.25 to 4); it carries over to a new source. */
  playbackRate: number;
  onLoadedMetadata(handler: () => void): Dispose;
  onTimeUpdate(handler: () => void): Dispose;
  onEnded(handler: () => void): Dispose;
  onError(handler: (error: unknown) => void): Dispose;
  dispose(): Promise<void>;
}
