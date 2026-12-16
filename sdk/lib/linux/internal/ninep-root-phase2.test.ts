import { describe, expect, test } from "bun:test";
import type { ModuleWorker } from "../../../platform/make-worker.ts";
import type { WorkerScope } from "../../../platform/worker-scope.ts";
import { createNinePPortFs } from "../../../platform/vendors/unkernel/ninep-port-fs.ts";
import {
  createMemoryByteTree,
  createMemoryMetaStore,
} from "../../../system/files/internal/backends/memory-tree-store.ts";
import { HOME_DIR } from "../../../system/files/internal/backends/tree-user-fs.ts";
import { LINUX_ROOT_SUBPATH } from "../../../system/files/internal/folder-policy.ts";
import { createNinePRootClient } from "./ninep-root-client.ts";
import { startNinePRootSession } from "./ninep-root-session.ts";
import { serveNinePRootWorker, type NinePRootBacking } from "./ninep-root-worker-runtime.ts";
import type { NinePRootWorkerReply, NinePRootWorkerRequest } from "./ninep-root-protocol.ts";
import {
  P9,
  P9_DOTL_VERSION,
  P9_NOFID,
  decodeP9,
  encodeP9,
  type Rlerror,
} from "./ninep-protocol.ts";
import {
  computeNixSha256,
  encodeNar,
  narInfoFingerprint,
  parseNarInfo,
  type NarNode,
} from "./nix-store-materializer.ts";

const enc = new TextEncoder();
const dec = new TextDecoder();

function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.byteLength; i++) s += String.fromCharCode(bytes[i] ?? 0);
  return btoa(s);
}

