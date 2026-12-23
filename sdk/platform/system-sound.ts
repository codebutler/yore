// The sound of the computer Yore runs on: its volume, and what it plays
// through. Where a host has one (Linux) the desktop's volume is the computer's,
// for every program and not only Yore's; elsewhere Yore keeps a volume of its
// own for what it plays.

export interface SystemVolume {
  /** 0 (silent) to 1. */
  readonly volume: number;
  readonly muted: boolean;
}

/** Something sound comes out of. */
export interface SoundDevice {
  /** The system's name for it, the same each time it is there. */
  readonly id: string;
  readonly label: string;
  readonly kind: "speakers" | "headphones" | "screen" | "other";
  readonly builtIn: boolean;
  /** The address of a Bluetooth device (`38:18:4C:AA:BB:CC`), else null. */
  readonly bluetooth: string | null;
  /** Whether it is the one in use. */
  readonly chosen: boolean;
}

export interface SoundDevices {
  readonly outputs: readonly SoundDevice[];
}

export interface SystemSoundHost {
  /** The volume last heard, or null while there is no sound output. */
  read(): SystemVolume | null;
  set(volume: number): void;
  setMuted(muted: boolean): void;
  /** Hears each change of the volume, whoever made it. */
  subscribe(listener: () => void): () => void;
  /** The devices as they are while something subscribes to them; null until
   *  they are first read, and while nothing keeps the sound. */
  devices(): SoundDevices | null;
  subscribeDevices(listener: () => void): () => void;
  /** Plays everything through the output `id` from now on. */
  chooseOutput(id: string): Promise<void>;
}

let current: SystemSoundHost | null = null;

export function bindSystemSoundHost(host: SystemSoundHost): () => void {
  if (current) throw new Error("The system's sound is already bound");
  current = host;
  return () => {
    if (current === host) current = null;
  };
}

export function systemSoundHost(): SystemSoundHost | null {
  return current;
}
