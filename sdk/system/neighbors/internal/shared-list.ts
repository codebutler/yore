// What is on the list of shared folders, for a program of Yore's that keeps
// something out of them and shares nothing itself. It reads that one record:
// `getSharedPaths` (../identity.ts) loads who the user is, private key and all.
import { appDataFolder, folder } from "../../files.ts";
import { identityPersistence } from "../../identity/internal/identity-persistence.ts";
import { sharedPathIn } from "../../sharing/internal/reserved.ts";

/** The folders on the list, by their full paths, whether sharing is on or not:
 *  turned on later, it gives what is in them by then. Before there is a list, none. */
export async function listedShares(): Promise<string[]> {
  const record = await identityPersistence().readNeighborIdentity();
  const listed = (record?.sharedPaths ?? []).map((path) =>
    sharedPathIn(path, { folder, appDataFolder }),
  );
  return [...new Set(listed)].filter((path) => path !== null).map((path) => folder("home") + path);
}
