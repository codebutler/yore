// An in-memory Sharing for tests: the computer name, file sharing and the
// shared folders without IndexedDB (the neighbors identity record). It drives
// the real bus properties, so Sharing.fileSharing / sharedFolders and their
// on…Change events behave as on a desktop. Web and shell serving are the
// real ones (localStorage, which a headless run tolerates). Not imported by
// app code.

import { stub } from "../bindings/define.ts";
import { Sharing } from "../generated/system/sharing/Sharing.ts";
import { bindings as sharingBindings } from "../generated/system/sharing/host.ts";
import { isReserved, fileSharing, sharedFolders } from "../../system/sharing.ts";

/** One fake neighbors record. */
export interface TestSharing {
  /** The computer name now. */
  name: string;
  readonly binding: ReturnType<typeof stub<typeof Sharing>>;
}

export function createTestSharing(name = "Ada's Desk"): TestSharing {
  sharedFolders.set(["/Shared"]);
  fileSharing.set(true);
  // The real members (the properties, their events, the serving switches);
  // the ones below replace what reads the identity record.
  const real = sharingBindings.find((b) => b.desc === Sharing)!.impl as ReturnType<
    typeof stub<typeof Sharing>
  >["impl"];
  const state: TestSharing = {
    name,
    binding: stub(Sharing, {
      ...real,
      computerName: () => state.name,
      setComputerName: ({ name: next }) => {
        if (!next.trim()) return "empty";
        state.name = next.trim();
        return "saved";
      },
      setFileSharing: ({ on }) => void fileSharing.set(on),
      shareFolder: ({ path }) => {
        if (isReserved(path)) return "reserved";
        if (sharedFolders.get().includes(path)) return "duplicate";
        sharedFolders.set([...sharedFolders.get(), path]);
        return "added";
      },
      unshareFolder: ({ path }) =>
        void sharedFolders.set(sharedFolders.get().filter((p) => p !== path)),
    }),
  };
  return state;
}
