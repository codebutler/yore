// A shell of the user's own for someone at another computer, as `yore-netd`
// opens it: on a terminal device, in a scope of its own, so that nothing it
// runs weighs on YoreNet, and all of it can be held while the network is
// slower than it writes.
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import type { PtyHost } from "../../../sdk/platform/pty.ts";
import { linuxPtyHost, userShell } from "../../../sdk/platform/native/linux/pty.ts";
import { inYoreNetUnit } from "../../../sdk/platform/native/linux/yorenet-bus.ts";
import type { SessionFactory } from "../../../sdk/system/shell-server/internal/sessions.ts";

/** It is held at the first many bytes not sent yet, and goes on at the second.
 *  One that cannot be held ends at the last. */
const HOLD = 4_000_000;
const GO_ON = 500_000;
const TOO_MANY = 64_000_000;
/** How long its programs have to end once the shell has. */
const LEAVE_MS = 3000;

/** What is not a visitor's: it would show on this computer's own screen, or is
 *  what systemd tells this very service. */
const NOT_THEIRS = [
  "DISPLAY",
  "WAYLAND_DISPLAY",
  "XAUTHORITY",
  "XDG_ACTIVATION_TOKEN",
  "INVOCATION_ID",
  "JOURNAL_STREAM",
  "MANAGERPID",
  "MEMORY_PRESSURE_WATCH",
  "MEMORY_PRESSURE_WRITE",
  "SYSTEMD_EXEC_PID",
];

/** The folder of the control group of `unit`, a scope of the user's; `own` is
 *  this process's `/proc/self/cgroup`. */
export function scopeGroup(own: string, unit: string): string | null {
  const manager = /^0::(\/.*\/user@\d+\.service)\//m.exec(own)?.[1];
  return manager ? `/sys/fs/cgroup${manager}/app.slice/${unit}` : null;
}

const ownGroup = (): string => {
  try {
    return readFileSync("/proc/self/cgroup", "utf8");
  } catch {
    return "";
  }
};

/** Writes `value` to a control of the group of `unit`; whether it is there. */
function control(unit: string, name: "cgroup.freeze" | "cgroup.kill", value: string): boolean {
  const group = scopeGroup(ownGroup(), unit);
  if (!group) return false;
  try {
    writeFileSync(`${group}/${name}`, value);
    return true;
  } catch {
    return false;
  }
}

const hold = (unit: string, on: boolean): boolean => control(unit, "cgroup.freeze", on ? "1" : "0");
/** Ends all that runs in it, whatever it ignores. */
const end = (unit: string): boolean => control(unit, "cgroup.kill", "1");

export const shellFactory =
  (
    host: PtyHost = linuxPtyHost,
    holds: typeof hold = hold,
    ends: typeof end = end,
    leaveMs = LEAVE_MS,
  ): SessionFactory =>
  ({ winsize, cwd }) => {
    const unit = `yore-remote-shell-${randomUUID()}.scope`;
    let early: Uint8Array[] = [];
    let give: ((bytes: Uint8Array) => unknown) | null = null;
    let ended = false;
    let onExit = () => {};
    let waiting = 0;
    let held = false;

    /** Nothing a visitor started goes on without them. */
    let leaving = false;
    const leave = () => {
      if (leaving) return;
      leaving = true;
      setTimeout(() => ends(unit), leaveMs);
    };

    const sent = async (bytes: Uint8Array) => {
      waiting += bytes.length;
      if (waiting > HOLD && !held) held = holds(unit, true);
      if (waiting > TOO_MANY) pty.close();
      try {
        await give?.(bytes);
      } finally {
        waiting -= bytes.length;
        if (held && waiting < GO_ON) held = !holds(unit, false);
      }
    };
    const send = (bytes: Uint8Array) => {
      sent(bytes).catch((error: unknown) => {
        console.warn("[yore-netd] a remote shell's output was not sent:", error);
      });
    };
    const pty = host.openShell({
      ...winsize,
      ...(cwd === undefined ? {} : { cwd }),
      command: [
        "systemd-run",
        "--user",
        "--scope",
        "--collect",
        "--quiet",
        "--slice=app.slice",
        `--unit=${unit}`,
        // One that is held when the service fails would stay so.
        ...(inYoreNetUnit(ownGroup())
          ? ["--property=BindsTo=yore-netd.service", "--property=TimeoutStopSec=5"]
          : []),
        "--description=A shell for someone at another computer",
        "--",
        "env",
        ...NOT_THEIRS.flatMap((name) => ["-u", name]),
        userShell(),
        "-l",
      ],
      env: { TERM: "xterm-256color" },
      onData(bytes) {
        if (!give) early.push(bytes);
        else send(bytes);
      },
      onExit() {
        ended = true;
        leave();
        onExit();
      },
    });
    return Promise.resolve({
      write(bytes) {
        pty.write(bytes);
      },
      onData(taken) {
        give = taken;
        for (const bytes of early) send(bytes);
        early = [];
      },
      onExit(listener) {
        onExit = listener;
        if (ended) listener();
      },
      resize(cols, rows) {
        pty.resize({ cols, rows });
      },
      kill() {
        pty.close();
        // What is held hears no signal.
        if (held) held = !holds(unit, false);
        leave();
      },
    });
  };
