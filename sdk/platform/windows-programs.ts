// Windows programs run by the system's own Wine (Linux). Where there is none,
// Berrrywine runs them in its own engine.
//
// Each program has a place: a drive C: and a registry of its own, kept between
// runs, which no other program sees. What it may reach is decided before it
// starts (apps/berrrywine/may-start.ts) and is one of two things for good:
// "own", its place and one folder; "files", all that the user has.

export type WindowsReach = "own" | "files";

/** A program or library file. */
export interface WindowsCode {
  /** Where it is beside the program; "" is the program itself. */
  readonly path: string;
  /** The SHA-256 of what is in it. */
  readonly digest: string;
}

/** What an installer leaves on a computer, for a program that came without. */
export interface WindowsSetup {
  readonly registry?: readonly {
    readonly key: string;
    /** None: only the key is made. */
    readonly name?: string;
    /** Windows' number for it: 1 text, 3 bytes, 4 a number. */
    readonly type?: number;
    readonly data?: string | number | readonly number[];
  }[];
  readonly ini?: readonly {
    readonly file: string;
    readonly section: string;
    readonly key: string;
    readonly value: string | number;
  }[];
  readonly environment?: Readonly<Record<string, string>>;
  /** Files of the program's folder that it looks for on its drive C:. */
  readonly files?: readonly {
    /** Its place in the folder. */
    readonly from: string;
    /** "c:\\…" */
    readonly to: string;
  }[];
  /** The Windows it is told it runs on: "win98", "nt40", … */
  readonly version?: string;
}

export interface WindowsStart {
  readonly name: string;
  /** The file: a program, a screen saver, an .msi, a help file. */
  readonly path: string;
  /** The folder the program is given; it sees nothing else of the user's. With
   *  "files" it is only where it starts. */
  readonly folder: string;
  readonly reach: WindowsReach;
  /** What it is: the digest the user was asked about. */
  readonly digest: string;
  /** A place that is known by a name and not by what is in the program: one
   *  that came with Yore. */
  readonly place?: string;
  readonly args?: string;
  readonly setup?: WindowsSetup;
}

/** A program in the Start menu of a place: what an installer put there. */
export interface WindowsMenuProgram {
  readonly id: string;
  readonly name: string;
  /** Its picture, a PNG file. */
  readonly icon: string | null;
}

export interface WindowsPlace {
  readonly id: string;
  /** The program it was made for. */
  readonly name: string;
  readonly path: string;
  readonly folder: string;
  readonly reach: WindowsReach;
  readonly digest: string;
  readonly programs: readonly WindowsMenuProgram[];
  /** Its windows are X11's: some old games need that. Only with "files": there
   *  every program sees the others' windows and keys. */
  readonly x11: boolean;
  /** Something of it runs. */
  readonly running: boolean;
}

export interface WindowsProgramsHost {
  /** The system's packages it needs; the user is asked to install them. */
  readonly packages: readonly string[];
  /** Whether 16-bit programs run: not on ARM. */
  readonly runs16Bit: boolean;
  /** All code in the folder of the program at `path`, itself first. `deep`:
   *  the folders in it too. */
  code(path: string, deep: boolean): Promise<WindowsCode[]>;
  /** Starts a program. Resolves once it runs, however long it goes on;
   *  `progress` is told what is being done until then, which takes minutes the
   *  first time. */
  start(program: WindowsStart, progress: (doing: string) => void): Promise<void>;
  /** Starts a program of a place's Start menu. */
  open(place: string, program: string, progress: (doing: string) => void): Promise<void>;
  /** Opens Wine's own settings for the place, or its list of installed
   *  programs, where they are uninstalled. */
  manage(
    place: string,
    what: "settings" | "uninstall",
    progress: (doing: string) => void,
  ): Promise<void>;
  places(): Promise<readonly WindowsPlace[]>;
  setX11(place: string, on: boolean): Promise<void>;
  /** Ends all that runs in the place. */
  stop(place: string): Promise<void>;
  /** Takes the place out of the menus and makes its folder ready to be thrown
   *  away; resolves with where that is. */
  release(place: string): Promise<string>;
  /** Something that ran in `place` has ended: brings the Start menu up to date
   *  with what it installed. */
  ended(place: string): Promise<void>;
  /** The program of a place is another now, with the user's leave: one that
   *  updated itself. */
  setDigest(place: string, digest: string): Promise<void>;
  /** Hears when a place was made, changed, started or ended. */
  watch(changed: () => void): () => void;
}

let current: WindowsProgramsHost | null = null;

export function bindWindowsProgramsHost(host: WindowsProgramsHost): () => void {
  if (current) throw new Error("Windows programs are already bound");
  current = host;
  return () => {
    if (current === host) current = null;
  };
}

/** Null where the system has no Wine to run them. */
export function windowsProgramsHost(): WindowsProgramsHost | null {
  return current;
}
