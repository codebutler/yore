// Whether a nix-wasm system can be had before anything of it is started. The
// guest fetches its system from the binary cache as it boots; one that is not
// there boots an empty root, which looks installed and has nothing in it.

import { createNinePPortFs } from "../../../platform/vendors/unkernel/ninep-port-fs.ts";
import {
  LinuxSystemGoneError,
  LinuxSystemUnreachableError,
} from "../../../system/packages/internal/linux-channel.ts";
import type { NixWasmMode } from "./mode.ts";
import {
  hasNinePRootSystem,
  hasSystemProfile,
  storeEntry,
  type NinePRootProfileOptions,
} from "./ninep-root-profile.ts";
import type { NinePRootSession } from "./ninep-root-session.ts";

/** Connections of their own: the guest has 1 and 2. */
const ROOT_CID = 11;
const STORE_CID = 12;

/** Rejects unless the cache has `storePath`. */
async function askCache(
  storePath: string,
  cacheBaseUrl: string,
  fetchImpl: typeof fetch,
): Promise<void> {
  const url = `${cacheBaseUrl.replace(/\/+$/, "")}/${storeEntry(storePath).slice(0, 32)}.narinfo`;
  let status: number;
  try {
    status = (await fetchImpl(url, { cache: "no-store" })).status;
  } catch (error) {
    throw new LinuxSystemUnreachableError(error);
  }
  if (status === 404) throw new LinuxSystemGoneError();
  if (status !== 200) throw new LinuxSystemUnreachableError(`HTTP ${String(status)}`);
}

/** Asks the cache for the system before its image is downloaded, unless this
 *  computer has one already. */
export async function checkSystemOffered(
  { system, cacheBaseUrl }: { readonly system: string; readonly cacheBaseUrl: string },
  mode: NixWasmMode,
  options: NinePRootProfileOptions & { readonly fetchImpl?: typeof fetch } = {},
): Promise<void> {
  if (await hasNinePRootSystem(mode, system, options)) return;
  await askCache(system, cacheBaseUrl, options.fetchImpl ?? fetch);
}

/** Fetches the system into the store the guest is about to boot from, as its
 *  own first look at it would. A root that has a system keeps to that one. */
export async function fetchSystem(
  session: NinePRootSession,
  system: string,
  cacheBaseUrl: string | undefined,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const { client, plan } = session;
  const view = async (mount: typeof plan.root, cid: number) => {
    const { port } = await client.connectChannel({
      mountTag: mount.tag,
      aname: mount.aname,
      cacheMode: mount.cacheMode,
      readOnly: true,
      cid,
    });
    return createNinePPortFs(port, { aname: "/", readOnly: true });
  };
  const root = await view(plan.root, ROOT_CID);
  try {
    if (await hasSystemProfile(root)) return;
  } finally {
    await root.close().catch(() => undefined);
  }
  const store = await view(plan.nixStore, STORE_CID);
  try {
    await store.getattr(`/${storeEntry(system)}`);
  } catch (error) {
    if (!cacheBaseUrl) throw new LinuxSystemUnreachableError(error);
    await askCache(system, cacheBaseUrl, fetchImpl);
    throw new Error("Couldn't download the Linux system. Try again.", { cause: error });
  } finally {
    await store.close().catch(() => undefined);
  }
}

const PACKAGE_LINE = /^\s*"?([\w.+-]+)"?\s*=\s*"(\/nix\/store\/[a-z0-9]{32}-[^"]+)"\s*;/gm;

/** The packages the cache lists and no longer has. One it does not answer for
 *  is not among them: that can be over when the package is asked for. */
export async function packagesGone(
  cacheBaseUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string[]> {
  const index = await fetchImpl(`${cacheBaseUrl.replace(/\/+$/, "")}/paths.nix`);
  if (!index.ok) return [];
  const listed = [...(await index.text()).matchAll(PACKAGE_LINE)];
  const gone = await Promise.all(
    listed.map(async ([, name = "", path = ""]) => {
      try {
        await askCache(path, cacheBaseUrl, fetchImpl);
      } catch (error) {
        if (error instanceof LinuxSystemGoneError) return [name];
      }
      return [];
    }),
  );
  return gone.flat();
}
