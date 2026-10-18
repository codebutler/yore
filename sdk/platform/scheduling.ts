/** Let the host defer non-urgent work without making shared code read a
 * browser window. Native and headless callers use the timer fallback. */
export interface IdleSchedulerHost {
  scheduleIdle(callback: () => void, timeout: number): void;
}

let idleHost: IdleSchedulerHost | null = null;
export function bindIdleSchedulerHost(host: IdleSchedulerHost): () => void {
  if (idleHost) throw new Error("Idle scheduler host is already bound");
  idleHost = host;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (idleHost === host) idleHost = null;
  };
}

export function scheduleIdle(cb: () => void, timeout = 500): void {
  if (idleHost) idleHost.scheduleIdle(cb, timeout);
  else setTimeout(cb, 0);
}
