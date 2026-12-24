// The user's shell on a terminal device of its own (Bun's `terminal`: a pty
// that is the shell's controlling terminal), so job control, `sudo`, `vim`
// and a window size that follows the pane all work as in any terminal.
import { readFileSync, readlinkSync } from "node:fs";
import { userInfo } from "node:os";
import type { Pty, PtyHost, PtyOptions } from "../../pty.ts";

interface BunTerminal {
  readonly closed: boolean;
  write(data: Uint8Array): number;
  resize(cols: number, rows: number): void;
  close(): void;
}
interface BunProcess {
  readonly pid: number;
  readonly terminal: BunTerminal;
  readonly exited: Promise<number>;
  readonly signalCode: string | null;
  kill(signal: string): void;
}
declare const Bun: {
  spawn(
    command: readonly string[],
    options: {
      cwd: string;
      env: Record<string, string>;
      terminal: {
        cols: number;
        rows: number;
        data(terminal: BunTerminal, bytes: Uint8Array): void;
      };
    },
  ): BunProcess;
};

/** What this process was started with that is no business of a program it
 *  starts: its own switches, and what was meant for it alone. (The relay of a
 *  test is for every program of the computer: one without it is on the public
 *  relays, sdk/system/yorenet/internal/relays.ts.) */
const OWN =
  /^(YORE_(?!NET_TEST_RELAY$)|SDL_|BUN_|MESA_|XDG_ACTIVATION_TOKEN$|DESKTOP_STARTUP_ID$|NOTIFY_SOCKET$)/;

export function childEnvironment(
  own: Readonly<Record<string, string | undefined>>,
  added: Readonly<Record<string, string>> = {},
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(own))
    if (value !== undefined && !OWN.test(name)) env[name] = value;
  return { ...env, ...added };
}

/** The process group in front on the terminal of a process, from its
 *  `/proc/<pid>/stat`: the name in it may hold spaces and parentheses. */
export function foregroundGroup(stat: string): number | null {
  const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  const group = Number(fields[5]);
  return Number.isInteger(group) && group > 0 ? group : null;
}

export function userShell(): string {
  const { shell } = userInfo();
  // Bun says "unknown" of a user whose environment names no shell.
  return (shell === "unknown" ? "" : shell) || process.env["SHELL"] || "/bin/sh";
}

function openShell(options: PtyOptions): Pty {
  const shell = userShell();
  const child = Bun.spawn(options.command ?? [shell], {
    cwd: options.cwd ?? userInfo().homedir,
    env: childEnvironment(process.env, { ...options.env, SHELL: shell }),
    terminal: {
      cols: options.cols,
      rows: options.rows,
      data: (_terminal, bytes) => {
        options.onData(bytes.slice());
      },
    },
  });
  let ended = false;
  void child.exited.then((code) => {
    ended = true;
    if (!child.terminal.closed) child.terminal.close();
    options.onExit(child.signalCode === null ? code : null);
  });
  return {
    write(bytes) {
      // It keeps what the shell does not take yet.
      if (!ended && !child.terminal.closed) child.terminal.write(bytes);
    },
    resize({ cols, rows }) {
      if (!ended && !child.terminal.closed) child.terminal.resize(cols, rows);
    },
    cwd() {
      try {
        return ended ? null : readlinkSync(`/proc/${String(child.pid)}/cwd`);
      } catch {
        return null;
      }
    },
    busy() {
      try {
        if (ended) return false;
        if (options.command) return true;
        const front = foregroundGroup(readFileSync(`/proc/${String(child.pid)}/stat`, "utf8"));
        return front !== null && front !== child.pid;
      } catch {
        return false;
      }
    },
    close() {
      if (ended) return;
      child.kill("SIGHUP");
      if (!child.terminal.closed) child.terminal.close();
    },
  };
}

export const linuxPtyHost: PtyHost = { openShell };
