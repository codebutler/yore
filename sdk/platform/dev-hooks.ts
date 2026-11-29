/** Explicit inventory of the optional values installed for browser DevTools. */
export interface DevHooks {
  __bsod: (message?: string) => void;
  __buzzDiag: () => unknown;
  cbBus: unknown;
  vfs: unknown;
  doomHost: (matchId?: string) => Promise<unknown>;
  doomJoin: (matchId: string, routerPubkey?: string) => Promise<unknown>;
  __linuxWlDebug: boolean;
  yoreSnap: {
    get(): boolean;
    set(on: boolean): boolean;
  };
  yoreFx: {
    get(name: "wobbly" | "genie" | "uiSounds"): boolean;
    set(name: "wobbly" | "genie" | "uiSounds", on: boolean): boolean;
    open(): "fade" | "interlace";
    setOpen(style: "fade" | "interlace"): "fade" | "interlace";
    close(): "fade" | "burn" | "dust" | "wipe";
    setClose(style: "fade" | "burn" | "dust" | "wipe"): "fade" | "burn" | "dust" | "wipe";
    list(): Record<"wobbly" | "genie" | "uiSounds", boolean> & {
      open: "fade" | "interlace";
      close: "fade" | "burn" | "dust" | "wipe";
    };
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
  yorePrint: {
    /** Restore the live UI after a `yore.print.hold` print. */
    release(): void;
    held(): boolean;
  };
  __kbStack: () => string[];
}

export interface DevHookHost {
  set<K extends keyof DevHooks>(name: K, value: DevHooks[K]): void;
  get<K extends keyof DevHooks>(name: K): DevHooks[K] | undefined;
}

const registered = new Map<keyof DevHooks, DevHooks[keyof DevHooks]>();
let host: DevHookHost | null = null;

/** Bind after browser startup begins. Hooks registered while dependencies
 * evaluated are replayed in their original registration order. */
export function bindDevHookHost(selected: DevHookHost): () => void {
  if (host) throw new Error("Dev hook host is already bound");
  host = selected;
  for (const [name, value] of registered) selected.set(name, value);
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (host === selected) host = null;
  };
}

export function setDevHook<K extends keyof DevHooks>(name: K, value: DevHooks[K]): void {
  registered.set(name, value);
  host?.set(name, value);
}

export function getDevHook<K extends keyof DevHooks>(name: K): DevHooks[K] | undefined {
  return host?.get(name);
}
