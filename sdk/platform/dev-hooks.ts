/** Explicit inventory of the optional values installed for browser DevTools. */
export interface DevHooks {
  __bsod: (message?: string) => void;
  __buzzDiag: () => unknown;
  cbBus: unknown;
  vfs: unknown;
  doomHost: (matchId?: string) => void;
  doomJoin: (matchId: string, routerPubkey?: string) => void;
  __linuxWlDebug: boolean;
}

type DevHookWindow = Window & Partial<DevHooks>;

export function setDevHook<K extends keyof DevHooks>(name: K, value: DevHooks[K]): void {
  Object.assign(window as DevHookWindow, { [name]: value });
}

export function getDevHook<K extends keyof DevHooks>(name: K): DevHooks[K] | undefined {
  return (window as DevHookWindow)[name] as DevHooks[K] | undefined;
}
