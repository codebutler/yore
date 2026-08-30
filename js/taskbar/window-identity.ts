import type { WindowEl } from "../window-manager/window-el.ts";

const identities = new WeakMap<WindowEl, string>();

export function taskButtonIdentity(win: WindowEl): string {
  let identity = identities.get(win);
  if (!identity) {
    identity = crypto.randomUUID();
    identities.set(win, identity);
  }
  return identity;
}

export function taskButtonControlId(win: WindowEl): string {
  return `yore-task-button-${taskButtonIdentity(win)}`;
}
