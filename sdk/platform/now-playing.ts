// What an app plays, told to the system it runs on: the play keys, a panel
// or a phone can then show and steer it. Unbound, nothing outside the app
// knows (a browser tab, a Mac app).

/** What plays now. */
export interface NowPlaying {
  readonly title: string;
  readonly artist?: string;
  readonly state: "playing" | "paused" | "stopped";
  /** How long it is, in seconds; 0 when nobody knows. */
  readonly duration: number;
}

/** What the system may ask of the player. */
export interface PlayerControls {
  play(): void;
  pause(): void;
  stop(): void;
  next(): void;
  previous(): void;
  /** Goes to `seconds` from the start. */
  seek(seconds: number): void;
  /** Where it is, in seconds. */
  position(): number;
}

export interface OfferedPlayer {
  /** Something changed: another piece, its state, or a jump within it. */
  update(now: NowPlaying): void;
  dispose(): void;
}

export interface NowPlayingHost {
  offer(controls: PlayerControls): OfferedPlayer;
}

let current: NowPlayingHost | null = null;

export function bindNowPlayingHost(host: NowPlayingHost): () => void {
  if (current) throw new Error("The now playing host is already bound");
  current = host;
  return () => {
    if (current === host) current = null;
  };
}

export function nowPlayingHost(): NowPlayingHost | null {
  return current;
}
