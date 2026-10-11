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
    get(
      name: "wobbly" | "genie" | "scanlines" | "sweep" | "bootReadout" | "menuBlink" | "uiSounds",
    ): boolean;
    set(
      name: "wobbly" | "genie" | "scanlines" | "sweep" | "bootReadout" | "menuBlink" | "uiSounds",
      on: boolean,
    ): boolean;
    open(): "fade" | "interlace";
    setOpen(style: "fade" | "interlace"): "fade" | "interlace";
    close(): "fade" | "burn" | "dust" | "wipe";
    setClose(style: "fade" | "burn" | "dust" | "wipe"): "fade" | "burn" | "dust" | "wipe";
    list(): Record<
      "wobbly" | "genie" | "scanlines" | "sweep" | "bootReadout" | "menuBlink" | "uiSounds",
      boolean
    > & {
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

type DevHookWindow = Window & Partial<DevHooks>;

export function setDevHook<K extends keyof DevHooks>(name: K, value: DevHooks[K]): void {
  if (typeof window === "undefined") return;
  Object.assign(window as DevHookWindow, { [name]: value });
}

export function getDevHook<K extends keyof DevHooks>(name: K): DevHooks[K] | undefined {
  if (typeof window === "undefined") return undefined;
  return (window as DevHookWindow)[name] as DevHooks[K] | undefined;
}
