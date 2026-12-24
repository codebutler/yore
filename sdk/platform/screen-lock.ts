// Locking the screen for real, where Yore is the computer's own desktop: only
// the user's password shows the desktop again. Unbound, Lock is a screen
// saver over the desktop, as in a browser.

export interface ScreenLockHost {
  lock(): void;
  /** Whether it is locked now, over windows that are open and in front. Only
   *  in the process of the lock: an app's window loses the keyboard with it. */
  locked?(): boolean;
  /** Hears each time it locked or opened. */
  onLockedChange?(listener: () => void): () => void;
}

let current: ScreenLockHost | null = null;

export function bindScreenLockHost(host: ScreenLockHost): () => void {
  if (current) throw new Error("The screen lock is already bound");
  current = host;
  return () => {
    if (current === host) current = null;
  };
}

export function screenLockHost(): ScreenLockHost | null {
  return current;
}
