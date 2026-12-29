import { describe, expect, test } from "bun:test";
import {
  ENGINE_ABI,
  NINEP_NIXSTORE_MOUNT_TAG,
  NINEP_ROOT_MOUNT_TAG,
  VW_DEV_9P_LINUXROOT,
  VW_DEV_9P_NIXSTORE,
  bootNixSystem,
  buildNinePRootCmdline as runtimeBuildNinePRootCmdline,
  createNinePPortServer,
  virtioWasmIrq,
  type bootLinux,
} from "../../../../vendor/linux-wasm/runtime/index.ts";
import { NinePVirtioDevice } from "../../../../vendor/linux-wasm/runtime/virtio/ninep-device.ts";
import {
  SharedQueues,
  makeSharedQueues,
} from "../../../../vendor/linux-wasm/runtime/virtio/shared-queues.ts";
import {
  VRING_DESC_F_NEXT,
  VRING_DESC_F_WRITE,
} from "../../../../vendor/linux-wasm/runtime/virtio/vring.ts";
import {
  P9,
  P9_DOTL_VERSION,
  P9_NOFID,
  decodeP9,
  encodeP9,
  type Rgetattr,
  type Rlerror,
  type Rread,
  type Rreadlink,
  type Rversion,
  type Rwalk,
} from "./ninep-protocol.ts";
import type { ModuleWorker } from "../../../platform/make-worker.ts";
import type { WorkerScope } from "../../../platform/worker-scope.ts";
import {
  createMemoryByteTree,
  createMemoryMetaStore,
} from "../../../system/files/internal/backends/memory-tree-store.ts";
import { HOME_DIR } from "../../../system/files/internal/backends/tree-user-fs.ts";
import {
  LINUX_ROOT_PATH,
  LINUX_ROOT_SUBPATH,
} from "../../../system/files/internal/folder-policy.ts";
import { createNinePPortFs } from "../../../platform/vendors/unkernel/ninep-port-fs.ts";
import { createKernelService } from "../../linux.ts";
import {
  ImageTooOldError,
  NINEP_ROOT_MIN_ENGINE_ABI,
} from "../../../system/packages/internal/linux-channel.ts";
import {
  buildNinePRootCmdline,
  parseNinePRootCmdline,
  type LinuxNinePResetVfs,
} from "./ninep-boot-plan.ts";
import { createNinePRootClient } from "./ninep-root-client.ts";
import type { NinePRootWorkerReply, NinePRootWorkerRequest } from "./ninep-root-protocol.ts";
import { startNinePRootSession } from "./ninep-root-session.ts";
import { LinuxStoppedError } from "./stopped.ts";
import { serveNinePRootWorker, type NinePRootBacking } from "./ninep-root-worker-runtime.ts";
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
  isTerminated: () => boolean;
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
    isTerminated: () => terminated,
  };
}

