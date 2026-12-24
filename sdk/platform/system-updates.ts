// Updates of the computer's own software, where Yore runs on a computer whose
// packages it may update (Linux with pacman). Elsewhere there is none.

/** One package an update brings. */
export interface PackageChange {
  readonly name: string;
  readonly version: string;
  /** The version it takes the place of; null when it is new. */
  readonly from: string | null;
  /** What is downloaded for it, in bytes. */
  readonly size: number;
}

/** Where the package of the installed Yore is to come from, for going back to it
 *  once a newer one is installed. */
export interface WayBack {
  readonly version: string;
  /** It is on this computer, is downloaded once more before the update, or is
   *  nowhere to be had. */
  readonly from: "here" | "repository" | "nowhere";
  /** Where it is nowhere: an older one that is still here, and is gone back to
   *  instead. */
  readonly older: string | null;
  /** What is downloaded for it, in bytes; 0 for nothing, or not known. */
  readonly size: number;
}

/** Something the package manager must know before it goes on. */
export interface UpdateQuestion {
  /** Each is asked once: an answer names the one it is to. */
  readonly id: number;
  /** In the package manager's own words. */
  readonly text: string;
  /** Answered by "y" or "n", or by the number of one of the lines in `text`. */
  readonly kind: "yes-no" | "number";
  /** The answer it suggests. */
  readonly preset: string;
}

export type UpdatePhase = "preparing" | "downloading" | "checking" | "installing" | "finishing";

/** An update, a way back, or packages an app needs (`optional-packages.ts`),
 *  that runs or has just ended. */
export interface UpdateRun {
  readonly kind: "update" | "go-back" | "install";
  readonly phase: UpdatePhase;
  /** What it does at the moment ("upgrading mesa"). */
  readonly step: string;
  /** Bytes while it downloads, packages while it installs. */
  readonly done: number;
  readonly total: number;
  /** What it will do, as `name-version`, with " [removal]" behind one that
   *  goes; empty until it is worked out. */
  readonly packages: readonly string[];
  readonly question: UpdateQuestion | null;
  /** Null while it runs. One that was cancelled has changed no package; of one
   *  that is "lost" it is not known how it goes on. */
  readonly outcome: "done" | "nothing" | "cancelled" | "failed" | "lost" | null;
  /** Why it failed, or was lost; "" otherwise. */
  readonly error: string;
}

export interface SystemUpdatesState {
  /** When updates were last looked for, in ms; null for never. */
  readonly checked: number | null;
  readonly checking: boolean;
  /** Why the last look found nothing out; "" otherwise. */
  readonly checkError: string;
  readonly waiting: readonly PackageChange[];
  /** An update of Yore that is not offered: the user went back from it. */
  readonly passedOver: string | null;
  readonly run: UpdateRun | null;
  /** Yore's version, null when it is no package here. */
  readonly installed: string | null;
  /** The version of Yore that can be gone back to. */
  readonly previous: string | null;
  /** What there will be to go back to once `waiting` is installed; null when no
   *  new Yore is among it, or nobody knows yet. */
  readonly wayBack: WayBack | null;
  /** What must start again before all of an update is in use. */
  readonly restart: "none" | "desktop" | "computer";
}

export interface SystemUpdatesHost {
  read(): SystemUpdatesState;
  subscribe(listener: () => void): () => void;
  /** Looks for updates; resolves once it knows, whatever it found. */
  check(): Promise<void>;
  /** Updates everything. Resolves once it has begun; `run` says the rest. */
  update(): Promise<void>;
  /** Puts the previous version of Yore back. Resolves once it has begun. */
  goBack(): Promise<void>;
  answer(question: number, answer: string): Promise<void>;
  /** Stops one that has changed nothing yet; rejects when it is too late. */
  cancel(): Promise<void>;
  /** All that the package manager has said in this run. */
  output(): Promise<string>;
  /** Starts the desktop again, on what is installed now. */
  restartDesktop(): Promise<void>;
}

let current: { readonly host: SystemUpdatesHost | null } | null = null;

/** `host` is null where the computer's packages are none Yore can update. */
export function bindSystemUpdatesHost(host: SystemUpdatesHost | null): () => void {
  if (current) throw new Error("The system's updates are already bound");
  const bound = (current = { host });
  return () => {
    if (current === bound) current = null;
  };
}

export function systemUpdatesHost(): SystemUpdatesHost | null {
  return current?.host ?? null;
}
