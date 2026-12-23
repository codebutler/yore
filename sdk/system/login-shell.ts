// The user's own shell on this computer, where Yore runs on one: a program on
// a real terminal device (sdk/platform/pty.ts). In a browser there is none,
// and a program that wants a shell runs Yore's (sdk/lib/sh/session.ts).
//
// TypeScript only: a script gets no shell on the user's computer.

import { ptyHost, ptyHostBound, type PtySize } from "../platform/pty.ts";

export interface LoginShell {
  /** Hears what the shell writes; what came before is given first. */
  onData(listener: (bytes: Uint8Array) => void): void;
  /** Hears the shell end: its exit code, or null where a signal ended it. */
  onExit(listener: (code: number | null) => void): void;
  write(bytes: Uint8Array): void;
  resize(cols: number, rows: number): void;
  /** The folder it is in now, where the system says. */
  cwd(): string | null;
  /** Whether a command is running in it. */
  busy(): boolean;
  /** Hangs up, as closing a terminal does. */
  kill(): void;
}

/** Whether this computer has a shell to open. */
export function hasLoginShell(): boolean {
  return ptyHostBound();
}

/** Opens the user's shell, or `command`, on a terminal of its own. */
export function openLoginShell(options: {
  readonly winsize: PtySize;
  readonly cwd?: string;
  readonly command?: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
}): LoginShell {
  const early: Uint8Array[] = [];
  let hears: ((bytes: Uint8Array) => void) | null = null;
  let ended: { readonly code: number | null } | null = null;
  let onEnd: ((code: number | null) => void) | null = null;
  const pty = ptyHost().openShell({
    ...options.winsize,
    cwd: options.cwd,
    ...(options.command ? { command: options.command } : {}),
    env: options.env,
    onData(bytes) {
      if (hears) hears(bytes);
      else early.push(bytes);
    },
    onExit(code) {
      ended = { code };
      onEnd?.(code);
    },
  });
  return {
    onData(listener) {
      hears = listener;
      for (const bytes of early.splice(0)) listener(bytes);
    },
    onExit(listener) {
      onEnd = listener;
      if (ended) listener(ended.code);
    },
    write: (bytes) => {
      pty.write(bytes);
    },
    resize: (cols, rows) => {
      pty.resize({ cols, rows });
    },
    cwd: () => pty.cwd(),
    busy: () => pty.busy(),
    kill: () => {
      pty.close();
    },
  };
}
