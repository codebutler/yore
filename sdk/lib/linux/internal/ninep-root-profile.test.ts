import { describe, expect, test } from "bun:test";
import type { ModuleWorker } from "../../../platform/make-worker.ts";
import type { WorkerScope } from "../../../platform/worker-scope.ts";
import {
  createMemoryByteTree,
  createMemoryMetaStore,
} from "../../../system/files/internal/backends/memory-tree-store.ts";
import {
  createNinePPortFs,
  type NinePPortFs,
} from "../../../platform/vendors/unkernel/ninep-port-fs.ts";
import { createLinuxRootFs } from "./linux-root-fs.ts";
import { createNinePRootClient, type NinePRootClientOptions } from "./ninep-root-client.ts";
import {
  purgeNinePRootSubtree,
  readNinePRootFileText,
  readNinePRootProfile,
  rollbackNinePRootGeneration,
} from "./ninep-root-profile.ts";
import type { NinePRootWorkerReply, NinePRootWorkerRequest } from "./ninep-root-protocol.ts";
import { startNinePRootSession } from "./ninep-root-session.ts";
import { serveNinePRootWorker } from "./ninep-root-worker-runtime.ts";
import {
  checkSystemOffered,
  followFirstStart,
  packagesGone,
  prepareSystem,
} from "./system-source.ts";
import {
  LinuxSystemGoneError,
  LinuxSystemUnreachableError,
} from "../../../system/packages/internal/linux-channel.ts";

function makeInMemoryWorkerFactory(
  tree = createMemoryByteTree(),
  meta = createMemoryMetaStore(),
  fetchImpl?: typeof fetch,
) {
  const createWorker = (): ModuleWorker => {
    let clientOnMessage: ((event: MessageEvent<NinePRootWorkerReply>) => void) | null = null;
    let workerOnMessage: ((msg: NinePRootWorkerRequest) => void) | null = null;
    const scope: WorkerScope<NinePRootWorkerRequest, NinePRootWorkerReply> = {
      onMessage(handler) {
        workerOnMessage = handler;
        return () => {
          workerOnMessage = null;
        };
      },
      postMessage(msg) {
        queueMicrotask(() => {
          clientOnMessage?.({ data: msg } as MessageEvent<NinePRootWorkerReply>);
        });
      },
    };
    const stop = serveNinePRootWorker(scope, () => Promise.resolve({ tree, meta, fetchImpl }));
    return {
      get onmessage() {
        return clientOnMessage as ModuleWorker["onmessage"];
      },
      set onmessage(fn) {
        clientOnMessage = fn as ((event: MessageEvent<NinePRootWorkerReply>) => void) | null;
      },
      onerror: null,
      postMessage(msg: unknown) {
        queueMicrotask(() => {
          workerOnMessage?.(msg as NinePRootWorkerRequest);
        });
      },
      terminate() {
        stop();
      },
    };
  };
  const createClient = (opts: NinePRootClientOptions = {}) =>
    createNinePRootClient({ ...opts, createWorker });
  const startSession: typeof startNinePRootSession = (opts) =>
    startNinePRootSession({ ...opts, createClient });
  return { tree, meta, createClient, startSession };
}

