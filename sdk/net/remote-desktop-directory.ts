/** One discovery directory shared by the picker and independent viewer widgets. */
import { RemoteDesktopDirectory } from "./remote-desktop.ts";

interface SharedDirectory {
  readonly pending: Promise<RemoteDesktopDirectory>;
  directory: RemoteDesktopDirectory | null;
  owners: number;
}

let shared: SharedDirectory | null = null;

export async function acquireRemoteDesktopDirectory(): Promise<{
  directory: RemoteDesktopDirectory;
  release(): void;
}> {
  const owner = (shared ??= {
    pending: RemoteDesktopDirectory.open(),
    directory: null,
    owners: 0,
  });
  owner.owners++;
  let directory: RemoteDesktopDirectory;
  try {
    directory = await owner.pending;
    owner.directory = directory;
  } catch (error) {
    if (--owner.owners === 0 && shared === owner) shared = null;
    throw error;
  }
  let released = false;
  return {
    directory,
    release() {
      if (released) return;
      released = true;
      if (--owner.owners === 0) {
        if (shared === owner) shared = null;
        owner.directory?.close();
      }
    },
  };
}
