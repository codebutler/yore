// Whether a nix-wasm system can be had before anything of it is started. The
// guest fetches its system from the binary cache as it boots; one that is not
// there boots an empty root, which looks installed and has nothing in it.

import {
  createNinePPortFs,
  type NinePPortFs,
} from "../../../platform/vendors/unkernel/ninep-port-fs.ts";
import {
  LinuxSystemGoneError,
  LinuxSystemUnreachableError,
} from "../../../system/packages/internal/linux-channel.ts";
import type { NixWasmMode } from "./mode.ts";
import {
  beginFirstStart,
  endFirstStart,
  hasNinePRootSystem,
  hasSystemProfile,
  storeEntry,
  type NinePRootProfileOptions,
} from "./ninep-root-profile.ts";
import type { NinePRootSession } from "./ninep-root-session.ts";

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
 *  computer has one already or cannot tell. */
export async function checkSystemOffered(
  { system, cacheBaseUrl }: { readonly system: string; readonly cacheBaseUrl: string },
  mode: NixWasmMode,
  options: NinePRootProfileOptions & { readonly fetchImpl?: typeof fetch } = {},
): Promise<void> {
  if (await hasNinePRootSystem(mode, system, options).catch(() => true)) return;
  await askCache(system, cacheBaseUrl, options.fetchImpl ?? fetch);
}

/** Runs `use` with a view of one of the session's two mounts. */
async function withMount<T>(
  { client, plan }: NinePRootSession,
  name: "root" | "nixStore",
  use: (view: NinePPortFs) => Promise<T>,
): Promise<T> {
  const mount = plan[name];
  const readOnly = name === "nixStore";
  const { port } = await client.connectChannel({
    mountTag: mount.tag,
    aname: mount.aname,
    cacheMode: mount.cacheMode,
    readOnly,
  });
  const view = createNinePPortFs(port, { aname: "/", readOnly });
  try {
    return await use(view);
  } finally {
    await view.close().catch(() => undefined);
  }
}

/** Makes sure that a root with no system gets one: fetches `system` as the
 *  guest's own first look would, and marks the root until it has come up.
 *  Answers whether this is a first start. A root that has a system is left
 *  alone. */
export async function prepareSystem(
  session: NinePRootSession,
  system: string | undefined,
  cacheBaseUrl: string | undefined,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  if (await withMount(session, "root", hasSystemProfile)) return false;
  if (!system) throw new LinuxSystemUnreachableError();
  try {
    await withMount(session, "nixStore", (store) => store.getattr(`/${storeEntry(system)}`));
  } catch (error) {
    if (!cacheBaseUrl) throw new LinuxSystemUnreachableError(error);
    await askCache(system, cacheBaseUrl, fetchImpl);
    console.warn("[linux] the system could not be downloaded:", error);
    throw new Error("Couldn't download the Linux system. Try again.", { cause: error });
  }
  await withMount(session, "root", beginFirstStart);
  return true;
}

/** The prompt of a system's own shell; the one of a root without a system is
 *  only "~ # ". */
const PROMPT = /[\w.-]+@[^:\s]+:[^\n]*[#$] $/;
const COLOR = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

/** Follows a first start until the system has come up, or until nothing more
 *  arrives of a system with a missing part. Answers how to stop following. */
export function followFirstStart(
  session: NinePRootSession,
  opts: {
    readonly onConsole: (hear: (bytes: Uint8Array) => void) => () => void;
    readonly onUp: () => void;
    readonly onTrouble: (error: Error) => void;
    readonly everyMs?: number;
    readonly quietMs?: number;
  },
): () => void {
  const { everyMs = 5_000, quietMs = 120_000 } = opts;
  const decoder = new TextDecoder();
  let tail = "";
  let arrived = -1;
  let errors = 0;
  let since = performance.now();
  let over = false;
  let stopHearing = () => {};
  const stop = () => {
    over = true;
    clearInterval(timer);
    stopHearing();
  };
  const look = async () => {
    const stats = (await session.stats()).nixStore;
    if (over || !stats) return;
    if (stats.bytesDownloaded !== arrived) {
      arrived = stats.bytesDownloaded;
      errors = stats.fetchErrors;
      since = performance.now();
      return;
    }
    if (performance.now() - since < quietMs) return;
    // An error before the last arrival has been made good.
    if (!stats.misses && stats.fetchErrors === errors) return;
    stop();
    opts.onTrouble(stats.misses ? new LinuxSystemGoneError() : new LinuxSystemUnreachableError());
  };
  const timer = setInterval(() => void look().catch(() => undefined), everyMs);
  stopHearing = opts.onConsole((bytes) => {
    if (over) return;
    tail = (tail + decoder.decode(bytes, { stream: true })).slice(-2048);
    if (!PROMPT.test(tail.replace(COLOR, ""))) return;
    stop();
    withMount(session, "root", endFirstStart).then(opts.onUp, (error: unknown) => {
      console.warn("[linux] the first start could not be noted:", error);
      opts.onUp();
    });
  });
  return stop;
}

const PACKAGE_LINE = /^\s*"?([\w.+-]+)"?\s*=\s*"(\/nix\/store\/[a-z0-9]{32}-[^"]+)"\s*;/gm;

/** The packages the cache lists and no longer has. Rejects when it does not
 *  answer for one. */
export async function packagesGone(
  cacheBaseUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string[]> {
  const index = await fetchImpl(`${cacheBaseUrl.replace(/\/+$/, "")}/paths.nix`);
  if (!index.ok) throw new LinuxSystemUnreachableError(`HTTP ${String(index.status)}`);
  const listed = [...(await index.text()).matchAll(PACKAGE_LINE)];
  const gone = await Promise.all(
    listed.map(async ([, name = "", path = ""]) => {
      try {
        await askCache(path, cacheBaseUrl, fetchImpl);
      } catch (error) {
        if (error instanceof LinuxSystemGoneError) return [name];
        throw error;
      }
      return [];
    }),
  );
  return gone.flat();
}