async function makeSignedNarEntry(opts: {
  entryName: string;
  node: NarNode;
  signKey: { name: string; privateKey: CryptoKey };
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
  const info = parseNarInfo(lines.join("\n"));
  const sig = await crypto.subtle.sign(
    "Ed25519",
    opts.signKey.privateKey,
    enc.encode(narInfoFingerprint(info)),
  );
  lines.push(`Sig: ${opts.signKey.name}:${toBase64(new Uint8Array(sig))}`);
  return { digest, url, narBytes, narInfoText: lines.join("\n") + "\n" };
}

function createMemoryResetVfs(initial: Record<string, "file" | "folder">): {
  vfs: LinuxNinePResetVfs;
  entries: Map<string, "file" | "folder">;
} {
  const entries = new Map<string, "file" | "folder">(Object.entries(initial));
  const vfs: LinuxNinePResetVfs = {
    stat(path) {
      const type = entries.get(path);
      return Promise.resolve(type ? { type } : null);
    },
    list(path) {
      const prefix = path === "/" ? "/" : `${path}/`;
      const out: Array<{ path: string; name: string; type: string }> = [];
      for (const [p, type] of entries) {
        if (!p.startsWith(prefix)) continue;
        const rest = p.slice(prefix.length);
        if (!rest || rest.includes("/")) continue;
        out.push({ path: p, name: rest, type });
      }
      return Promise.resolve(out);
    },
    remove(path) {
      entries.delete(path);
      return Promise.resolve();
    },
  };
  return { vfs, entries };
}

async function installSystem(
  tree: NinePRootBacking["tree"],
  meta: NinePRootBacking["meta"],
  systemPath: string,
): Promise<void> {
  const bridge = createInProcessWorkerBridge(() => Promise.resolve({ tree, meta }));
  const session = await startNinePRootSession({
    engine: "mmu",
    createClient: (clientOpts) =>
      createNinePRootClient({ ...clientOpts, createWorker: () => bridge.worker }),
  });
  const root = createNinePPortFs(session.rootChannel.port, { aname: "/" });
  for (const dir of ["/nix", "/nix/var", "/nix/var/nix", "/nix/var/nix/profiles"])
    await root.mkdir(dir, 0o755);
  await root.symlink("/nix/var/nix/profiles/system", systemPath);
  await root.close();
  await session.dispose();
}

/** A cache that answers and has nothing. */
const emptyServer = (() =>
  Promise.resolve(new Response(null, { status: 404 }))) as unknown as typeof fetch;

function makeFakeImage(
  overrides: { systemPath?: string; nixCacheBaseUrl?: string | null; imageAbi?: number } = {},
) {
  const abi = overrides.imageAbi ?? ENGINE_ABI;
  return {
    vmlinux: new Blob([new Uint8Array([0, 97, 115, 109])]),
    initramfs: new Blob([new Uint8Array([31, 139, 8, 0])]),
    squashfs: new ArrayBuffer(16),
    imageAbi: overrides.imageAbi,
    nixCacheBaseUrl:
      overrides.nixCacheBaseUrl !== undefined
        ? overrides.nixCacheBaseUrl
        : "https://cache.yore.test/nix-cache",
    stateBaseline: overrides.systemPath
      ? {
          source: {
            id: "v15",
            pkgId: "linux-installed",
            isoName: "linux-installed.iso",
            version: "v15",
            url: "https://cache.yore.test/linux-installed.iso",
            bytes: 1024,
            sha256: "0".repeat(64),
            minEngine: abi,
            nixCacheBaseUrl: "https://cache.yore.test/nix-cache",
          },
          overlay: new Blob([new Uint8Array([1, 2, 3, 4])]),
          diskBytes: 1024 * 1024,
          systemPath: overrides.systemPath,
          generation: 1,
          mode: "mmu" as const,
        }
      : undefined,
  };
}

function makeFakeHandle(
  opts: { onKill?: () => void; onConsoleWrite?: (data: string) => void } = {},
) {
  return {
    consoleCount: 2,
    memory: new WebAssembly.Memory({ initial: 1 }),
    console(_vtermno: number) {
      return {
        write(data: Uint8Array | string) {
          opts.onConsoleWrite?.(typeof data === "string" ? data : dec.decode(data));
        },
        onData(_cb: (bytes: Uint8Array) => void) {
          return () => {};
        },
        resize(_cols: number, _rows: number) {},
        reset() {},
      };
    },
    pushIn() {},
    saveDisk() {
      return null;
    },
    hasStateDisk() {
      return false;
    },
    kill() {
      opts.onKill?.();
    },
  };
}

describe("Phase 3a nix-wasm 9P root runtime sync and boot integration", () => {
  test("synced vendor/linux-wasm runtime exposes ENGINE_ABI 15, dev 16/17, IRQs 32/33, and matching cmdline", () => {
    expect(ENGINE_ABI).toBe(15);
    expect(NINEP_ROOT_MOUNT_TAG).toBe("linuxroot");
    expect(NINEP_NIXSTORE_MOUNT_TAG).toBe("nixstore");
    expect(VW_DEV_9P_LINUXROOT).toBe(16);
    expect(VW_DEV_9P_NIXSTORE).toBe(17);
    expect(virtioWasmIrq(VW_DEV_9P_LINUXROOT)).toBe(32);
    expect(virtioWasmIrq(VW_DEV_9P_NIXSTORE)).toBe(33);

    const system = "/nix/store/cwn3i5s0ad1p1rn9ydg1wd3ql0rm2lri-wasm-system";
    const pcCmdline = buildNinePRootCmdline({
      engine: "mmu",
      host: "yorenix",
      user: "eric",
      system,
    });
    const runtimeCmdline = runtimeBuildNinePRootCmdline({
      host: "yorenix",
      user: "eric",
      system,
    });
    expect(pcCmdline).toBe(runtimeCmdline);
    expect(parseNinePRootCmdline(pcCmdline)).toMatchObject({
      root: "linuxroot",
      rootfstype: "9p",
      switchRoot: true,
      arch: "wasm32-linux",
      nixStoreTag: "nixstore",
      nixStoreAname: "/nix/store/wasm32-linux",
      host: "yorenix",
      user: "eric",
      system,
    });
  });

  test("exchanges 9P2000.L frames over MessageChannel between NinePRootSession and synced createNinePPortServer including lazy /nix/store walk/read", async () => {
    const tree = createMemoryByteTree();
    const meta = createMemoryMetaStore();
    const keyPair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
    const trustedKey = `yore-nix-1:${toBase64(new Uint8Array(await crypto.subtle.exportKey("raw", keyPair.publicKey)))}`;

    const GOOD_DRV = "cwn3i5s0ad1p1rn9ydg1wd3ql0rm2lri-wasm-hello-1.0";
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
                    contents: new Uint8Array(enc.encode("#!/bin/sh\necho wasm32-hello\n")),
                    offset: 0,
                    size: 28,
                  },
                },
              ],
            },
          },
        ],
      },
    });

    let narFetches = 0;
    const fetchImpl = ((input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith(`/${good.digest}.narinfo`)) {
        return Promise.resolve(new Response(good.narInfoText, { status: 200 }));
      }
      if (url.endsWith(`/${good.url}`)) {
        narFetches += 1;
        return Promise.resolve(new Response(good.narBytes, { status: 200 }));
      }
      return Promise.resolve(new Response("not found", { status: 404 }));
    }) as typeof fetch;

    const bridge = createInProcessWorkerBridge(() => Promise.resolve({ tree, meta, fetchImpl }));
    const session = await startNinePRootSession({
      engine: "mmu",
      nixCacheBaseUrl: "https://cache.yore.test",
      trustedPublicKeys: [trustedKey],
      createClient: (opts) => createNinePRootClient({ ...opts, createWorker: () => bridge.worker }),
    });

    const controlBefore = bridge.controlMessageCount();
    const rootServer = createNinePPortServer(session.rootChannel.port);
    const nixStoreServer = createNinePPortServer(session.nixStoreChannel.port);

    expect(await rootServer.info()).toMatchObject({
      cid: 1,
      mountTag: "linuxroot",
      aname: "/mmu",
      cacheMode: "none",
      readOnly: false,
    });
    expect(await nixStoreServer.info()).toMatchObject({
      cid: 2,
      mountTag: "nixstore",
      aname: "/nix/store/wasm32-linux",
      cacheMode: "loose",
      readOnly: true,
    });

    // Helper to send a 9P frame through synced createNinePPortServer and decode the reply.
    let tag = 1;
    const rpc = async (server: typeof rootServer, msg: Parameters<typeof encodeP9>[0]) =>
      decodeP9(await server.handle(encodeP9(msg)));

    // 1) linuxroot: Tversion + Tattach + mkdir + create + write + coherent host edit + link/symlink
    const rver = (await rpc(rootServer, {
      type: P9.Tversion,
      tag: tag++,
      msize: 500 * 1024,
      version: P9_DOTL_VERSION,
    })) as Rversion;
    expect(rver.type).toBe(P9.Rversion);
    expect(rver.version).toBe(P9_DOTL_VERSION);

    expect(
      (
        await rpc(rootServer, {
          type: P9.Tattach,
          tag: tag++,
          fid: 0,
          afid: P9_NOFID,
          uname: "root",
          aname: "",
          n_uname: 0,
        })
      ).type,
    ).toBe(P9.Rattach);

    expect(
      (
        await rpc(rootServer, {
          type: P9.Tmkdir,
          tag: tag++,
          dfid: 0,
          name: "home",
          mode: 0o755,
          gid: 0,
        })
      ).type,
    ).toBe(P9.Rmkdir);

    expect(
      (await rpc(rootServer, { type: P9.Twalk, tag: tag++, fid: 0, newfid: 1, wnames: ["home"] }))
        .type,
    ).toBe(P9.Rwalk);
    expect(
      (await rpc(rootServer, { type: P9.Twalk, tag: tag++, fid: 1, newfid: 2, wnames: [] })).type,
    ).toBe(P9.Rwalk);
    expect(
      (
        await rpc(rootServer, {
          type: P9.Tlcreate,
          tag: tag++,
          fid: 2,
          name: "note.txt",
          flags: 0x02,
          mode: 0o644,
          gid: 0,
        })
      ).type,
    ).toBe(P9.Rlcreate);
    expect(
      (
        await rpc(rootServer, {
          type: P9.Twrite,
          tag: tag++,
          fid: 2,
          offset: 0,
          data: enc.encode("from-wasm"),
        })
      ).type,
    ).toBe(P9.Rwrite);
    expect((await rpc(rootServer, { type: P9.Tclunk, tag: tag++, fid: 2 })).type).toBe(P9.Rclunk);

    // Direct host ByteTree edits are immediately visible over the coherent linuxroot port
    expect(
      (
        await rpc(rootServer, {
          type: P9.Twalk,
          tag: tag++,
          fid: 1,
          newfid: 3,
          wnames: ["note.txt"],
        })
      ).type,
    ).toBe(P9.Rwalk);
    const attr = (await rpc(rootServer, {
      type: P9.Tgetattr,
      tag: tag++,
      fid: 3,
      request_mask: 0x3fff,
    })) as Rgetattr;
    expect(attr.type).toBe(P9.Rgetattr);
    expect(attr.size).toBe(9);

    await tree.write(
      `${HOME_DIR}${LINUX_ROOT_SUBPATH}/mmu/home/note.txt`,
      new Blob(["edited-on-host"]),
    );
    expect((await rpc(rootServer, { type: P9.Tlopen, tag: tag++, fid: 3, flags: 0 })).type).toBe(
      P9.Rlopen,
    );
    const hostRead = (await rpc(rootServer, {
      type: P9.Tread,
      tag: tag++,
      fid: 3,
      offset: 0,
      count: 64,
    })) as Rread;
    expect(hostRead.type).toBe(P9.Rread);
    expect(dec.decode(hostRead.data)).toBe("edited-on-host");
    const attrAfterHostEdit = (await rpc(rootServer, {
      type: P9.Tgetattr,
      tag: tag++,
      fid: 3,
      request_mask: 0x3fff,
    })) as Rgetattr;
    expect(attrAfterHostEdit.size).toBe(14);

    // Hard link + symlink + readlink
    expect(
      (await rpc(rootServer, { type: P9.Tlink, tag: tag++, dfid: 1, fid: 3, name: "hard.txt" }))
        .type,
    ).toBe(P9.Rlink);
    expect(
      (
        await rpc(rootServer, {
          type: P9.Tsymlink,
          tag: tag++,
          fid: 1,
          name: "sym.txt",
          symtgt: "note.txt",
          gid: 0,
        })
      ).type,
    ).toBe(P9.Rsymlink);
    expect(
      (
        await rpc(rootServer, {
          type: P9.Twalk,
          tag: tag++,
          fid: 1,
          newfid: 4,
          wnames: ["sym.txt"],
        })
      ).type,
    ).toBe(P9.Rwalk);
    const rlink = (await rpc(rootServer, { type: P9.Treadlink, tag: tag++, fid: 4 })) as Rreadlink;
    expect(rlink.type).toBe(P9.Rreadlink);
    expect(rlink.target).toBe("note.txt");

    // 2) nixstore: Tversion + Tattach (empty aname, matching yore-ninep-root.sh) + lazy NAR walk/read + EROFS
    expect(
      (
        await rpc(nixStoreServer, {
          type: P9.Tversion,
          tag: tag++,
          msize: 500 * 1024,
          version: P9_DOTL_VERSION,
        })
      ).type,
    ).toBe(P9.Rversion);
    expect(
      (
        await rpc(nixStoreServer, {
          type: P9.Tattach,
          tag: tag++,
          fid: 0,
          afid: P9_NOFID,
          uname: "root",
          aname: "",
          n_uname: 0,
        })
      ).type,
    ).toBe(P9.Rattach);

    const walkRes = (await rpc(nixStoreServer, {
      type: P9.Twalk,
      tag: tag++,
      fid: 0,
      newfid: 10,
      wnames: [GOOD_DRV, "bin", "hello"],
    })) as Rwalk;
    expect(walkRes.type).toBe(P9.Rwalk);
    expect(walkRes.qids.length).toBe(3);
    expect(narFetches).toBe(1);

    expect(
      (await rpc(nixStoreServer, { type: P9.Tlopen, tag: tag++, fid: 10, flags: 0 })).type,
    ).toBe(P9.Rlopen);
    const binRead = (await rpc(nixStoreServer, {
      type: P9.Tread,
      tag: tag++,
      fid: 10,
      offset: 0,
      count: 128,
    })) as Rread;
    expect(binRead.type).toBe(P9.Rread);
    expect(dec.decode(binRead.data)).toBe("#!/bin/sh\necho wasm32-hello\n");

    // Materialized under per-arch /nix/store/wasm32-linux/
    const persisted = await tree.read(
      `${HOME_DIR}${LINUX_ROOT_SUBPATH}/nix/store/wasm32-linux/${GOOD_DRV}/bin/hello`,
    );
    expect(await persisted.text()).toBe("#!/bin/sh\necho wasm32-hello\n");

    // RO nixstore rejects mutations with EROFS (30)
    const roErr = (await rpc(nixStoreServer, {
      type: P9.Tmkdir,
      tag: tag++,
      dfid: 0,
      name: "forbidden",
      mode: 0o755,
      gid: 0,
    })) as Rlerror;
    expect(roErr.type).toBe(P9.Rlerror);
    expect(roErr.ecode).toBe(30);

    // Zero main-thread control-channel messages during all 9P I/O
    expect(bridge.controlMessageCount()).toBe(controlBefore);

    await rootServer.close();
    await nixStoreServer.close();
    await session.dispose();
    expect(bridge.isTerminated()).toBe(true);
  });

  test("NinePVirtioDevice dev 16 (linuxroot) and dev 17 (nixstore) service guest vring requests over MessagePort and raise IRQs 32/33", async () => {
    const tree = createMemoryByteTree();
    const meta = createMemoryMetaStore();
    const bridge = createInProcessWorkerBridge(() => Promise.resolve({ tree, meta }));
    const session = await startNinePRootSession({
      engine: "mmu",
      createClient: (opts) => createNinePRootClient({ ...opts, createWorker: () => bridge.worker }),
    });

    const rootServer = createNinePPortServer(session.rootChannel.port);
    const nixStoreServer = createNinePPortServer(session.nixStoreChannel.port);
    const sq = new SharedQueues(makeSharedQueues());

    async function verifyVirtio9pMount(
      devId: number,
      expectedTag: string,
      expectedIrq: number,
      server: typeof rootServer,
    ) {
      const memory = new WebAssembly.Memory({ initial: 2 });
      const dv = new DataView(memory.buffer);
      const u8 = new Uint8Array(memory.buffer);
      const raised: number[] = [];
      let resolveIrq!: () => void;
      const irqFired = new Promise<void>((r) => {
        resolveIrq = r;
      });

      const device = new NinePVirtioDevice({
        dev: devId,
        irq: virtioWasmIrq(devId),
        memory,
        raiseInterrupt(_cpu, irq) {
          raised.push(irq);
          resolveIrq();
        },
        onlineCpus: [0],
        sharedQueues: sq,
        log: () => {},
        tag: expectedTag,
        cid: devId === VW_DEV_9P_LINUXROOT ? 1 : 2,
        server,
      });

      // Verify virtio-9p config space advertises the expected mount tag
      const cfg = new Uint8Array(2 + expectedTag.length);
      device.configRead(0, cfg);
      const tagLen = new DataView(cfg.buffer).getUint16(0, true);
      expect(tagLen).toBe(expectedTag.length);
      expect(dec.decode(cfg.subarray(2, 2 + tagLen))).toBe(expectedTag);

      // Lay out a minimal vring in linear memory: desc@0x1000, avail@0x2000, used@0x3000
      const desc = 0x1000;
      const avail = 0x2000;
      const used = 0x3000;
      const reqAddr = 0x4000;
      const repAddr = 0x5000;
      const reqFrame = encodeP9({
        type: P9.Tversion,
        tag: 1,
        msize: 500 * 1024,
        version: P9_DOTL_VERSION,
      });
      u8.set(reqFrame, reqAddr);

      // Descriptor 0: readable Tversion
      dv.setBigUint64(desc + 0, BigInt(reqAddr), true);
      dv.setUint32(desc + 8, reqFrame.byteLength, true);
      dv.setUint16(desc + 12, VRING_DESC_F_NEXT, true);
      dv.setUint16(desc + 14, 1, true);
      // Descriptor 1: writable Rversion buffer
      dv.setBigUint64(desc + 16, BigInt(repAddr), true);
      dv.setUint32(desc + 24, 256, true);
      dv.setUint16(desc + 28, VRING_DESC_F_WRITE, true);
      dv.setUint16(desc + 30, 0, true);

      // Avail ring: idx=1, ring[0]=0
      dv.setUint16(avail + 2, 1, true);
      dv.setUint16(avail + 4, 0, true);

      sq.set(devId, 0, desc, avail, used, 8);
      device.onNotify(0);
      await irqFired;

      expect(raised).toEqual([expectedIrq]);
      const usedIdx = dv.getUint16(used + 2, true);
      expect(usedIdx).toBe(1);
      const writtenLen = dv.getUint32(used + 8, true);
      const reply = decodeP9(u8.slice(repAddr, repAddr + writtenLen)) as Rversion;
      expect(reply.type).toBe(P9.Rversion);
      expect(reply.version).toBe(P9_DOTL_VERSION);
    }

    await verifyVirtio9pMount(VW_DEV_9P_LINUXROOT, "linuxroot", 32, rootServer);
    await verifyVirtio9pMount(VW_DEV_9P_NIXSTORE, "nixstore", 33, nixStoreServer);

    await rootServer.close();
    await nixStoreServer.close();
    await session.dispose();
  });

  test("createKernelService wires NinePRootSession ports + cmdline into bootNixSystem and tears down cleanly on shutdown and reset", async () => {
    const tree = createMemoryByteTree();
    const meta = createMemoryMetaStore();
    const bridge = createInProcessWorkerBridge(() => Promise.resolve({ tree, meta }));
    const { vfs: resetVfs, entries: resetEntries } = createMemoryResetVfs({
      [LINUX_ROOT_PATH]: "folder",
      [`${LINUX_ROOT_PATH}/debian`]: "folder",
      [`${LINUX_ROOT_PATH}/debian/etc`]: "folder",
      [`${LINUX_ROOT_PATH}/debian/etc/os-release`]: "file",
      [`${LINUX_ROOT_PATH}/mmu`]: "folder",
      [`${LINUX_ROOT_PATH}/mmu/etc`]: "folder",
      [`${LINUX_ROOT_PATH}/mmu/etc/hosts`]: "file",
      [`${LINUX_ROOT_PATH}/mmu/home`]: "folder",
      [`${LINUX_ROOT_PATH}/mmu/home/eric`]: "folder",
      [`${LINUX_ROOT_PATH}/mmu/home/eric/notes.txt`]: "file",
      [`${LINUX_ROOT_PATH}/mmu/root`]: "folder",
      [`${LINUX_ROOT_PATH}/mmu/root/nix-only`]: "file",
      [`${LINUX_ROOT_PATH}/nommu`]: "folder",
      [`${LINUX_ROOT_PATH}/nommu/etc`]: "folder",
      [`${LINUX_ROOT_PATH}/nommu/etc/hosts`]: "file",
      [`${LINUX_ROOT_PATH}/nommu/root`]: "folder",
      [`${LINUX_ROOT_PATH}/nommu/root/nommu-keep`]: "file",
      [`${LINUX_ROOT_PATH}/nix`]: "folder",
      [`${LINUX_ROOT_PATH}/nix/store`]: "folder",
      [`${LINUX_ROOT_PATH}/nix/store/wasm32-linux`]: "folder",
      [`${LINUX_ROOT_PATH}/nix/store/wasm32-linux/drv`]: "file",
    });

    const systemPath = "/nix/store/cwn3i5s0ad1p1rn9ydg1wd3ql0rm2lri-wasm-system";
    // The root has a system of its own: the cache is not asked for one.
    await installSystem(tree, meta, systemPath);
    let capturedBootLinuxArgs: Parameters<typeof bootLinux>[0] | undefined;
    let killCount = 0;
    const consoleWrites: string[] = [];

    const service = createKernelService({
      _fetch: emptyServer,
      mode: () => "mmu",
      ninepRoot: {
        enabled: true,
        host: "yorenix",
        user: "eric",
        resetVfs,
        startSession: (sessionOpts) =>
          startNinePRootSession({
            ...sessionOpts,
            createClient: (clientOpts) =>
              createNinePRootClient({ ...clientOpts, createWorker: () => bridge.worker }),
          }),
      },
      _ensureLinuxImage: () => Promise.resolve(makeFakeImage({ systemPath })),
      _bootNixSystem: async (bootOpts) => {
        // Exercise the real synced bootNixSystem wrapper up to its _bootLinux seam!
        const res = await bootNixSystem({
          ...bootOpts,
          _bootLinux: ((linuxArgs: Parameters<typeof bootLinux>[0]) => {
            capturedBootLinuxArgs = linuxArgs;
            return Promise.resolve(
              makeFakeHandle({
                onKill: () => {
                  killCount += 1;
                },
                onConsoleWrite: (data) => consoleWrites.push(data),
              }),
            );
          }) as unknown as typeof bootLinux,
        });
        return res as unknown as ReturnType<typeof makeFakeHandle>;
      },
    });

    await service.ensureBooted();
    expect(service.isBooted()).toBe(true);
    expect(capturedBootLinuxArgs).toBeDefined();
    expect(capturedBootLinuxArgs?.squashfs).toBeUndefined();
    expect(capturedBootLinuxArgs?.stateDisk).toBeUndefined();
    expect(capturedBootLinuxArgs?.vmlinuxUrl ?? "").toStartWith("blob:");
    expect(capturedBootLinuxArgs?.initrdUrl ?? "").toStartWith("blob:");

    const cmdline = capturedBootLinuxArgs?.cmdline ?? "";
    expect(cmdline).toContain("root=linuxroot");
    expect(cmdline).toContain("rootfstype=9p");
    expect(cmdline).toContain("yore.root=9p");
    expect(cmdline).toContain("yore.switch_root=1");
    expect(cmdline).toContain(`yore.system=${systemPath}`);
    expect(cmdline).toContain("yore.host=yorenix");
    expect(cmdline).toContain("yore.user=eric");

    const ninepRootArg = capturedBootLinuxArgs?.ninepRoot;
    expect(ninepRootArg?.root).toBeInstanceOf(MessagePort);
    expect(ninepRootArg?.nixStore).toBeInstanceOf(MessagePort);
    expect(ninepRootArg?.rootCid).toBe(1);
    expect(ninepRootArg?.nixStoreCid).toBe(2);
    expect(ninepRootArg?.arch).toBe("wasm32-linux");
    expect(ninepRootArg?.nixStoreAname).toBe("/nix/store/wasm32-linux");

    // Shutdown skips state-disk console sync, kills the handle, and disposes the 9P worker
    await service.shutdown();
    expect(consoleWrites).toEqual([]);
    expect(killCount).toBe(1);
    expect(service.isBooted()).toBe(false);
    expect(bridge.isTerminated()).toBe(true);

    // resetLinux({ keepHome: true }) preserves mmu/nommu home/ + root/ and leaves debian/ untouched
    await service.resetLinux({ keepHome: true });
    expect([...resetEntries.keys()].sort()).toEqual([
      LINUX_ROOT_PATH,
      `${LINUX_ROOT_PATH}/debian`,
      `${LINUX_ROOT_PATH}/debian/etc`,
      `${LINUX_ROOT_PATH}/debian/etc/os-release`,
      `${LINUX_ROOT_PATH}/mmu`,
      `${LINUX_ROOT_PATH}/mmu/home`,
      `${LINUX_ROOT_PATH}/mmu/home/eric`,
      `${LINUX_ROOT_PATH}/mmu/home/eric/notes.txt`,
      `${LINUX_ROOT_PATH}/mmu/root`,
      `${LINUX_ROOT_PATH}/mmu/root/nix-only`,
      `${LINUX_ROOT_PATH}/nix`,
      `${LINUX_ROOT_PATH}/nix/store`,
      `${LINUX_ROOT_PATH}/nommu`,
      `${LINUX_ROOT_PATH}/nommu/root`,
      `${LINUX_ROOT_PATH}/nommu/root/nommu-keep`,
    ]);

    // resetLinux({ keepHome: false }) deletes mmu/nommu roots while still preserving debian/
    await service.resetLinux({ keepHome: false });
    expect([...resetEntries.keys()].sort()).toEqual([
      LINUX_ROOT_PATH,
      `${LINUX_ROOT_PATH}/debian`,
      `${LINUX_ROOT_PATH}/debian/etc`,
      `${LINUX_ROOT_PATH}/debian/etc/os-release`,
      `${LINUX_ROOT_PATH}/nix`,
      `${LINUX_ROOT_PATH}/nix/store`,
    ]);
  });

  test("createKernelService disposes NinePRootSession on boot failure and on worker crash", async () => {
    const tree = createMemoryByteTree();
    const meta = createMemoryMetaStore();
    await installSystem(tree, meta, "/nix/store/cwn3i5s0ad1p1rn9ydg1wd3ql0rm2lri-wasm-system");
    const bridge1 = createInProcessWorkerBridge(() => Promise.resolve({ tree, meta }));

    // Case 1: bootNixSystem rejects directly
    const service1 = createKernelService({
      _fetch: emptyServer,
      mode: () => "mmu",
      ninepRoot: {
        enabled: true,
        startSession: (sessionOpts) =>
          startNinePRootSession({
            ...sessionOpts,
            createClient: (clientOpts) =>
              createNinePRootClient({ ...clientOpts, createWorker: () => bridge1.worker }),
          }),
      },
      _ensureLinuxImage: () => Promise.resolve(makeFakeImage()),
      _bootNixSystem: () => Promise.reject(new Error("simulated boot failure")),
    });

    const err1 = await service1.ensureBooted().then(
      () => null,
      (error: unknown) => error,
    );
    expect(err1).toBeInstanceOf(Error);
    expect((err1 as Error).message).toContain("simulated boot failure");
    expect(service1.isBooted()).toBe(false);
    expect(service1.isStarting()).toBe(false);
    expect(bridge1.isTerminated()).toBe(true);

    // Case 2: [worker error] log triggers boot failure while bootNixSystem resolves late
    const bridge2 = createInProcessWorkerBridge(() => Promise.resolve({ tree, meta }));
    let lateKill = 0;
    let resolveLateBoot!: (h: ReturnType<typeof makeFakeHandle>) => void;
    const service2 = createKernelService({
      _fetch: emptyServer,
      mode: () => "mmu",
      ninepRoot: {
        enabled: true,
        startSession: (sessionOpts) =>
          startNinePRootSession({
            ...sessionOpts,
            createClient: (clientOpts) =>
              createNinePRootClient({ ...clientOpts, createWorker: () => bridge2.worker }),
          }),
      },
      _ensureLinuxImage: () => Promise.resolve(makeFakeImage()),
      _bootNixSystem: (bootOpts) => {
        queueMicrotask(() => {
          bootOpts.onLog?.("[worker error] kernel worker died");
        });
        return new Promise((resolve) => {
          resolveLateBoot = resolve;
        });
      },
    });

    const err2 = await service2.ensureBooted().then(
      () => null,
      (error: unknown) => error,
    );
    expect(err2).toBeInstanceOf(Error);
    expect((err2 as Error).message).toContain("kernel worker died");
    expect(bridge2.isTerminated()).toBe(true);
    resolveLateBoot(
      makeFakeHandle({
        onKill: () => {
          lateKill += 1;
        },
      }),
    );
    await Bun.sleep(10);
    expect(lateKill).toBe(1);
  });

  for (const step of [
    "getting the image",
    "opening the root",
    "asking for the system",
    "downloading the system",
    "booting",
  ] as const)
    test(`a stop while Linux is ${step} ends in stopped, never in ready`, async () => {
      const tree = createMemoryByteTree();
      const meta = createMemoryMetaStore();
      const entryName = "cwn3i5s0ad1p1rn9ydg1wd3ql0rm2lri-wasm-system";
      const systemPath = `/nix/store/${entryName}`;
      const isFirstStart = step.endsWith("the system");
      if (!isFirstStart) await installSystem(tree, meta, systemPath);
      const keys = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
      const publicKey = await crypto.subtle.exportKey("raw", keys.publicKey);
      const system = await makeSignedNarEntry({
        entryName,
        signKey: { name: "yore-nix-1", privateKey: keys.privateKey },
        node: { kind: "directory", entries: [] },
      });
      let ended = 0;
      /** A server that takes the last request and then says nothing more. */
      const fetchImpl = ((url: string, init?: RequestInit) => {
        if (step === "downloading the system" && url.endsWith(".narinfo"))
          return Promise.resolve(new Response(system.narInfoText));
        stopHere();
        return new Promise<never>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            ended += 1;
            reject(new Error("aborted"));
          });
        });
      }) as unknown as typeof fetch;
      const bridges: ReturnType<typeof createInProcessWorkerBridge>[] = [];
      const stages: string[] = [];
      let held = true;
      let boots = 0;
      let lateKill = 0;
      let bootLate!: (h: ReturnType<typeof makeFakeHandle>) => void;
      let stopping: Promise<void> | undefined;
      const stopHere = () => {
        stopping = service.shutdown();
      };
      const service = createKernelService({
        _fetch: emptyServer,
        mode: () => "mmu",
        onBootProgress(progress) {
          stages.push(progress.stage);
        },
        ninepRoot: {
          enabled: true,
          trustedPublicKeys: [`yore-nix-1:${toBase64(new Uint8Array(publicKey))}`],
          startSession: (sessionOpts) => {
            if (held && step === "opening the root") stopHere();
            const bridge = createInProcessWorkerBridge(() =>
              Promise.resolve({ tree, meta, fetchImpl }),
            );
            bridges.push(bridge);
            return startNinePRootSession({
              ...sessionOpts,
              createClient: (clientOpts) =>
                createNinePRootClient({ ...clientOpts, createWorker: () => bridge.worker }),
            });
          },
        },
        _ensureLinuxImage: () => {
          if (!held || step !== "getting the image")
            return Promise.resolve(makeFakeImage({ systemPath }));
          stopHere();
          return new Promise<never>(() => {});
        },
        _bootNixSystem: () => {
          boots += 1;
          if (!held || step !== "booting") return Promise.resolve(makeFakeHandle());
          stopHere();
          return new Promise((resolve) => {
            bootLate = resolve;
          });
        },
      });

      const start = await service.ensureBooted().catch((error: unknown) => error);
      expect(start).toBeInstanceOf(LinuxStoppedError);
      await stopping;
      expect(stages.at(-1)).toBe("stopped");
      expect(stages).not.toContain("ready");
      expect(stages).not.toContain("error");
      expect(service.isBooted()).toBe(false);
      expect(service.isStarting()).toBe(false);
      expect(boots).toBe(step === "booting" ? 1 : 0);
      expect(bridges.every((bridge) => bridge.isTerminated())).toBe(true);
      expect(ended).toBe(isFirstStart ? 1 : 0);
      if (step === "booting") {
        bootLate(
          makeFakeHandle({
            onKill: () => {
              lateKill += 1;
            },
          }),
        );
        await Bun.sleep(1);
        expect(lateKill).toBe(1);
        expect(service.isBooted()).toBe(false);
        expect(stages.at(-1)).toBe("stopped");
      }

      held = false;
      if (isFirstStart) await installSystem(tree, meta, systemPath);
      await service.ensureBooted();
      expect(stages.at(-1)).toBe("ready");
      await service.shutdown();
      expect(stages.at(-1)).toBe("stopped");
    });

  test("createKernelService enforces ABI 15 when 9P root is enabled (rejects ABI 14, accepts ABI 15)", async () => {
    const requestedMinAbis: Array<number | undefined> = [];
    let sessionStarted = false;
    let bootCalled = false;

    const abi14Service = createKernelService({
      _fetch: emptyServer,
      mode: () => "mmu",
      ninepRoot: {
        enabled: true,
        startSession: () => {
          sessionStarted = true;
          return Promise.reject(new Error("startSession must not run for ABI 14"));
        },
      },
      _ensureLinuxImage: (deps) => {
        requestedMinAbis.push(deps?.minAbi);
        return Promise.resolve(makeFakeImage({ imageAbi: NINEP_ROOT_MIN_ENGINE_ABI - 1 }));
      },
      _bootNixSystem: () => {
        bootCalled = true;
        return Promise.resolve(makeFakeHandle());
      },
    });

    const error = await abi14Service.ensureBooted().then(
      () => null,
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(ImageTooOldError);
    expect(requestedMinAbis).toEqual([NINEP_ROOT_MIN_ENGINE_ABI]);
    expect(sessionStarted).toBe(false);
    expect(bootCalled).toBe(false);

    // ABI 15 image is accepted for 9P root boot.
    const tree = createMemoryByteTree();
    const meta = createMemoryMetaStore();
    await installSystem(tree, meta, "/nix/store/cwn3i5s0ad1p1rn9ydg1wd3ql0rm2lri-wasm-system");
    const bridge = createInProcessWorkerBridge(() => Promise.resolve({ tree, meta }));
    const abi15Service = createKernelService({
      _fetch: emptyServer,
      mode: () => "mmu",
      ninepRoot: {
        enabled: true,
        startSession: (sessionOpts) =>
          startNinePRootSession({
            ...sessionOpts,
            createClient: (clientOpts) =>
              createNinePRootClient({ ...clientOpts, createWorker: () => bridge.worker }),
          }),
      },
      _ensureLinuxImage: (deps) => {
        requestedMinAbis.push(deps?.minAbi);
        return Promise.resolve(makeFakeImage({ imageAbi: NINEP_ROOT_MIN_ENGINE_ABI }));
      },
      _bootNixSystem: () => Promise.resolve(makeFakeHandle()),
    });

    await abi15Service.ensureBooted();
    expect(abi15Service.isBooted()).toBe(true);
    expect(requestedMinAbis).toEqual([NINEP_ROOT_MIN_ENGINE_ABI, NINEP_ROOT_MIN_ENGINE_ABI]);
    await abi15Service.shutdown();
  });
});
