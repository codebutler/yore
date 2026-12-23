// The computer's own file server (SMB), which gives the folders `sharedFolders`
// lists (sharing.ts) to the other computers on the network, and to the machines
// this one runs. Only a platform with one has it: Settings ▸ YoreNet asks.
import { folderSharingHost, type FolderSharingState } from "../platform/folder-sharing.ts";
import { ntPasswordHash } from "./smb/internal/ntlm.ts";

export type { FolderSharingState } from "../platform/folder-sharing.ts";

/** The shortest password it takes: any computer on the network can try some. */
export const SHORTEST_PASSWORD = 8;

export interface FolderSharing {
  read(): FolderSharingState;
  onChange(listener: () => void): () => void;
  setNetwork(on: boolean): Promise<void>;
  /** The name and password others say. Only what checks it is kept. */
  setAccount(user: string, password: string): void;
  setMachines(on: boolean): Promise<void>;
  setChange(folder: string, on: boolean): void;
}

/** Null where this computer has no file server of its own. */
export function folderSharing(): FolderSharing | null {
  const host = folderSharingHost();
  return (
    host && {
      read: () => host.read(),
      onChange: (listener) => host.onChange(listener),
      setNetwork: (on) => host.setNetwork(on),
      setAccount(user, password) {
        const name = user.trim();
        if (!name) throw new Error("Give the name others are to say.");
        if (/["/\\[\]:;|=,+*?<>@]/.test(name))
          throw new Error('The name cannot have any of these: " / \\ [ ] : ; | = , + * ? < > @');
        if (password.length < SHORTEST_PASSWORD)
          throw new Error(`The password needs ${String(SHORTEST_PASSWORD)} letters or more.`);
        host.setAccount(name, ntPasswordHash(password));
      },
      setMachines: (on) => host.setMachines(on),
      setChange: (folder, on) => {
        host.setChange(folder, on);
      },
    }
  );
}
