// A window that comes by itself, in front but without the keyboard, said to the
// desktop a program runs on: that gives a program's new window the keyboard
// where the user is in the program. Unbound, the desktop is this same program,
// or goes by what the program does.

export interface InactiveWindowHost {
  /** The window this program is about to open, `title`, leaves the keyboard where
   *  it is. Resolves once the desktop knows, or cannot be told. */
  announce(title: string): Promise<void>;
}

let current: InactiveWindowHost | null = null;

export function bindInactiveWindowHost(host: InactiveWindowHost): () => void {
  if (current) throw new Error("The inactive window host is already bound");
  current = host;
  return () => {
    if (current === host) current = null;
  };
}

export const announceInactiveWindow = (title: string): Promise<void> | null =>
  current?.announce(title) ?? null;