describe("ninep-root-profile", () => {
  test("reads profile generations, rolls back atomically, and rejects when no earlier generation exists", async () => {
    const { startSession } = makeInMemoryWorkerFactory();

    const session = await startSession({ engine: "nommu" });
    const fs = createNinePPortFs(session.rootChannel.port, {
      aname: "/",
      cacheMode: "none",
      readOnly: false,
    });
    const nixStoreFs = createNinePPortFs(session.nixStoreChannel.port, {
      aname: "/",
      cacheMode: "loose",
      readOnly: false,
    });
    try {
      const seed = await fs.create("/.yore-ninep-seeded", 0o644);
      await seed.write(0, new TextEncoder().encode("seeded=1\n"));
      await seed.close();
      await fs.mkdir("/root", 0o755);
      const home = await fs.create("/root/persist-nommu", 0o644);
      await home.write(0, new TextEncoder().encode("nommu-home-survives\n"));
      await home.close();

      await fs.mkdir("/nix", 0o755);
      await fs.mkdir("/nix/var", 0o755);
      await fs.mkdir("/nix/var/nix", 0o755);
      await fs.mkdir("/nix/var/nix/profiles", 0o755);
      await fs.symlink(
        "/nix/var/nix/profiles/system-1-link",
        "/nix/store/11111111111111111111111111111111-wasm-system",
      );
      await fs.symlink(
        "/nix/var/nix/profiles/system-2-link",
        "/nix/store/22222222222222222222222222222222-wasm-system",
      );
      await fs.symlink("/nix/var/nix/profiles/system", "system-2-link");
    } finally {
      await fs.close();
      await nixStoreFs.close();
      await session.dispose();
    }

    const before = await readNinePRootProfile("nommu", { startSession });
    expect(before).toEqual({
      mode: "nommu",
      seeded: true,
      generation: 2,
      system: "/nix/store/22222222222222222222222222222222-wasm-system",
      generations: [1, 2],
      nixStoreEntries: 0,
    });
    expect(await readNinePRootFileText("nommu", "/root/persist-nommu", { startSession })).toBe(
      "nommu-home-survives\n",
    );

    const rolled = await rollbackNinePRootGeneration("nommu", { startSession });
    expect(rolled).toEqual({
      generation: 1,
      system: "/nix/store/11111111111111111111111111111111-wasm-system",
      mode: "nommu",
      kernelAbi: rolled.kernelAbi,
    });

    const after = await readNinePRootProfile("nommu", { startSession });
    expect(after.generation).toBe(1);
    expect(after.system).toBe("/nix/store/11111111111111111111111111111111-wasm-system");

    let rollbackError: unknown;
    try {
      await rollbackNinePRootGeneration("nommu", { startSession });
    } catch (error) {
      rollbackError = error;
    }
    expect(rollbackError).toBeInstanceOf(Error);
    expect((rollbackError as Error).message).toContain(
      "No earlier compatible Linux generation is available.",
    );
  });

  test("purgeNinePRootSubtree deletes system files and MetaStore rows while preserving home/root", async () => {
    const { tree, meta, createClient, startSession } = makeInMemoryWorkerFactory();

    const session = await startSession({ engine: "nommu" });
    const fs = createNinePPortFs(session.rootChannel.port, {
      aname: "/",
      cacheMode: "none",
      readOnly: false,
    });
    try {
      const seed = await fs.create("/.yore-ninep-seeded", 0o644);
      await seed.write(0, new TextEncoder().encode("seeded=1\n"));
      await seed.close();
      await fs.mkdir("/etc", 0o755);
      const sys = await fs.create("/etc/persist-nommu-sys", 0o644);
      await sys.write(0, new TextEncoder().encode("sys\n"));
      await sys.close();
      await fs.mkdir("/root", 0o755);
      const home = await fs.create("/root/persist-nommu", 0o644);
      await home.write(0, new TextEncoder().encode("home\n"));
      await home.close();
    } finally {
      await fs.close();
      await session.dispose();
    }

    await purgeNinePRootSubtree({
      subPath: "/nommu",
      deleteRoot: false,
      preserveNames: ["home", "root"],
      createClient,
    });

    expect(await readNinePRootFileText("nommu", "/root/persist-nommu", { startSession })).toBe(
      "home\n",
    );
    expect(await readNinePRootFileText("nommu", "/etc/persist-nommu-sys", { startSession })).toBe(
      null,
    );
    const snap = await readNinePRootProfile("nommu", { startSession });
    expect(snap.seeded).toBe(false);
    expect(tree.paths().some((p) => p.includes("etc"))).toBe(false);
    expect(meta.rows("entries").some((r) => r.name === "persist-nommu-sys")).toBe(false);
  });

  test("serializes pipelined 9P frames on an attached port without symlink/create races", async () => {
    const { startSession } = makeInMemoryWorkerFactory();
    const session = await startSession({ engine: "debian" });
    const fs = createNinePPortFs(session.rootChannel.port, {
      aname: "/",
      cacheMode: "none",
      readOnly: false,
    });
    try {
      await fs.mkdir("/usr", 0o755);
      // Issue a burst of overlapping symlinks + immediate getattr/readlink lookups
      // on the same port to exercise per-connection FIFO frame serialization.
      await Promise.all(
        Array.from({ length: 20 }, (_, i) =>
          (async () => {
            const p = `/usr/link-${String(i)}`;
            await fs.symlink(p, `/target/${String(i)}`);
            const [attr, target] = await Promise.all([fs.getattr(p), fs.readlink(p)]);
            expect(attr.type).toBe("symlink");
            expect(target).toBe(`/target/${String(i)}`);
          })(),
        ),
      );
    } finally {
      await fs.close();
      await session.dispose();
    }
  });

  test("LinuxRootFs preserves file sizes across reload under cache=loose (including legacy rows without attrs.size)", async () => {
    const tree = createMemoryByteTree();
    const meta = createMemoryMetaStore();
    const fs1 = createLinuxRootFs({
      tree,
      meta,
      cachePolicy: { defaultMode: "loose" },
    });
    await fs1.init();
    const binDir = await fs1.mkdir(fs1.rootInodeId, "bin", 0o755, 0, 0);
    const created = await fs1.createFile(binDir.inodeId, "busybox", 0o755, 0, 0, 2);
    const payload = new TextEncoder().encode("#!/bin/sh\necho ok\n");
    await fs1.write(created.handle, 0, payload);
    await fs1.close(created.handle);
    await fs1.dispose();

    // Reload with cache=loose: attrs.size persisted in MetaStore keeps size exact.
    const fs2 = createLinuxRootFs({
      tree,
      meta,
      cachePolicy: { defaultMode: "loose" },
    });
    await fs2.init();
    const bin2 = await fs2.lookup(fs2.rootInodeId, "bin");
    if (!bin2) throw new Error("expected /bin after reload");
    const bb2 = await fs2.lookup(bin2.inodeId, "busybox");
    if (!bb2) throw new Error("expected /bin/busybox after reload");
    expect(bb2.size).toBe(payload.byteLength);
    const st2 = await fs2.getattr(bb2.inodeId);
    expect(st2.size).toBe(payload.byteLength);
    await fs2.dispose();

    // Legacy MetaStore row without attrs.size: still hydrates real OPFS size once.
    const rows = await meta.transact("readonly", (tx) => tx.getAll("entries"));
    const bbRow = rows.find((r) => r.name === "busybox");
    if (!bbRow) throw new Error("expected busybox MetaStore row");
    await meta.transact("readwrite", async (tx) => {
      const attrs = { ...bbRow.attrs };
      delete attrs.size;
      await tx.put("entries", { ...bbRow, attrs });
    });

    const fs3 = createLinuxRootFs({
      tree,
      meta,
      cachePolicy: { defaultMode: "loose" },
    });
    await fs3.init();
    const bin3 = await fs3.lookup(fs3.rootInodeId, "bin");
    if (!bin3) throw new Error("expected /bin on legacy reload");
    const bb3 = await fs3.lookup(bin3.inodeId, "busybox");
    if (!bb3) throw new Error("expected /bin/busybox on legacy reload");
    expect(bb3.size).toBe(payload.byteLength);
    const st3 = await fs3.getattr(bb3.inodeId);
    expect(st3.size).toBe(payload.byteLength);
    await fs3.dispose();
  });
});

