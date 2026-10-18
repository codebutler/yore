// Semantic shell-state capabilities. The selected host realizes saver
// presentation; callers never inspect a document.

export type Dispose = () => void;

export interface ShellStateHost {
  setSaverMode(active: boolean): void;
}

let shellStateHost: ShellStateHost | null = null;

export function bindShellStateHost(host: ShellStateHost): Dispose {
  if (shellStateHost) throw new Error("Shell state host is already bound");
  shellStateHost = host;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (shellStateHost === host) shellStateHost = null;
  };
}

/** Toggle the shell's full-screen saver presentation state. */
export function setSaverShellState(active: boolean): void {
  shellStateHost?.setSaverMode(active);
}

const startMenuCloseHandlers = new Set<() => void>();

/** Ask the taskbar's start-menu owner to close its transient surface. */
export function requestStartMenuClose(): void {
  for (const handler of startMenuCloseHandlers) handler();
}

/** Observe semantic requests to close the start menu. */
export function onStartMenuCloseRequest(handler: () => void): Dispose {
  startMenuCloseHandlers.add(handler);
  return () => startMenuCloseHandlers.delete(handler);
}
