// What a program does at its end when a file is still being stored: a disk may
// take a minute, and nobody waits that long for a program that seems to be gone.
// After a few seconds a window says which file it is, and its one button ends the
// wait.

export interface QuitWaitTimes {
  /** How long the user waits without a word. */
  readonly quietMs: number;
  /** The same while the session ends: it asks about programs after 3 seconds. */
  readonly endingMs: number;
  /** How long it goes on when no file is left to store. */
  readonly nothingMs: number;
  readonly lookMs: number;
}
export const QUIT_WAIT_TIMES: QuitWaitTimes = {
  quietMs: 5000,
  endingMs: 1000,
  nothingMs: 2000,
  lookMs: 250,
};

/** The window, as long as it is there. */
export interface QuitWaitWindow {
  setMessage(text: string): void;
  close(): void;
}

export interface QuitWait {
  /** Resolves when all is stored, or given up. */
  readonly done: Promise<void>;
  /** The file that is being stored, as the user is told it; null for none. */
  saving(): string | null;
  /** Hears it at each look, before the user does, and null at the end. */
  tell?(file: string | null): void;
  /** Ends the wait: `done` resolves soon. */
  giveUp(): void;
  /** Whether the user waits for it: the program quits, or shows nothing else. */
  isAwaited(): boolean;
  /** Whether that is because the session ends. */
  isSessionEnding?(): boolean;
  /** Opens the window. `giveUp` is its button. */
  show(text: string, giveUp: () => void): QuitWaitWindow;
}

export async function waitInSight(
  wait: QuitWait,
  times: Partial<QuitWaitTimes> = {},
): Promise<void> {
  const { quietMs, endingMs, nothingMs, lookMs } = { ...QUIT_WAIT_TIMES, ...times };
  let isDone = false;
  const done = wait.done.then(() => {
    isDone = true;
  });
  /** Since when the user waits, and since when there is nothing to store. */
  let since: number | null = null;
  let nothing: number | null = null;
  let shown: { readonly window: QuitWaitWindow; text: string } | null = null;
  const hide = () => {
    shown?.window.close();
    shown = null;
  };
  const next = async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const pause = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, lookMs);
    });
    await Promise.race([done, pause]);
    clearTimeout(timer);
    return !isDone;
  };
  try {
    wait.tell?.(wait.saving());
    while (await next()) {
      const file = wait.saving();
      wait.tell?.(file);
      if (!wait.isAwaited()) {
        since = nothing = null;
        hide();
        continue;
      }
      const now = performance.now();
      since ??= now;
      if (now - since < (wait.isSessionEnding?.() ? endingMs : quietMs)) continue;
      if (file === null) {
        // Nothing would be lost, and there is nothing to tell.
        nothing ??= now;
        if (now - nothing >= nothingMs) wait.giveUp();
        continue;
      }
      nothing = null;
      const text = `Still saving ${file}.`;
      if (!shown)
        shown = {
          window: wait.show(text, () => {
            wait.giveUp();
          }),
          text,
        };
      else if (shown.text !== text) {
        shown.text = text;
        shown.window.setMessage(text);
      }
    }
  } finally {
    wait.tell?.(null);
    hide();
  }
}
