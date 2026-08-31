// Value-only contract for renderer-owned audio/video playback.

export type MediaPlayerAction =
  | { readonly type: "play"; readonly requestId: number }
  | { readonly type: "pause" }
  | { readonly type: "seek"; readonly seconds: number };

export interface MediaPlayerTime {
  readonly currentTime: number;
  readonly duration: number;
}