function createInProcessWorkerBridge(openBacking: () => Promise<NinePRootBacking>): {
  worker: ModuleWorker;
  controlMessageCount: () => number;
} {
  const listeners = new Set<(msg: NinePRootWorkerRequest) => void>();
  let terminated = false;
  let controlMessages = 0;

  const worker = {
    onmessage: null as ((event: MessageEvent<NinePRootWorkerReply>) => void) | null,
    onerror: null as ((event: ErrorEvent) => void) | null,
    postMessage(message: NinePRootWorkerRequest) {
      if (terminated) return;
      controlMessages += 1;
      queueMicrotask(() => {
        if (terminated) return;
        for (const fn of listeners) fn(message);
      });
    },
    terminate() {
      terminated = true;
      listeners.clear();
    },
  } as unknown as ModuleWorker;

  const scope: WorkerScope<NinePRootWorkerRequest, NinePRootWorkerReply> = {
    postMessage(message) {
      if (terminated) return;
      queueMicrotask(() => {
        if (terminated) return;
        worker.onmessage?.({ data: message } as MessageEvent<NinePRootWorkerReply>);
      });
    },
    onMessage(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };

  serveNinePRootWorker(scope, openBacking);

  return {
    worker,
    controlMessageCount: () => controlMessages,
  };
}

async function makeSignedNarEntry(opts: {
  entryName: string;
  node: NarNode;
  signKey?: { name: string; privateKey: CryptoKey };
}) {
  const narBytes = encodeNar(opts.node);
  const narHash = await computeNixSha256(narBytes);
  const digest = opts.entryName.slice(0, 32);
  const url = `nar/${digest}.nar`;
  const lines = [
    `StorePath: /nix/store/${opts.entryName}`,
    `URL: ${url}`,
    "Compression: none",
    `FileHash: ${narHash}`,
    `FileSize: ${String(narBytes.byteLength)}`,
    `NarHash: ${narHash}`,
    `NarSize: ${String(narBytes.byteLength)}`,
  ];
  if (opts.signKey) {
    const info = parseNarInfo(lines.join("\n"));
    const sig = await crypto.subtle.sign(
      "Ed25519",
      opts.signKey.privateKey,
      enc.encode(narInfoFingerprint(info)),
    );
    lines.push(`Sig: ${opts.signKey.name}:${toBase64(new Uint8Array(sig))}`);
  }
  return { digest, url, narBytes, narInfoText: lines.join("\n") + "\n" };
}

describe("Phase 2 direct worker-to-worker MessageChannel 9P transport & dual mounts", () => {
  test("serves dual mounts directly over MessageChannel ports with zero main-thread frame hops", async () => {
    const tree = createMemoryByteTree();
    const meta = createMemoryMetaStore();
    const bridge = createInProcessWorkerBridge(() => Promise.resolve({ tree, meta }));

    const session = await startNinePRootSession({
      engine: "debian",
      createClient: (opts) => createNinePRootClient({ ...opts, createWorker: () => bridge.worker }),
    });

    // Control channel saw only init + 2 attachPort messages; all subsequent 9P traffic
    // must flow directly across the MessageChannel ports without incrementing this counter.
    const controlBefore = bridge.controlMessageCount();

    const rootFs = createNinePPortFs(session.rootChannel.port);
    const nixStoreFs = createNinePPortFs(session.nixStoreChannel.port);

    const rootInfo = await rootFs.ready();
    const nixInfo = await nixStoreFs.ready();
    expect(rootInfo).toMatchObject({
      mountTag: "linuxroot",
      aname: "/debian",
      cacheMode: "none",
      readOnly: false,
    });
    expect(nixInfo).toMatchObject({
      mountTag: "nixstore",
      aname: "/nix/store/aarch64-linux",
      cacheMode: "loose",
      readOnly: true,
    });

    // Exercise POSIX operations over the coherent root MessagePort
    await rootFs.mkdir("/home", 0o755);
    await rootFs.mkdir("/home/eric", 0o755);
    const f = await rootFs.create("/home/eric/hello.txt", 0o644);
    expect(await f.write(0, enc.encode("from-guest"))).toBe(10);
    await f.fsync();
    await f.close();

    // cache=none reports version === 0 so guest never serves stale page cache
    const attr1 = await rootFs.getattr("/home/eric/hello.txt");
    expect(attr1.version).toBe(0);
    expect(attr1.size).toBe(10);

    // Simulate Yore/Text editing the exact same file directly in OPFS while Linux runs
    const opfsFilePath = `${HOME_DIR}${LINUX_ROOT_SUBPATH}/debian/home/eric/hello.txt`;
    await tree.write(opfsFilePath, new Blob(["edited-by-yore-text"]));

    // Coherent cache=none root port immediately sees the host edit!
    const reopened = await rootFs.open("/home/eric/hello.txt", {
      read: true,
      write: false,
      truncate: false,
      append: false,
    });
    expect(dec.decode(await reopened.read(0, 64))).toBe("edited-by-yore-text");
    await reopened.close();

    // Symlink, hard link, rename, statfs, readdir over MessagePort
    await rootFs.symlink("/home/eric/alias.txt", "hello.txt");
    expect(await rootFs.readlink("/home/eric/alias.txt")).toBe("hello.txt");
    await rootFs.link("/home/eric/hello.txt", "/home/eric/hard.txt");
    expect((await rootFs.getattr("/home/eric/hello.txt")).nlink).toBe(2);
    await rootFs.rename("/home/eric/hard.txt", "/home/eric/renamed.txt");
    const entries = await rootFs.readdir("/home/eric");
    expect(entries.map((e) => e.name).sort()).toEqual(["alias.txt", "hello.txt", "renamed.txt"]);
    const sfs = await rootFs.statfs();
    expect(sfs.bsize).toBe(4096);

    // Walking `..` at the engine's attach root stays clamped to `/debian` (cannot escape to sibling engines)
    await tree.mkdir(`${HOME_DIR}${LINUX_ROOT_SUBPATH}/nommu`);
    await tree.write(`${HOME_DIR}${LINUX_ROOT_SUBPATH}/nommu/secret.txt`, new Blob(["isolated"]));
    const escaped = await rootFs.getattr("/../nommu/secret.txt").then(
      () => true,
      () => false,
    );
    expect(escaped).toBe(false);

    // /nix/store mount enforces read-only (EROFS) and reports non-zero loose version
    const nixRootAttr = await nixStoreFs.getattr("/");
    expect(nixRootAttr.type).toBe("dir");
    expect(nixRootAttr.version).toBeGreaterThan(0);
    const mkdirErr = await nixStoreFs.mkdir("/evil", 0o755).then(
      () => null,
      (error: unknown) => error,
    );
    expect(mkdirErr).toMatchObject({ code: "EROFS" });
    const createErr = await nixStoreFs.create("/evil.txt", 0o644).then(
      () => null,
      (error: unknown) => error,
    );
    expect(createErr).toMatchObject({ code: "EROFS" });

    // Confirm ZERO main-thread control-channel messages were sent during all 9P I/O above!
    expect(bridge.controlMessageCount()).toBe(controlBefore);

    await rootFs.close();
    await nixStoreFs.close();
    await session.dispose();
  });

  test("materializes signed /nix/store NAR lazily over 9P MessagePort, coalesces concurrent reads, and rejects corrupt hashes", async () => {
    const tree = createMemoryByteTree();
    const meta = createMemoryMetaStore();

    const keyPair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
    const trustedKey = `yore-nix-1:${toBase64(new Uint8Array(await crypto.subtle.exportKey("raw", keyPair.publicKey)))}`;

    const GOOD_DRV = "cwn3i5s0ad1p1rn9ydg1wd3ql0rm2lri-hello-2.12";
    const BAD_DRV = "ic0fd07z8wg57idmw7q7iy7dc7md6x72-badhash-1.0";
    const MISSING_DRV = "vrynwxc21yv9x77knpscy9fn66sx8f5x-nope-1.0";

    const good = await makeSignedNarEntry({
      entryName: GOOD_DRV,
      signKey: { name: "yore-nix-1", privateKey: keyPair.privateKey },
      node: {
        kind: "directory",
        entries: [
          {
            name: "bin",
            node: {
              kind: "directory",
              entries: [
                {
                  name: "hello",
                  node: {
                    kind: "regular",
                    executable: true,
                    contents: new Uint8Array(enc.encode("#!/bin/sh\necho aarch64-hello\n")),
                    offset: 0,
                    size: 29,
                  },
                },
              ],
            },
          },
        ],
      },
    });
    const bad = await makeSignedNarEntry({
      entryName: BAD_DRV,
      signKey: { name: "yore-nix-1", privateKey: keyPair.privateKey },
      node: {
        kind: "regular",
        executable: false,
        contents: new Uint8Array(enc.encode("original-bytes")),
        offset: 0,
        size: 14,
      },
    });
    const badCorruptBytes = new Uint8Array(bad.narBytes);
    badCorruptBytes[badCorruptBytes.byteLength - 12] =
      (badCorruptBytes[badCorruptBytes.byteLength - 12] ?? 0) ^ 0xaa;

    let goodNarFetches = 0;
    let releaseGoodNar!: () => void;
    const goodNarGate = new Promise<void>((resolve) => {
      releaseGoodNar = resolve;
    });

    const fetchImpl = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith(`/${good.digest}.narinfo`)) {
        return new Response(good.narInfoText, { status: 200 });
      }
      if (url.endsWith(`/${good.url}`)) {
        goodNarFetches += 1;
        await goodNarGate;
        return new Response(good.narBytes, { status: 200 });
      }
      if (url.endsWith(`/${bad.digest}.narinfo`)) {
        return new Response(bad.narInfoText, { status: 200 });
      }
      if (url.endsWith(`/${bad.url}`)) {
        return new Response(badCorruptBytes, { status: 200 });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const bridge = createInProcessWorkerBridge(() => Promise.resolve({ tree, meta, fetchImpl }));
    const session = await startNinePRootSession({
      engine: "debian",
      nixCacheBaseUrl: "https://cache.yore.test",
      trustedPublicKeys: [trustedKey],
      createClient: (opts) => createNinePRootClient({ ...opts, createWorker: () => bridge.worker }),
    });

    const nixStoreFs = createNinePPortFs(session.nixStoreChannel.port);
    await nixStoreFs.ready();

    // Launch 5 concurrent first-reads of /<GOOD_DRV>/bin/hello over the 9P MessagePort
    const concurrentReads = Array.from({ length: 5 }, async () => {
      const f = await nixStoreFs.open(`/${GOOD_DRV}/bin/hello`, {
        read: true,
        write: false,
        truncate: false,
        append: false,
      });
      try {
        return dec.decode(await f.read(0, 128));
      } finally {
        await f.close();
      }
    });

    await Bun.sleep(15);
    releaseGoodNar();
    const outputs = await Promise.all(concurrentReads);
    expect(outputs).toEqual(Array.from({ length: 5 }, () => "#!/bin/sh\necho aarch64-hello\n"));
    expect(goodNarFetches).toBe(1);

    // Verify file landed under the per-architecture OPFS path /nix/store/aarch64-linux/<drv>
    const opfsHelloPath = `${HOME_DIR}${LINUX_ROOT_SUBPATH}/nix/store/aarch64-linux/${GOOD_DRV}/bin/hello`;
    expect(await (await tree.read(opfsHelloPath)).text()).toBe("#!/bin/sh\necho aarch64-hello\n");

    // 404 store miss returns ENOENT
    const missingErr = await nixStoreFs.getattr(`/${MISSING_DRV}`).then(
      () => null,
      (error: unknown) => error,
    );
    expect(missingErr).toMatchObject({ code: "ENOENT" });

    // Corrupt NAR hash returns EIO and leaves zero files on disk
    const badErr = await nixStoreFs.getattr(`/${BAD_DRV}`).then(
      () => null,
      (error: unknown) => error,
    );
    expect(badErr).toMatchObject({ code: "EIO" });
    expect(
      await tree.stat(`${HOME_DIR}${LINUX_ROOT_SUBPATH}/nix/store/aarch64-linux/${BAD_DRV}`),
    ).toBeNull();

    // Stats reflect coalescing, materialization, miss, and integrity failure
    const stats = await session.stats();
    expect(stats.nixStore?.materialized).toBe(1);
    expect(stats.nixStore?.coalesced).toBeGreaterThanOrEqual(4);
    expect(stats.nixStore?.misses).toBeGreaterThanOrEqual(1);
    expect(stats.nixStore?.integrityFailures).toBe(1);

    await nixStoreFs.close();
    await session.dispose();
  });

  test("dual-mount NinePServer router isolates root and nixstore connections across ports", async () => {
    const tree = createMemoryByteTree();
    const meta = createMemoryMetaStore();
    const bridge = createInProcessWorkerBridge(() => Promise.resolve({ tree, meta }));

    const session = await startNinePRootSession({
      engine: "mmu",
      createClient: (opts) => createNinePRootClient({ ...opts, createWorker: () => bridge.worker }),
    });
    const dual = session.createDualMountServer();

    // Negotiate + attach both connections independently
    for (const cid of [dual.rootCid, dual.nixStoreCid]) {
      const ver = decodeP9(
        await dual.handle(
          encodeP9({ type: P9.Tversion, tag: 1, msize: 262144, version: P9_DOTL_VERSION }),
          cid,
        ),
      );
      expect(ver.type).toBe(P9.Rversion);
      const att = decodeP9(
        await dual.handle(
          encodeP9({
            type: P9.Tattach,
            tag: 2,
            fid: 0,
            afid: P9_NOFID,
            uname: "root",
            aname: "/",
            n_uname: 0,
          }),
          cid,
        ),
      );
      expect(att.type).toBe(P9.Rattach);
    }

    // Mutating on root cid succeeds; mutating on nixstore cid fails with EROFS (30)
    const rootMkdir = decodeP9(
      await dual.handle(
        encodeP9({ type: P9.Tmkdir, tag: 3, dfid: 0, name: "etc", mode: 0o755, gid: 0 }),
        dual.rootCid,
      ),
    );
    expect(rootMkdir.type).toBe(P9.Rmkdir);

    const nixMkdir = decodeP9(
      await dual.handle(
        encodeP9({ type: P9.Tmkdir, tag: 4, dfid: 0, name: "bad", mode: 0o755, gid: 0 }),
        dual.nixStoreCid,
      ),
    ) as Rlerror;
    expect(nixMkdir.type).toBe(P9.Rlerror);
    expect(nixMkdir.ecode).toBe(30); // EROFS

    await dual.close();
    await session.dispose();
  });
});
