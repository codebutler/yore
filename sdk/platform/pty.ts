// A terminal device of the computer Yore runs on, with a program on it. Only
// a host that has one binds it (the Linux apps): in a browser the Terminal
// runs Yore's own shell instead, and asks `ptyHostBound()` which it is.

export interface PtySize {
  readonly cols: number;
  readonly rows: number;
}

export interface PtyOptions extends PtySize {
  /** The folder it starts in (default: the user's home). */
  readonly cwd?: string;
  /** What runs instead of the user's shell. */
  readonly command?: readonly string[];
  /** Added to the environment the program gets. */
  readonly env?: Readonly<Record<string, string>>;
  /** What the program writes. The bytes are the listener's to keep. */
  onData(bytes: Uint8Array): void;
  /** The program ended: its exit code, or null where a signal ended it. */
  onExit(code: number | null): void;
}

export interface Pty {
  write(bytes: Uint8Array): void;
  resize(size: PtySize): void;
  /** The folder the program is in now, where the system says. */
  cwd(): string | null;
  /** Whether a command runs in the shell now (it is not at its prompt). */
  busy(): boolean;
  /** Hangs up, as closing a terminal does. */
  close(): void;
}

export interface PtyHost {
  /** Runs the user's own shell, or `command`. */
  openShell(options: PtyOptions): Pty;
}

let current: PtyHost | null = null;

export function bindPtyHost(host: PtyHost): () => void {
  if (current) throw new Error("Terminal devices are already bound");
  current = host;
  return () => {
    if (current === host) current = null;
  };
}

export function ptyHostBound(): boolean {
  return current !== null;
}

export function ptyHost(): PtyHost {
  if (!current) throw new Error("Terminal devices are not bound");
  return current;
}
