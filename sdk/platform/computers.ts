// The other computers with Yore that YoreNet finds, and what each offers,
// where one service of the computer's looks for them (`yore-netd` on Linux).
// (Servers of this network that share files another way: file-servers.ts.)

export interface FoundComputer {
  /** Its key. */
  readonly id: string;
  /** What it calls itself. */
  readonly name: string;
  /** The user always lets it in: its key is one they know. */
  readonly known: boolean;
  /** The name of a computer they know that has this name too, and another key;
   *  null where there is none. */
  readonly poses: string | null;
  /** Its folder on this computer; null where there is none. */
  readonly folder: string | null;
  readonly web: boolean;
  readonly screen: boolean;
  readonly shell: boolean;
  /** Why it is there and cannot be used, or null. */
  readonly why: string | null;
}

export interface ComputersState {
  readonly network: "offline" | "connecting" | "online";
  /** Why YoreNet could not connect the last time; "" otherwise. */
  readonly error: string;
  readonly computers: readonly FoundComputer[];
}

export interface ComputersHost {
  /** Null until it answered, and while nothing looks for them. */
  read(): ComputersState | null;
  subscribe(listener: () => void): () => void;
  /** Also looks for what is not known all the time (whose screen can be seen),
   *  until the returned function runs. */
  look(): () => void;
  /** Connects to YoreNet. */
  connect(): Promise<void>;
}

let current: ComputersHost | null = null;

export function bindComputersHost(host: ComputersHost): () => void {
  if (current) throw new Error("The computers host is already bound");
  current = host;
  return () => {
    if (current === host) current = null;
  };
}

export const computersHost = (): ComputersHost | null => current;
