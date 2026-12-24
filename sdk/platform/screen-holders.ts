// The programs that keep the screen on now, where the desktop is another
// program (the Linux desktop) which keeps count of them.

export interface ScreenHolder {
  /** The program, as it calls itself or the user knows it. */
  readonly who: string;
  /** What for, in its own words; "" where it does not say. */
  readonly why: string;
}

export interface ScreenHoldersHost {
  read(): Promise<readonly ScreenHolder[]>;
  /** Hears that there are others now. */
  subscribe(changed: () => void): () => void;
}

let current: ScreenHoldersHost | null = null;

export function bindScreenHoldersHost(host: ScreenHoldersHost): () => void {
  if (current) throw new Error("The screen holders host is already bound");
  current = host;
  return () => {
    if (current === host) current = null;
  };
}

export function screenHoldersHost(): ScreenHoldersHost | null {
  return current;
}
