// The computer's own network connections, where Yore runs on a computer
// whose network it may set up (Linux with NetworkManager). Elsewhere there is
// none, and the Network panel sets up Yore's own (sdk/system/network.ts).

export interface NetworkDevice {
  /** The system's name for it (`enp1s0`). */
  readonly name: string;
  readonly kind: "ethernet" | "wifi" | "other";
  readonly state: "connected" | "connecting" | "disconnected" | "unavailable";
  /** The connection it is on. */
  readonly connection: string;
  /** Addresses with their prefix (`192.168.1.7/24`). */
  readonly addresses: readonly string[];
  readonly gateway: string;
  readonly dns: readonly string[];
  readonly hardware: string;
}

export interface WifiNetwork {
  readonly name: string;
  /** 0 to 100, its strongest access point's. */
  readonly strength: number;
  readonly secure: boolean;
  readonly active: boolean;
  /** The computer has its password, or has been on it. */
  readonly known: boolean;
}

export interface SystemNetworkState {
  /** `limited`: connected, without the Internet. */
  readonly reach: "none" | "connecting" | "limited" | "full";
  readonly devices: readonly NetworkDevice[];
  /** Null on a computer with no Wi-Fi. */
  readonly wifi: {
    readonly on: boolean;
    /** Those in reach. */
    readonly networks: readonly WifiNetwork[];
    /** The names of all that the computer knows, in reach or not. */
    readonly remembered: readonly string[];
  } | null;
}

/** A Wi-Fi network needs a password, or refused the one it was given. */
export class WifiPasswordError extends Error {
  override readonly name = "WifiPasswordError";
}

export interface WifiJoin {
  readonly password?: string | undefined;
  /** Whether the computer joins it by itself from now on (it does, unless this
   *  is false). For one that is new, or given another password. */
  readonly byItself?: boolean | undefined;
  /** Stops it. */
  readonly calledOff?: AbortSignal | undefined;
}

export interface SystemNetworkHost {
  /** Null until it is first read, and while nothing manages the network. */
  read(): SystemNetworkState | null;
  subscribe(listener: () => void): () => void;
  /** Looks for Wi-Fi networks again. */
  scan(): void;
  setWifi(on: boolean): Promise<void>;
  /** Joins a Wi-Fi network; resolves once on it, and rejects with why not. */
  join(network: string, how?: WifiJoin): Promise<void>;
  /** Connects a device, or disconnects it. */
  setConnected(device: string, connected: boolean): Promise<void>;
  /** Forgets a Wi-Fi network and its password. */
  forget(network: string): Promise<void>;
}

let current: SystemNetworkHost | null = null;

export function bindSystemNetworkHost(host: SystemNetworkHost): () => void {
  if (current) throw new Error("The system network is already bound");
  current = host;
  return () => {
    if (current === host) current = null;
  };
}

export function systemNetworkHost(): SystemNetworkHost | null {
  return current;
}
