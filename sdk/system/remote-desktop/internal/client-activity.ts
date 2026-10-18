/** Same-desktop relay guard. One active viewer disables hosting on that desktop. */
let count = 0;
const listeners = new Set<() => void>();

export function remoteDesktopClientActive(): boolean {
  return count > 0;
}

export function onRemoteDesktopClientActivity(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function beginRemoteDesktopClient(): () => void {
  count++;
  for (const listener of listeners) listener();
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    count--;
    for (const listener of listeners) listener();
  };
}
