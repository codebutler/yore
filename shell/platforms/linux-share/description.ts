// What yore-share is to share, and with whom. YoreNet's process, which knows the
// shared folders and the computer's name, writes it where only the user's own
// programs read (`$XDG_RUNTIME_DIR/yore/sharing.json`); the file server knows
// nothing else of Yore.
import { readFileSync } from "node:fs";
import { isRecord } from "../../../sdk/std/record.ts";

export interface SharedFolder {
  readonly name: string;
  readonly path: string;
  readonly change: boolean;
}

export interface SharingDescription {
  /** The computer's name. */
  readonly computer: string;
  readonly folders: readonly SharedFolder[];
  /** Who may in from the network, with the NT hash of the password in
   *  hexadecimal; null while nobody may. */
  readonly network: { readonly user: string; readonly password: string } | null;
  readonly machines: boolean;
}

export const NOTHING_SHARED: SharingDescription = {
  computer: "",
  folders: [],
  network: null,
  machines: false,
};

export const descriptionFile = (runtime: string) => `${runtime}/yore/sharing.json`;

export function readDescription(file: string): SharingDescription {
  let said: unknown;
  try {
    said = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return NOTHING_SHARED;
  }
  if (!isRecord(said)) return NOTHING_SHARED;
  const { computer, folders, network, machines } = said;
  return {
    computer: typeof computer === "string" ? computer : "",
    folders: (Array.isArray(folders) ? (folders as unknown[]) : []).flatMap((folder) => {
      if (!isRecord(folder)) return [];
      const { name, path, change } = folder;
      return typeof name === "string" && typeof path === "string"
        ? [{ name, path, change: change === true }]
        : [];
    }),
    network:
      isRecord(network) &&
      typeof network["user"] === "string" &&
      typeof network["password"] === "string" &&
      /^[0-9a-f]{32}$/.test(network["password"])
        ? { user: network["user"], password: network["password"] }
        : null,
    machines: machines === true,
  };
}
