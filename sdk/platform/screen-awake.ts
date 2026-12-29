// Keeping the screen on while something in this program is watched, where the
// desktop is another program that has to be told (the Linux desktop). Unbound,
// nobody turns the screen off here.

export interface ScreenAwakeHost {
  /** Keeps it on until released; `why` is what the user is told. */
  hold(why: string): () => void;
}

let current: ScreenAwakeHost | null = null;

export function bindScreenAwakeHost(host: ScreenAwakeHost): () => void {
  if (current) throw new Error("The screen awake host is already bound");
  current = host;
  return () => {
    if (current === host) current = null;
  };
}

export function screenAwakeHost(): ScreenAwakeHost | null {
  return current;
}
