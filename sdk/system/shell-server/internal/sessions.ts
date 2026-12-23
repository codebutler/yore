// Active remote-shell session table. bootstrap / transports call
// acceptConnection(); control panels and Internals read listSessions().

import { bridgeSession } from "./bridge.ts";
import { emit } from "../../bus.ts";

/** Emitted whenever a remote shell session opens or closes. */
export const TOPIC_SHELL_SESSIONS = "yore.shellServer.sessions";
import { DEFAULT_WINSIZE } from "../config.ts";
import type { ByteSurface, SessionInfo, ShellSession } from "./types.ts";

export type SessionFactory = (opts: {
  winsize: { cols: number; rows: number };
  cwd?: string;
}) => Promise<ShellSession>;

let nextId = 1;
const sessions = new Map<
  string,
  {
    info: SessionInfo;
    bridge: { close(): void };
    session: ShellSession;
  }
>();

let defaultFactory: SessionFactory | null = null;

/** Register the local shell session implementation (wired by the shell composition root). */
export function registerSessionFactory(fn: SessionFactory): void {
  defaultFactory = fn;
  if (factory === null) factory = fn;
}

/** Injectable for tests — production uses the registered sh session factory. */
let factory: SessionFactory | null = null;

export function setSessionFactoryForTests(fn: SessionFactory | null) {
  factory = fn ?? defaultFactory;
}

export function listSessions(): SessionInfo[] {
  return [...sessions.values()].map((s) => ({ ...s.info }));
}

export function sessionCount() {
  return sessions.size;
}

export function kickSession(id: string): boolean {
  const row = sessions.get(id);
  if (!row) return false;
  row.bridge.close();
  return true;
}

export function kickAll() {
  // Snapshot ids — kickSession mutates the map.
  for (const id of Array.from(sessions.keys())) kickSession(id);
}

/**
 * Accept a remote connection: open a local ash session, bridge duplex,
 * track until either side hangs up.
 */
export async function acceptConnection(opts: {
  surface: ByteSurface;
  transport: string;
  peer?: string;
  name?: string;
  cols?: number;
  rows?: number;
  cwd?: string;
  /** Wrap the surface before bridging (e.g. telnet IAC filter). */
  wrapSurface?: (surface: ByteSurface, session: ShellSession) => ByteSurface | Promise<ByteSurface>;
}): Promise<string> {
  const cols = opts.cols ?? DEFAULT_WINSIZE.cols;
  const rows = opts.rows ?? DEFAULT_WINSIZE.rows;
  const openSession = factory ?? defaultFactory;
  if (!openSession) {
    throw new Error("Shell server session factory is not registered");
  }
  const session = await openSession({
    winsize: { cols, rows },
    cwd: opts.cwd,
  });

  const id = `sh-${String(nextId++)}`;
  const info: SessionInfo = {
    id,
    transport: opts.transport,
    peer: opts.peer ?? "",
    name: opts.name ?? "",
    cols,
    rows,
    startedAt: Date.now(),
  };

  let surface = opts.surface;
  if (opts.wrapSurface) surface = await opts.wrapSurface(surface, session);

  const other = { gone: false };
  const bridge = bridgeSession(session, surface, {
    onClose: () => {
      other.gone = true;
      if (sessions.delete(id)) emit(TOPIC_SHELL_SESSIONS);
    },
  });

  // The other side may have gone while the session was opened.
  if (other.gone) return id;
  sessions.set(id, { info, bridge, session });
  emit(TOPIC_SHELL_SESSIONS);
  return id;
}
