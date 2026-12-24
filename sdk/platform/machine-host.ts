// Virtual machines the computer itself runs, where a host has them (Linux: the
// system's QEMU). Unbound, a program brings its own emulator.
//
// What a machine is made of is said here in values; how that is asked of the
// emulator is the host's. All paths are the computer's own.

export interface MachineDisk {
  readonly kind: "floppy" | "disk" | "disc";
  /** What it starts from. It is only read: many machines may share it. */
  readonly image: string;
  /** Where what the machine writes is kept, in its folder; made when it is not
   *  there. A disc has none. */
  readonly own?: string;
}

export interface MachineSpec {
  /** Tells this machine from every other. */
  readonly id: string;
  /** The machine's own folder: nothing else of the user's is seen by it, but
   *  the files named here. */
  readonly folder: string;
  readonly processor: "x86_64" | "aarch64" | "riscv64";
  /** "old": what systems from before about 2005 know. "emulated": never the
   *  computer's own processor, which is too fast for some of those. */
  readonly age: "modern" | "old" | "emulated";
  /** In bytes. */
  readonly memory: number;
  readonly disk?: MachineDisk;
  /** A system started without a disk's boot program. */
  readonly kernel?: {
    readonly file: string;
    readonly initial?: string;
    readonly commandLine: string;
  };
  /** Its clock shows local time (Windows, DOS). */
  readonly localTime: boolean;
  /** A drive discs are put in and taken from while it runs. */
  readonly drive: boolean;
  /** Its network card, by the maker's name an old system has a driver for. */
  readonly network?: { readonly card: "virtio" | "pcnet"; readonly address: string };
  /** Whether it knows a pointer that says where it is, not how far it went. */
  readonly tablet: boolean;
  readonly sound: boolean;
  /** Channels to programs in the guest that shut it down, and share text. */
  readonly helpers: boolean;
  /** The file its state was saved to. It is removed once the machine runs. */
  readonly saved: string | null;
}

export interface MachineRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface MachineEvents {
  /** The picture has another size, and is all new. */
  resized(width: number, height: number): void;
  /** This part changed: tightly packed RGBA, the caller's to keep. */
  painted(part: MachineRect, pixels: Uint8ClampedArray): void;
  sound(samples: Int16Array, rate: number, channels: number): void;
  /** Which kind of pointer the guest listens to now. */
  pointer(absolute: boolean): void;
  /** The guest copied text. */
  copied(text: string): void;
  monitor(bytes: Uint8Array): void;
  helper(bytes: Uint8Array): void;
  /** It ended by itself: turned off by the guest, or `error` says why. */
  ended(error: string | null): void;
}

export interface MachineChannel {
  write(bytes: Uint8Array): void;
}

export interface RunningMachine {
  /** What it runs on, for the user: "KVM", or that it is emulated. */
  readonly engine: string;
  /** The network it is on, or why it is on none, for the user; null for a machine
   *  without a network card. */
  readonly network: string | null;
  /** The emulator's own console, and the guest's helper. */
  readonly monitor: MachineChannel;
  readonly helper: MachineChannel | null;
  /** A key by its number on a PC's keyboard (scan code set 1), 0xE000 added
   *  for the keys that send two. */
  key(scancode: number, down: boolean): void;
  /** Where the pointer is: 0 to 1 across the picture. */
  pointAt(x: number, y: number): void;
  moveBy(x: number, y: number): void;
  /** 0 left, 1 middle, 2 right, 3 back, 4 forward. */
  button(button: number, down: boolean): void;
  /** Steps, away from the user positive. */
  wheel(steps: number): void;
  offerText(text: string): void;
  insertDisc(path: string): Promise<void>;
  ejectDisc(): Promise<void>;
  pause(): Promise<void>;
  resume(): Promise<void>;
  reset(): Promise<void>;
  /** Stops it and writes all it holds in memory to `path`. */
  save(path: string): Promise<void>;
  /** Turns it off, as by its switch. */
  stop(): Promise<void>;
}

/** A place in the machines' network for an emulator that runs in Yore. */
export interface MachineWire {
  /** Sends one Ethernet frame. One with another sender's address than the
   *  emulator's is not sent. */
  send(frame: Uint8Array): void;
  unplug(): void;
}

export interface MachineHost {
  /** Plugs the emulator `id`, whose card has `address`, into the machines'
   *  network; `heard` gets each frame that comes. Rejects with why there is
   *  none. */
  plug(id: string, address: string, heard: (frame: Uint8Array) => void): Promise<MachineWire>;
  /** Runs the last save of the machine called `name`: the session does not end
   *  under it. */
  whileSaving?(name: string, save: () => Promise<void>): Promise<void>;
  /** Resolves once what the emulators plugged in here have written to the shared
   *  folders is in the user's files. */
  stored?(): Promise<void>;
  /** The program quits, and has turned its machines off. Resolves once nothing
   *  they have written is still being stored; the user sees what takes long, and
   *  may end that. */
  quitting?(): Promise<void>;
  /** Rejects with what the user can do about it. */
  start(spec: MachineSpec, events: MachineEvents): Promise<RunningMachine>;
}

let current: MachineHost | null = null;

export function bindMachineHost(host: MachineHost): () => void {
  if (current) throw new Error("The machine host is already bound");
  current = host;
  return () => {
    if (current === host) current = null;
  };
}

export const machineHost = (): MachineHost | null => current;
