// YoreNet where the computer has one service for it, apart from its apps
// (`yore-netd` on Linux): whether it is connected, and the switch. In a
// browser the desktop itself is that service and binds none.

/** What a computer can offer its neighbors on YoreNet. */
export type YoreNetOffer =
  | "files"
  | "web"
  | "shell"
  | "remote-desktop"
  /** Beyond the picture, the input and the clipboard: sound, another size, and
   *  the pointer held by a game. */
  | "remote-desktop-extras"
  | "virtual-lan";

export interface YoreNetServiceState {
  readonly state: "offline" | "connecting" | "online";
  /** Why it could not connect the last time it tried; "" otherwise. */
  readonly error: string;
  readonly relays: number;
  readonly peerCount: number;
  readonly roomCount: number;
  readonly txBytes: number;
  readonly rxBytes: number;
}

/** Whether the synced folders and the web site go on once the user has logged
 *  out. Nothing else does. */
export interface YoreNetAway {
  read(): Promise<boolean>;
  /** Rejects with why it stays as it is. */
  set(on: boolean): Promise<void>;
}

export interface YoreNetServiceHost {
  /** What it can offer; anything else is not available on this computer. */
  readonly offers: ReadonlySet<YoreNetOffer>;
  /** Null until it answered, and while it does not run. */
  read(): YoreNetServiceState | null;
  subscribe(listener: () => void): () => void;
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  /** Where it can. */
  readonly away?: YoreNetAway;
}

let current: YoreNetServiceHost | null = null;

export function bindYoreNetServiceHost(host: YoreNetServiceHost): () => void {
  if (current) throw new Error("The YoreNet service is already bound");
  current = host;
  return () => {
    if (current === host) current = null;
  };
}

export function yoreNetServiceHost(): YoreNetServiceHost | null {
  return current;
}
