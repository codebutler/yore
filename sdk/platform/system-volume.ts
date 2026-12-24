// The volume of the computer Yore runs on. Where a host has one (Linux) the
// desktop's volume is it, for every program and not only Yore's; elsewhere
// Yore keeps a volume of its own for what it plays.

export interface SystemVolume {
  /** 0 (silent) to 1. */
  readonly volume: number;
  readonly muted: boolean;
}

export interface SystemVolumeHost {
  /** The volume last heard, or null while there is no sound output. */
  read(): SystemVolume | null;
  set(volume: number): void;
  setMuted(muted: boolean): void;
  /** Hears each change, whoever made it. */
  subscribe(listener: () => void): () => void;
}

let current: SystemVolumeHost | null = null;

export function bindSystemVolumeHost(host: SystemVolumeHost): () => void {
  if (current) throw new Error("The system volume is already bound");
  current = host;
  return () => {
    if (current === host) current = null;
  };
}

export function systemVolumeHost(): SystemVolumeHost | null {
  return current;
}
