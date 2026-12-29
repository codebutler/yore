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

const PART_GONE = "Part of the Linux system is no longer on the server.";
const UNREACHABLE = "Can't reach the download server.";
const SLOW = "Linux is taking longer than usual to start.";

/** Follows a first start until the system has come up: until a login shell
 *  runs in it. Says when a part of it is missing or nothing moves any more,
 *  and never ends it. Answers how to stop following. */
export function followFirstStart(
  session: NinePRootSession,
  opts: {
    readonly onUp: () => void;
    /** Settles when the question is answered or `closed`. */
    readonly onTrouble: (message: string, closed: AbortSignal) => Promise<void>;
    readonly everyMs?: number;
    /** How long a missing part may be made good before it is told. */
    readonly missingMs?: number;
    /** How long nothing may move, and how long an answer holds. */
    readonly quietMs?: number;
    readonly clock?: () => number;
  },
): () => void {
  const { everyMs = 1_000, missingMs = 60_000, quietMs = 300_000 } = opts;
  const clock = opts.clock ?? (() => performance.now());
  const ended = new AbortController();
  const answered = new AbortController();
  let up = false;
  let asking = false;
  let received = -1;
  let requests = -1;
  let errors = 0;
  let looked = clock();
  let arrivedAt = looked;
  let movedAt = looked;
  let notBefore = 0;

  const look = async () => {
    const { server, nixStore } = await session.stats();
    if (ended.signal.aborted) return;
    if (server.shells > 0) {
      if (!up) {
        up = true;
        answered.abort();
        opts.onUp();
      }
      await withMount(session, "root", endFirstStart);
      ended.abort();
      return;
    }
    const now = clock();
    const slept = now - looked > 10 * everyMs + 10_000;
    looked = now;
    const bytes = nixStore?.bytesReceived ?? 0;
    if (slept || bytes !== received) {
      received = bytes;
      errors = nixStore?.fetchErrors ?? 0;
      arrivedAt = movedAt = now;
    }
    if (server.requests !== requests) {
      requests = server.requests;
      movedAt = now;
    }
    if (asking || now < notBefore) return;
    // A system without one of its programs may start it again and again, so
    // only what arrives counts here.
    const missing = Boolean(nixStore?.misses) && now - arrivedAt >= missingMs;
    if (!missing && now - movedAt < quietMs) return;
    const failed = (nixStore?.fetchErrors ?? 0) > errors;
    asking = true;
    void opts
      .onTrouble(missing ? PART_GONE : failed ? UNREACHABLE : SLOW, answered.signal)
      .catch(() => undefined)
      .then(() => {
        asking = false;
        notBefore = clock() + quietMs;
      });
  };
  const stop = () => {
    ended.abort();
    answered.abort();
  };
  void (async () => {
    while (!ended.signal.aborted) {
      await look().catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, everyMs));
    }
  })();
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
