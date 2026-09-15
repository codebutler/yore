/** Explicit inventory of the optional values installed for browser DevTools. */
export interface DevHooks {
  __bsod: (message?: string) => void;
  __buzzDiag: () => unknown;
  cbBus: unknown;
  vfs: unknown;
  doomHost: (matchId?: string) => void;
  doomJoin: (matchId: string, routerPubkey?: string) => void;
  __linuxWlDebug: boolean;
  yoreSnap: {
    get(): boolean;
    set(on: boolean): boolean;
  };
  yoreFx: {
    get(name: "wobbly" | "genie" | "cube"): boolean;
    set(name: "wobbly" | "genie" | "cube", on: boolean): boolean;
    close(): "none" | "burn" | "snap";
    setClose(style: "none" | "burn" | "snap"): "none" | "burn" | "snap";
    list(): Record<"wobbly" | "genie" | "cube", boolean> & { close: "none" | "burn" | "snap" };
  };
  yoreAccent: {
    get(): string;
    set(id: string): string;
    list(): ReadonlyArray<{ id: string; label: string }>;
  };
  cbAnim: {
    get(): number;
    set(value: number | string): number;
    readonly SHIFT_FACTOR: number;
  };
  __kbStack: () => string[];
}

type DevHookWindow = Window & Partial<DevHooks>;

export function setDevHook<K extends keyof DevHooks>(name: K, value: DevHooks[K]): void {
  if (typeof window === "undefined") return;
  Object.assign(window as DevHookWindow, { [name]: value });
}

export function getDevHook<K extends keyof DevHooks>(name: K): DevHooks[K] | undefined {
  if (typeof window === "undefined") return undefined;
  return (window as DevHookWindow)[name] as DevHooks[K] | undefined;
}
