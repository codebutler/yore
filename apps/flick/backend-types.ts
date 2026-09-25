// js/apps/flick/backend-types.ts — the shared playback-backend contract both
// asciimation-backend.ts and video-backend.ts implement, and view.ts consumes.
// DOM-free (no HTMLElement/etc in the return contract), so it's safe to import
// from view.ts (a no-DOM-gate app file) as well as from the two DOM-typed
// backend drivers.

export interface PlaybackCallbacks {
  onLoaded?: () => void;
  onProgress?: () => void;
  onPlayingChange?: (playing: boolean) => void;
}

export interface PlaybackBackend {
  kind: string;
  load(spec: { file?: string; url?: string }): Promise<void>;
  play(): Promise<void> | void;
  pause(): void;
  seek(v: number): void;
  isPlaying(): boolean;
  getCurrentMs(): number;
  getDurationMs(): number;
  getSeekMax(): number;
  getSeekValue(): number;
  getFrameIdx?(): number;
  getFrameCount?(): number;
  dispose(): void;
}