describe("where a system comes from", () => {
  const CACHE = "https://cache.yore.test/nix-cache";
  const SYSTEM = "/nix/store/33333333333333333333333333333333-wasm-system";
  const answers = (status: number) =>
    (() => Promise.resolve(new Response(null, { status }))) as unknown as typeof fetch;
  const offline = (() => Promise.reject(new TypeError("offline"))) as unknown as typeof fetch;
  const failure = (work: Promise<unknown>) =>
    work.then(
      () => null,
      (error: unknown) => error,
    );

  for (const mode of ["mmu", "nommu"] as const) {
    test(`${mode}: a system the cache lost is told from a cache out of reach`, async () => {
      for (const [fetchImpl, expected] of [
        [answers(404), LinuxSystemGoneError],
        [answers(503), LinuxSystemUnreachableError],
        [offline, LinuxSystemUnreachableError],
      ] as const) {
        const { startSession } = makeInMemoryWorkerFactory(undefined, undefined, fetchImpl);
        const offer = { system: SYSTEM, cacheBaseUrl: CACHE };
        expect(
          await failure(checkSystemOffered(offer, mode, { startSession, fetchImpl })),
        ).toBeInstanceOf(expected);
        const session = await startSession({ engine: mode, nixCacheBaseUrl: CACHE });
        expect(await failure(prepareSystem(session, SYSTEM, CACHE, fetchImpl))).toBeInstanceOf(
          expected,
        );
        await session.dispose();
      }
    });

    test(`${mode}: a computer with a system asks nobody`, async () => {
      let asked = 0;
      const fetchImpl = (() => {
        asked += 1;
        return Promise.resolve(new Response(null, { status: 404 }));
      }) as unknown as typeof fetch;
      const { startSession } = makeInMemoryWorkerFactory(undefined, undefined, fetchImpl);
      const first = await startSession({ engine: mode });
      const root = createNinePPortFs(first.rootChannel.port, { aname: "/" });
      for (const dir of ["/nix", "/nix/var", "/nix/var/nix", "/nix/var/nix/profiles"])
        await root.mkdir(dir, 0o755);
      await root.symlink("/nix/var/nix/profiles/system", "system-1-link");
      await root.close();
      await first.dispose();

      await checkSystemOffered({ system: SYSTEM, cacheBaseUrl: CACHE }, mode, {
        startSession,
        fetchImpl,
      });
      const session = await startSession({ engine: mode, nixCacheBaseUrl: CACHE });
      expect(await prepareSystem(session, SYSTEM, CACHE, fetchImpl)).toBe(false);
      await session.dispose();
      expect(asked).toBe(0);
    });
  }

  test("a system counts as installed once it has come up", async () => {
    const { startSession } = makeInMemoryWorkerFactory(undefined, undefined, answers(404));
    const start = async () => {
      const session = await startSession({ engine: "nommu", nixCacheBaseUrl: CACHE });
      const root = createNinePPortFs(session.rootChannel.port, { aname: "/" });
      return { session, root };
    };
    // The system is in the store, without a part that it needs.
    const store = await startSession({ engine: "nommu" });
    const { port } = await store.client.connectChannel({
      mountTag: "all",
      aname: "/",
      cacheMode: "none",
    });
    const all = createNinePPortFs(port, { aname: "/" });
    let folder = "";
    for (const part of [...store.plan.nixStore.aname.split("/"), SYSTEM.slice(11)].filter(
      Boolean,
    )) {
      folder += `/${part}`;
      await all.mkdir(folder, 0o755).catch(() => undefined);
    }
    await all.close();
    await store.dispose();

    const guestLinks = async (root: NinePPortFs) => {
      for (const dir of ["/nix", "/nix/var", "/nix/var/nix", "/nix/var/nix/profiles"])
        await root.mkdir(dir, 0o755).catch(() => undefined);
      await root.symlink("/nix/var/nix/profiles/system-1-link", SYSTEM);
      await root.symlink("/nix/var/nix/profiles/system", "system-1-link");
    };
    const profile = (root: NinePPortFs) =>
      root.readlink("/nix/var/nix/profiles/system").catch(() => null);

    const first = await start();
    expect(await prepareSystem(first.session, SYSTEM, CACHE, answers(404))).toBe(true);
    await guestLinks(first.root);
    const missing = createNinePPortFs(first.session.nixStoreChannel.port, {
      aname: "/",
      readOnly: true,
    });
    await missing.getattr("/77777777777777777777777777777777-part").catch(() => undefined);
    const trouble = await new Promise<unknown>((resolve) => {
      followFirstStart(first.session, {
        onConsole: () => () => {},
        onUp: () => {
          resolve("up");
        },
        onTrouble: resolve,
        everyMs: 1,
        quietMs: 5,
      });
    });
    expect(trouble).toBeInstanceOf(LinuxSystemGoneError);
    await first.session.dispose();

    // The next start is a first one again, and chooses its system anew.
    const second = await start();
    expect(await prepareSystem(second.session, SYSTEM, CACHE, answers(404))).toBe(true);
    expect(await profile(second.root)).toBeNull();
    await guestLinks(second.root);
    await new Promise<void>((resolve) => {
      followFirstStart(second.session, {
        onConsole: (hear) => {
          queueMicrotask(() => {
            hear(new TextEncoder().encode("~ # "));
            hear(new TextEncoder().encode("\r\n\u001b[1;32mroot@yore\u001b[0m:~# "));
          });
          return () => {};
        },
        onUp: resolve,
        onTrouble: () => {},
      });
    });
    await second.session.dispose();

    const third = await start();
    expect(await prepareSystem(third.session, undefined, undefined)).toBe(false);
    expect(await profile(third.root)).toBe("system-1-link");
    await third.session.dispose();
  });

  test("names the packages the cache lists and no longer has", async () => {
    let last = 200;
    const index = `{
guest-cc = "/nix/store/44444444444444444444444444444444-guest-cc";
make-wasm32 = "/nix/store/55555555555555555555555555555555-make";
guest-cxx = "/nix/store/66666666666666666666666666666666-guest-cxx";
}`;
    const fetchImpl = ((url: string) => {
      if (url.endsWith("/paths.nix")) return Promise.resolve(new Response(index));
      const status = url.includes("/444") ? 404 : url.includes("/555") ? 200 : last;
      return Promise.resolve(new Response(null, { status }));
    }) as unknown as typeof fetch;
    expect(await packagesGone(CACHE, fetchImpl)).toEqual(["guest-cc"]);
    last = 503;
    expect(await failure(packagesGone(CACHE, fetchImpl))).toBeInstanceOf(
      LinuxSystemUnreachableError,
    );
  });
});
