// The sound of the computer Yore runs on: its volume, and what it plays
// through. Where a host has one (Linux) the desktop's volume is the computer's,
// for every program and not only Yore's; elsewhere Yore keeps a volume of its
// own for what it plays.

export interface SystemVolume {
  /** 0 (silent) to 1. */
  readonly volume: number;
  readonly muted: boolean;
}

/** How loud one of the sound's parts is. */
export interface SoundLevel extends SystemVolume {
  /** -1 (left only) to 1 (right only); null where it is not in stereo. */
  readonly balance: number | null;
}

/** Something sound comes out of, or goes into. */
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
  readonly level: SoundLevel;
}

/** A program that plays something now. */
export interface SoundProgram {
  readonly id: string;
  readonly label: string;
  /** What it plays, in its own words; "" where it does not say. */
  readonly plays: string;
  readonly level: SoundLevel;
}

export interface SoundListener {
  readonly program: string;
  /** The input it hears, by its id; it may be none of `SoundDevices.inputs`. */
  readonly input: string;
}

export interface SoundDevices {
  readonly outputs: readonly SoundDevice[];
  readonly inputs: readonly SoundDevice[];
  readonly programs: readonly SoundProgram[];
  /** The programs that hear an input now, each once for each input. */
  readonly listening: readonly SoundListener[];
}

/** One of `SoundDevices`. */
export interface SoundPart {
  readonly kind: "output" | "input" | "program";
  readonly id: string;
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
  /** Hears everything through the input `id` from now on. */
  chooseInput(id: string): Promise<void>;
  /** Makes one part louder, quieter or silent, while something subscribes to
   *  the devices. */
  setLevel(part: SoundPart, change: Partial<SoundLevel>): void;
  /** Plays a note at the left of the output `id`, then one at its right. */
  playTest(id: string): Promise<void>;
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
