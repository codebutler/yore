// The computer's own file server, where it has one: the folders the user shares,
// for the other computers on its network and for the machines that run on it.
export interface FolderSharingState {
  /** Other computers on the network may ask for the shared folders. */
  readonly network: boolean;
  /** Who they have to say they are; null while there is no password. */
  readonly user: string | null;
  /** The machines this computer runs may, without a password. */
  readonly machines: boolean;
  /** The shared folders others may also change, below the home folder as
   *  `sharedFolders` has them (sdk/system/sharing.ts). */
  readonly change: readonly string[];
  /** The addresses of the network's computers that are connected now. */
  readonly connected: readonly string[];
}

export interface FolderSharingHost {
  read(): FolderSharingState;
  onChange(listener: () => void): () => void;
  /** Rejects with why it could not: an administrator may have to allow it. */
  setNetwork(on: boolean): Promise<void>;
  /** `password` as the server needs it: its NT hash, never the password. */
  setAccount(user: string, password: Uint8Array): void;
  setMachines(on: boolean): Promise<void>;
  setChange(folder: string, on: boolean): void;
}

let current: FolderSharingHost | null = null;

export function bindFolderSharingHost(host: FolderSharingHost): () => void {
  if (current) throw new Error("The folder sharing host is already bound");
  current = host;
  return () => {
    if (current === host) current = null;
  };
}

/** Null where the computer has no file server of its own. */
export const folderSharingHost = (): FolderSharingHost | null => current;
