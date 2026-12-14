import { fixturePromise } from "../../../std/testing/promise.ts";
import { required as requireFixture } from "../../../std/testing/required.ts";
import { beforeAll, afterAll, describe, it, expect } from "bun:test";
import {
  DEFAULT_STATE_DISK_BYTES,
  LINUX_LOCK_NAME,
  linuxRoot,
  acknowledgeGuestBootExport,
  advertiseGuestBootDurability,
  commitInstalledLinuxState,
  archiveGuestBootMirror,
  appendStateDiskOverlay,
  applyStateDiskOverlayBytes,
  loadBootMirror,
  guestBootExportManifest,
  guestBootExportProgress,
  guestBootCommitMatches,
  loadBootGeneration,
  listBootGenerations,
  linuxDiskPath,
  linuxDiskJournalDir,
  linuxBootDir,
  linuxBootCurrentDir,
  linuxBootSelectedPath,
  linuxStatePath,
  resetLinuxState,
  rollbackBootGeneration,
  saveLinuxState,
  loadLinuxState,
  saveStateDiskOverlay,
  loadStateDiskOverlay,
  materializeStateDiskImage,
  recoverInterruptedLinuxInstall,
  stateDiskOverlayByteLength,
  STATE_SECTOR,
  writeBootMirror,
  writeBootSelection,
  type LinuxStoreVfs,
} from "./linux-store.ts";
import { packDiskOverlay } from "../../emulator/disk-overlay.ts";
import { bindWorkerHost } from "../../../platform/worker-host.ts";
import { nativeWorkerHost } from "../../../platform/native/worker-host.ts";
import { bindVfsFolders } from "../../../system/testing/internal/folders.ts";

// Services here ask the bound filesystem for their folders.
let releaseFolders: () => void = () => {};
beforeAll(() => {
  releaseFolders = bindVfsFolders();
});
afterAll(() => {
  releaseFolders();
});

/** In-memory VFS fake for linux-store I/O tests. */
function memVfs(): LinuxStoreVfs {
  const nodes = new Map<
    string,
    {
      type: string;
      blob?: Blob;
      body?: string;
      size?: number;
    }
  >();
  nodes.set("/Home", { type: "folder" });
  nodes.set("/Home/Library", { type: "folder" });

  return {
    stat(path) {
      return fixturePromise(() => {
        const n = nodes.get(path);
        if (!n) return null;
        return {
          type: n.type,
          size: n.size ?? (n.blob ? n.blob.size : n.body?.length),
        };
      });
    },
    mkdir(path) {
      return fixturePromise(() => {
        nodes.set(path, { type: "folder" });
      });
    },
    write(path, record) {
      return fixturePromise(() => {
        const blob =
          record.blob instanceof Blob
            ? record.blob
            : typeof record.body === "string"
              ? new Blob([record.body])
              : new Blob([]);
        nodes.set(path, {
          type: "file",
          blob,
          body: typeof record.body === "string" ? record.body : undefined,
          size: blob.size,
        });
      });
    },
    openWrite(path, opts) {
      return fixturePromise(() => {
        let closed = false;
        return {
          write(chunk) {
            return fixturePromise(() => {
              if (closed) throw new Error("EBADF");
              const previous = opts.append ? nodes.get(path)?.blob : undefined;
              const blob = new Blob(previous ? [previous, chunk] : [chunk]);
              nodes.set(path, { type: "file", blob, size: blob.size });
            });
          },
          close() {
            return fixturePromise(() => {
              closed = true;
            });
          },
        };
      });
    },
    readBlob(path) {
      return fixturePromise(() => {
        const n = nodes.get(path);
        if (!n || n.type === "folder") throw new Error("ENOENT " + path);
        if (n.blob) return n.blob;
        return new Blob([n.body || ""]);
      });
    },
    remove(path) {
      return fixturePromise(() => {
        nodes.delete(path);
      });
    },
    list(path) {
      return fixturePromise(() => {
        const prefix = path.endsWith("/") ? path : path + "/";
        const out = [];
        for (const p of nodes.keys()) {
          if (!p.startsWith(prefix)) continue;
          const rest = p.slice(prefix.length);
          if (!rest || rest.includes("/")) continue;
          out.push({ path: p, name: rest });
        }
        return out;
      });
    },
  };
}

describe("linux-store", () => {
  it("exposes the lock name and default disk size", () => {
    expect(LINUX_LOCK_NAME).toBe("cb.linux.state");
    expect(DEFAULT_STATE_DISK_BYTES).toBe(1792 * 1024 * 1024);
    expect(DEFAULT_STATE_DISK_BYTES % STATE_SECTOR).toBe(0);
    expect(linuxRoot()).toBe("/Home/Library/Linux");
  });

  it("applies CBHD dirties onto a zero image (pure)", () => {
    const sector = new Uint8Array(STATE_SECTOR);
    sector[0] = 0xab;
    const overlay = packDiskOverlay([{ index: 2, data: sector }], STATE_SECTOR);
    const image = applyStateDiskOverlayBytes(STATE_SECTOR * 4, overlay);
    expect(image.byteLength).toBe(STATE_SECTOR * 4);
    expect(image[STATE_SECTOR * 2]).toBe(0xab);
    expect(image[0]).toBe(0);
  });

  it("round-trips state.json via injectable VFS", async () => {
    const v = memVfs();
    await saveLinuxState({ installed: true, diskBytes: 1024 * 1024, generation: 3 }, v);
    const s = await loadLinuxState(v);
    expect(s?.installed).toBe(true);
    expect(s?.generation).toBe(3);
    expect(s?.diskBytes).toBe(1024 * 1024);
  });

  it("keeps the pinned preseeded base when activation metadata is committed", () => {
    const base = {
      id: "15d12ce6",
      pkgId: "linux-nommu-installed",
      isoName: "linux-installed.iso",
      version: "15d12ce6",
      url: "https://example.test/linux-installed.iso",
      bytes: 1,
      sha256: "abc",
      minEngine: 0,
      nixCacheBaseUrl: null,
    };
    expect(
      commitInstalledLinuxState(
        { installed: false, diskBytes: 4096, base, pendingProfileSwitch: true },
        {
          bootMode: "nommu",
          diskBytes: 8192,
          generation: 1,
          kernelAbi: 14,
          systemPath: "/nix/store/system",
        },
      ),
    ).toEqual({
      installed: true,
      bootMode: "nommu",
      diskBytes: 4096,
      generation: 1,
      kernelAbi: 14,
      systemPath: "/nix/store/system",
      base,
    });
  });

  it("keeps MMU's legacy disk and NOMMU's installed disk isolated", async () => {
    const v = memVfs();
    expect(linuxStatePath("mmu")).toBe(`${linuxRoot()}/state.json`);
    expect(linuxDiskPath("mmu")).toBe(`${linuxRoot()}/disks/vdb`);
    expect(linuxStatePath("nommu")).toBe(`${linuxRoot()}/state-nommu.json`);
    expect(linuxDiskPath("nommu")).toBe(`${linuxRoot()}/disks/vdb-nommu`);

    await saveLinuxState({ installed: true, diskBytes: 2048, systemPath: "/nix/store/mmu" }, v);
    await saveLinuxState(
      { installed: true, diskBytes: 2048, systemPath: "/nix/store/nommu" },
      v,
      "nommu",
    );

    const mmuSector = new Uint8Array(STATE_SECTOR);
    mmuSector[0] = 0x4d;
    const nommuSector = new Uint8Array(STATE_SECTOR);
    nommuSector[0] = 0x4e;
    await saveStateDiskOverlay(
      new Blob([packDiskOverlay([{ index: 1, data: mmuSector }], STATE_SECTOR)]),
      v,
    );
    await saveStateDiskOverlay(
      new Blob([packDiskOverlay([{ index: 2, data: nommuSector }], STATE_SECTOR)]),
      v,
      "nommu",
    );

    expect((await loadLinuxState(v))?.systemPath).toBe("/nix/store/mmu");
    expect((await loadLinuxState(v, "nommu"))?.systemPath).toBe("/nix/store/nommu");
    const mmu = await materializeStateDiskImage(STATE_SECTOR * 4, v);
    const nommu = await materializeStateDiskImage(STATE_SECTOR * 4, v, "nommu");
    expect(mmu[STATE_SECTOR]).toBe(0x4d);
    expect(mmu[STATE_SECTOR * 2]).toBe(0);
    expect(nommu[STATE_SECTOR]).toBe(0);
    expect(nommu[STATE_SECTOR * 2]).toBe(0x4e);
  });

  it("repairs the old oversized disk on an incomplete install without shrinking installed data", async () => {
    const v = memVfs();
    const legacyBytes = 2 * 1024 * 1024 * 1024;
    await saveLinuxState({ installed: false, diskBytes: legacyBytes }, v);
    expect((await loadLinuxState(v))?.diskBytes).toBe(DEFAULT_STATE_DISK_BYTES);

    await saveLinuxState({ installed: true, diskBytes: legacyBytes }, v);
    expect((await loadLinuxState(v))?.diskBytes).toBe(legacyBytes);
  });

  it("retries an interrupted install that committed metadata without a disk frame", async () => {
    const v = memVfs();
    await saveLinuxState(
      {
        installed: true,
        bootMode: "nommu",
        diskBytes: DEFAULT_STATE_DISK_BYTES,
        generation: 1,
        kernelAbi: 14,
        systemPath: "/nix/store/interrupted-system",
      },
      v,
      "nommu",
    );
    await writeBootMirror(
      {
        generation: 1,
        vmlinux: new Uint8Array([1]),
        initramfs: new Uint8Array([2]),
        manifest: {
          generation: 1,
          kernelAbi: 14,
          mode: "nommu",
          system: "/nix/store/interrupted-system",
        },
      },
      v,
    );

    const interrupted = await loadLinuxState(v, "nommu");
    expect(interrupted?.installed).toBe(true);
    const recovered = await recoverInterruptedLinuxInstall(
      requireFixture(interrupted, "linux-store.test.ts:252: expected interrupted"),
      v,
      "nommu",
    );

    expect(recovered).toEqual({
      installed: false,
      diskBytes: DEFAULT_STATE_DISK_BYTES,
    });
    expect(await loadLinuxState(v, "nommu")).toMatchObject({
      installed: false,
      diskBytes: DEFAULT_STATE_DISK_BYTES,
    });
    expect(await loadBootMirror(v, "nommu")).toBeNull();
  });

  it("keeps installed metadata when a durable disk frame exists", async () => {
    const v = memVfs();
    const state = {
      installed: true,
      bootMode: "nommu" as const,
      diskBytes: DEFAULT_STATE_DISK_BYTES,
      generation: 1,
    };
    await saveLinuxState(state, v, "nommu");
    const sector = new Uint8Array(STATE_SECTOR);
    sector[0] = 0x4e;
    await appendStateDiskOverlay(
      new Blob([packDiskOverlay([{ index: 1, data: sector }], STATE_SECTOR)]),
      v,
      "nommu",
    );

    expect(await recoverInterruptedLinuxInstall(state, v, "nommu")).toBe(state);
    expect((await loadLinuxState(v, "nommu"))?.installed).toBe(true);
  });

  it("materializes a zero image and applies saved CBHD dirties", async () => {
    const v = memVfs();
    const sector = new Uint8Array(STATE_SECTOR);
    sector[0] = 0xab;
    const overlay = packDiskOverlay([{ index: 2, data: sector }], STATE_SECTOR);
    await saveStateDiskOverlay(new Blob([overlay]), v);
    const loaded = await loadStateDiskOverlay(v);
    expect(loaded?.size).toBe(overlay.byteLength);

    const image = await materializeStateDiskImage(STATE_SECTOR * 4, v);
    expect(image.byteLength).toBe(STATE_SECTOR * 4);
    expect(image.buffer).toBeInstanceOf(SharedArrayBuffer);
    expect(image[STATE_SECTOR * 2]).toBe(0xab);
  });

  it("journals incremental saves without forgetting earlier dirty sectors", async () => {
    const v = memVfs();
    v.openWrite = () => {
      return fixturePromise(() => {
        throw new Error("large Linux journals must not rewrite one growing VFS record");
      });
    };
    const first = new Uint8Array(STATE_SECTOR);
    first[0] = 0x11;
    const second = new Uint8Array(STATE_SECTOR);
    second[0] = 0x22;
    const replacement = new Uint8Array(STATE_SECTOR);
    replacement[0] = 0x33;

    await appendStateDiskOverlay(
      new Blob([packDiskOverlay([{ index: 1, data: first }], STATE_SECTOR)]),
      v,
    );
    await appendStateDiskOverlay(
      new Blob([
        packDiskOverlay(
          [
            { index: 2, data: second },
            { index: 1, data: replacement },
          ],
          STATE_SECTOR,
        ),
      ]),
      v,
    );
    expect(await v.stat(linuxDiskPath())).toBeNull();
    expect((await v.list(linuxDiskJournalDir())).map((entry) => entry.name)).toEqual([
      "frame-00000001",
      "frame-00000002",
    ]);
    expect(
      (await v.list(`${linuxDiskJournalDir()}/frame-00000001`)).map((entry) => entry.name),
    ).toEqual(["chunk-00000000", "manifest.json"]);
    const beforeEmpty = (await loadStateDiskOverlay(v))?.size;
    expect(await appendStateDiskOverlay(new Blob([packDiskOverlay([], STATE_SECTOR)]), v)).toBe(
      false,
    );
    expect((await loadStateDiskOverlay(v))?.size).toBe(beforeEmpty);

    const image = await materializeStateDiskImage(STATE_SECTOR * 4, v);
    expect(image[STATE_SECTOR]).toBe(0x33);
    expect(image[STATE_SECTOR * 2]).toBe(0x22);
  });

  it("persists large journal frames as bounded committed chunks", async () => {
    const v = memVfs();
    const sector = new Uint8Array(STATE_SECTOR);
    sector[0] = 0x44;
    const overlay = packDiskOverlay(
      Array.from({ length: 8193 }, (_, index) => ({ index, data: sector })),
      STATE_SECTOR,
    );
    expect(overlay.byteLength).toBeGreaterThan(4 * 1024 * 1024);

    await appendStateDiskOverlay(overlay, v);
    const frameDir = `${linuxDiskJournalDir()}/frame-00000001`;
    expect((await v.list(frameDir)).map((entry) => entry.name)).toEqual([
      "chunk-00000000",
      "chunk-00000001",
      "manifest.json",
    ]);
    const storedSize =
      ((await v.stat(`${frameDir}/chunk-00000000`))?.size ?? 0) +
      ((await v.stat(`${frameDir}/chunk-00000001`))?.size ?? 0);
    expect(storedSize).toBeLessThan(overlay.byteLength / 10);
    const journalBytes = await stateDiskOverlayByteLength(v);
    expect(journalBytes).toBeGreaterThanOrEqual(overlay.byteLength);
    expect((await loadStateDiskOverlay(v))?.size).toBe(journalBytes);
    const image = await materializeStateDiskImage(STATE_SECTOR * 8193, v);
    expect(image[0]).toBe(0x44);
    expect(image[STATE_SECTOR * 8192]).toBe(0x44);
  });

  it("batches external chunks and reports durable byte progress", async () => {
    const chunks = new Map<string, Blob>();
    const batches: number[] = [];
    const progress: Array<[number, number]> = [];
    const v: LinuxStoreVfs = {
      ...memVfs(),
      writeLinuxDiskChunks(mode, records) {
        return fixturePromise(() => {
          expect(mode).toBe("nommu");
          batches.push(records.length);
          for (const { path, blob } of records) chunks.set(`${mode}:${path}`, blob);
        });
      },
      readLinuxDiskChunk(mode, path) {
        return fixturePromise(() => {
          return chunks.get(`${mode}:${path}`);
        });
      },
    };
    const sector = new Uint8Array(STATE_SECTOR);
    sector[0] = 0x45;
    const overlay = packDiskOverlay(
      Array.from({ length: 8193 }, (_, index) => ({ index, data: sector })),
      STATE_SECTOR,
    );

    await appendStateDiskOverlay(overlay, v, "nommu", (written, total) => {
      progress.push([written, total]);
    });

    expect(batches).toEqual([2]);
    expect(progress).toEqual([
      [0, overlay.byteLength],
      [overlay.byteLength, overlay.byteLength],
    ]);
    expect((await materializeStateDiskImage(STATE_SECTOR * 8193, v, "nommu"))[0]).toBe(0x45);
  });

  it("reset clears disk overlay and state", async () => {
    const v = memVfs();
    await saveLinuxState({ installed: true, diskBytes: 4096 }, v);
    const sector = new Uint8Array(STATE_SECTOR);
    sector[0] = 1;
    await saveStateDiskOverlay(
      new Blob([packDiskOverlay([{ index: 0, data: sector }], STATE_SECTOR)]),
      v,
    );
    await saveLinuxState({ installed: true, diskBytes: 4096 }, v, "nommu");
    await saveStateDiskOverlay(
      new Blob([packDiskOverlay([{ index: 1, data: sector }], STATE_SECTOR)]),
      v,
      "nommu",
    );
    await writeBootMirror(
      {
        generation: 1,
        vmlinux: new Uint8Array([1]),
        initramfs: new Uint8Array([2]),
        manifest: { generation: 1, kernelAbi: 12 },
      },
      v,
    );
    await resetLinuxState({}, v);
    expect(await loadLinuxState(v)).toBeNull();
    expect(await loadStateDiskOverlay(v)).toBeUndefined();
    expect(await loadLinuxState(v, "nommu")).toBeNull();
    expect(await loadStateDiskOverlay(v, "nommu")).toBeUndefined();
    expect(await v.stat(linuxDiskJournalDir())).toBeNull();
    expect(await v.stat(linuxDiskJournalDir("nommu"))).toBeNull();
    expect(await loadBootMirror(v)).toBeNull();
  });

  it("materializes a gzip CBHD baseline before replaying writable journal frames", async () => {
    const v = memVfs();
    const baselineSector = new Uint8Array(STATE_SECTOR);
    baselineSector[0] = 0x41;
    const baselineBytes = packDiskOverlay([{ index: 1, data: baselineSector }], STATE_SECTOR);
    const compressed = await new Response(
      new Blob([baselineBytes]).stream().pipeThrough(new CompressionStream("gzip")),
    ).blob();

    const journalSector = new Uint8Array(STATE_SECTOR);
    journalSector[0] = 0x72;
    await appendStateDiskOverlay(
      packDiskOverlay([{ index: 2, data: journalSector }], STATE_SECTOR),
      v,
      "nommu",
    );
    const source = {
      id: "base-1",
      pkgId: "linux-installed-nommu",
      isoName: "linux-installed-nommu.iso",
      version: "base-1",
      url: "https://example/base.iso",
      bytes: 123,
      sha256: "abc",
      minEngine: 14,
      nixCacheBaseUrl: "https://example/cache",
    };
    const release = bindWorkerHost(nativeWorkerHost);
    try {
      const image = await materializeStateDiskImage(STATE_SECTOR * 4, v, "nommu", {
        source,
        overlay: compressed,
        diskBytes: STATE_SECTOR * 4,
        systemPath: "/nix/store/system",
        generation: 1,
        mode: "nommu",
      });
      expect(image[STATE_SECTOR]).toBe(0x41);
      expect(image[STATE_SECTOR * 2]).toBe(0x72);
    } finally {
      await release();
    }
  });

  it("keeps production disk chunks out of the shared VFS and drops them on reset", async () => {
    const chunks = new Map<string, Blob>();
    const deletedModes: Array<"mmu" | "nommu"> = [];
    const v: LinuxStoreVfs = {
      ...memVfs(),
      writeLinuxDiskChunk(mode, path, blob) {
        return fixturePromise(() => {
          chunks.set(`${mode}:${path}`, blob);
        });
      },
      readLinuxDiskChunk(mode, path) {
        return fixturePromise(() => {
          return chunks.get(`${mode}:${path}`);
        });
      },
      deleteLinuxDiskChunks(mode) {
        return fixturePromise(() => {
          deletedModes.push(mode);
          for (const key of chunks.keys()) {
            if (key.startsWith(`${mode}:`)) chunks.delete(key);
          }
        });
      },
    };
    const sector = new Uint8Array(STATE_SECTOR);
    sector[0] = 0x5a;
    await appendStateDiskOverlay(
      new Blob([packDiskOverlay([{ index: 2, data: sector }], STATE_SECTOR)]),
      v,
      "nommu",
    );
    const frameDir = `${linuxDiskJournalDir("nommu")}/frame-00000001`;
    expect((await v.list(frameDir)).map((entry) => entry.name)).toEqual(["manifest.json"]);
    expect(chunks.size).toBe(1);
    expect((await materializeStateDiskImage(STATE_SECTOR * 4, v, "nommu"))[STATE_SECTOR * 2]).toBe(
      0x5a,
    );

    await resetLinuxState({}, v);
    expect(chunks.size).toBe(0);
    expect(deletedModes).toEqual(["mmu", "nommu"]);
  });

  it("records a NOMMU boot mirror in NOMMU state metadata", async () => {
    const v = memVfs();
    await writeBootMirror(
      {
        generation: 1,
        vmlinux: new Uint8Array([1]),
        initramfs: new Uint8Array([2]),
        manifest: {
          generation: 1,
          kernelAbi: 14,
          mode: "nommu",
          system: "/nix/store/nommu",
        },
      },
      v,
    );
    expect(await loadLinuxState(v)).toBeNull();
    expect((await loadLinuxState(v, "nommu"))?.bootMode).toBe("nommu");
  });

  it("writeBootMirror updates current + state.json", async () => {
    const v = memVfs();
    const kern = new Uint8Array([1, 2, 3]);
    const initrd = new Uint8Array([4, 5]);
    await writeBootMirror(
      {
        generation: 2,
        vmlinux: kern,
        initramfs: initrd,
        manifest: {
          kernelAbi: 12,
          system: "/nix/var/nix/profiles/system-2-link",
          generation: 2,
          mode: "mmu",
        },
      },
      v,
    );
    const mirror = await loadBootMirror(v);
    expect(mirror).not.toBeNull();
    expect(
      new Uint8Array(requireFixture(mirror, "linux-store.test.ts:566: expected mirror").vmlinux),
    ).toEqual(kern);
    expect(
      new Uint8Array(requireFixture(mirror, "linux-store.test.ts:567: expected mirror").initramfs),
    ).toEqual(initrd);
    expect(
      requireFixture(mirror, "linux-store.test.ts:568: expected mirror").manifest?.kernelAbi,
    ).toBe(12);
    expect(await v.stat(`${linuxBootCurrentDir()}/vmlinux.wasm`)).toBeNull();
    expect(await v.stat(`${linuxBootCurrentDir()}/initramfs.cpio.gz`)).toBeNull();
    const state = await loadLinuxState(v);
    expect(state?.installed).toBe(true);
    expect(state?.generation).toBe(2);
    expect(state?.kernelAbi).toBe(12);
    expect(state?.bootMode).toBe("mmu");
  });

  it("reports growing boot-export bytes without reading the payloads", async () => {
    const v = memVfs();
    const current = `${linuxBootDir()}/current`;
    const retained = `${linuxBootDir()}/generation-1`;
    await v.mkdir(linuxBootDir());
    await v.mkdir(current);
    await v.mkdir(retained);
    expect(await guestBootExportProgress(undefined, v)).toEqual({ written: 0, files: [] });
    await v.write(`${retained}/vmlinux.wasm`, {
      blob: new Blob([new Uint8Array(4 * 1048576)]),
    });
    expect(await guestBootExportProgress({ kernelBytes: 8 * 1048576 }, v)).toEqual({
      written: 4 * 1048576,
      expected: 8 * 1048576,
      files: [{ path: `${retained}/vmlinux.wasm`, size: 4 * 1048576 }],
    });
    await v.write(`${current}/vmlinux.wasm`, {
      blob: new Blob([new Uint8Array(8 * 1048576)]),
    });
    await v.write(`${current}/initramfs.cpio.gz`, {
      blob: new Blob([new Uint8Array(2 * 1048576)]),
    });
    expect(
      await guestBootExportProgress({ kernelBytes: 8 * 1048576, initramfsBytes: 2 * 1048576 }, v),
    ).toEqual({
      written: 10 * 1048576,
      expected: 10 * 1048576,
      files: [
        { path: `${current}/initramfs.cpio.gz`, size: 2 * 1048576 },
        { path: `${current}/vmlinux.wasm`, size: 8 * 1048576 },
        { path: `${retained}/vmlinux.wasm`, size: 4 * 1048576 },
      ],
    });
  });

  it("excludes a retained boot export from the other memory mode", async () => {
    const v = memVfs();
    const nommu = `${linuxBootDir()}/nommu/generation-1`;
    const mmu = `${linuxBootDir()}/mmu/generation-1`;
    await v.mkdir(nommu);
    await v.mkdir(mmu);
    await v.write(`${nommu}/vmlinux.wasm`, { blob: new Blob([new Uint8Array(8)]) });
    await v.write(`${mmu}/vmlinux.wasm`, { blob: new Blob([new Uint8Array(3)]) });
    expect(await guestBootExportProgress(undefined, v, "mmu")).toEqual({
      written: 3,
      expected: undefined,
      files: [{ path: `${mmu}/vmlinux.wasm`, size: 3 }],
    });
  });

  it("counts nested boot-export payloads", async () => {
    const v = memVfs();
    const current = `${linuxBootDir()}/current`;
    const nested = `${linuxBootDir()}/generation-1/payload`;
    await v.mkdir(linuxBootDir());
    await v.mkdir(`${linuxBootDir()}/generation-1`);
    await v.mkdir(current);
    await v.mkdir(nested);
    await v.write(`${nested}/initramfs.part`, {
      blob: new Blob([new Uint8Array(3 * 1048576)]),
    });
    expect(await guestBootExportProgress({ kernelBytes: 8 * 1048576 }, v)).toEqual({
      written: 3 * 1048576,
      expected: 8 * 1048576,
      files: [{ path: `${nested}/initramfs.part`, size: 3 * 1048576 }],
    });
  });

  it("does not treat a guest boot export as ready until its final manifest exists", async () => {
    const v = memVfs();
    const dir = `${linuxBootDir()}/current`;
    const retained = `${linuxBootDir()}/generation-1`;
    await v.mkdir(dir);
    await v.mkdir(retained);
    await v.write(`${retained}/vmlinux.wasm`, {
      blob: new Blob([new Uint8Array([1])]),
    });
    await v.write(`${retained}/initramfs.cpio.gz`, {
      blob: new Blob([new Uint8Array([2])]),
    });
    expect(await guestBootExportManifest("nommu", v)).toBeNull();
    await v.write(`${dir}/manifest.json`, {
      body: JSON.stringify({ generation: 1, kernelAbi: 14, mode: "nommu" }),
    });
    expect(await guestBootExportManifest("nommu", v)).toMatchObject({
      generation: 1,
      mode: "nommu",
    });
    expect(await guestBootExportManifest("mmu", v)).toBeNull();
  });

  it("advertises and acknowledges the durable guest boot handshake", async () => {
    const v = memVfs();
    await advertiseGuestBootDurability(v);
    expect(
      JSON.parse(await (await v.readBlob(`${linuxBootDir()}/host-capabilities.json`)).text()),
    ).toEqual({ durableBootCommit: 1 });

    const manifest = { generation: 2, kernelAbi: 14, mode: "nommu" as const };
    expect(await guestBootCommitMatches(manifest, v)).toBe(false);
    await acknowledgeGuestBootExport(manifest, v);
    expect(
      JSON.parse(await (await v.readBlob(`${linuxBootDir()}/current/committed.json`)).text()),
    ).toEqual(manifest);
    expect(await guestBootCommitMatches(manifest, v)).toBe(true);
    expect(await guestBootCommitMatches({ ...manifest, generation: 3 }, v)).toBe(false);
  });

  it("rejects a current pointer whose retained generation metadata does not match", async () => {
    const v = memVfs();
    await writeBootMirror(
      {
        generation: 2,
        vmlinux: new Uint8Array([1]),
        initramfs: new Uint8Array([2]),
        manifest: {
          generation: 2,
          kernelAbi: 14,
          mode: "mmu",
          system: "/nix/store/mmu",
        },
      },
      v,
    );
    const body = JSON.stringify({
      generation: 2,
      kernelAbi: 14,
      mode: "nommu",
      system: "/nix/store/nommu",
    });
    await v.write(`${linuxBootCurrentDir()}/manifest.json`, {
      type: "file",
      body,
      mime: "application/json",
      size: body.length,
      origName: "manifest.json",
      versioning: false,
    });
    expect(await loadBootMirror(v)).toBeNull();
  });

  it("retains generations and rolls current back to the newest compatible predecessor", async () => {
    const v = memVfs();
    const writeGeneration = (generation: number, mode: "mmu" | "nommu" = "mmu") =>
      writeBootMirror(
        {
          generation,
          vmlinux: new Uint8Array([generation]),
          initramfs: new Uint8Array([generation + 10]),
          manifest: {
            kernelAbi: 14,
            system: `/nix/store/system-${String(generation)}`,
            generation,
            mode,
          },
        },
        v,
      );

    await writeGeneration(1);
    await writeGeneration(2, "nommu");
    await writeGeneration(3);
    expect(await listBootGenerations(v)).toEqual([1, 3]);
    expect(await listBootGenerations(v, "nommu")).toEqual([2]);
    expect(
      new Uint8Array(
        requireFixture(
          await loadBootGeneration(1, v),
          "linux-store.test.ts:742: expected (await loadBootGeneration(1, v))",
        ).vmlinux,
      ),
    ).toEqual(new Uint8Array([1]));

    const selected = await rollbackBootGeneration({ mode: "mmu", kernelAbi: 14 }, v);
    expect(selected.generation).toBe(1);
    expect(
      new Uint8Array(
        requireFixture(
          await loadBootMirror(v),
          "linux-store.test.ts:746: expected (await loadBootMirror(v))",
        ).vmlinux,
      ),
    ).toEqual(new Uint8Array([1]));
    expect((await loadLinuxState(v))?.generation).toBe(1);
    expect((await loadLinuxState(v))?.pendingProfileSwitch).toBe(true);
    expect(JSON.parse(await (await v.readBlob(linuxBootSelectedPath())).text())).toMatchObject({
      generation: 1,
    });
    // Selecting current never deletes newer recovery artifacts.
    expect((await loadBootGeneration(3, v))?.manifest?.generation).toBe(3);
  });

  it("keeps equal MMU and NOMMU boot generation numbers isolated", async () => {
    const v = memVfs();
    await writeBootMirror(
      {
        generation: 1,
        vmlinux: new Uint8Array([0xaa]),
        initramfs: new Uint8Array([0xab]),
        manifest: {
          generation: 1,
          kernelAbi: 14,
          mode: "mmu",
          system: "/nix/store/mmu-system",
        },
      },
      v,
    );
    await writeBootMirror(
      {
        generation: 1,
        vmlinux: new Uint8Array([0xba]),
        initramfs: new Uint8Array([0xbb]),
        manifest: {
          generation: 1,
          kernelAbi: 14,
          mode: "nommu",
          system: "/nix/store/nommu-system",
        },
      },
      v,
    );

    expect(
      new Uint8Array(
        requireFixture(
          await loadBootMirror(v, "mmu"),
          'linux-store.test.ts:785: expected (await loadBootMirror(v, "mmu"))',
        ).vmlinux,
      ),
    ).toEqual(new Uint8Array([0xaa]));
    expect(
      new Uint8Array(
        requireFixture(
          await loadBootMirror(v, "nommu"),
          'linux-store.test.ts:788: expected (await loadBootMirror(v, "nommu"))',
        ).vmlinux,
      ),
    ).toEqual(new Uint8Array([0xba]));
    expect(await listBootGenerations(v, "mmu")).toEqual([1]);
    expect(await listBootGenerations(v, "nommu")).toEqual([1]);
  });

  it("keeps a newer shared export while an older archive finishes", async () => {
    const v = memVfs();
    const guestCurrent = `${linuxBootDir()}/current`;
    const writeGuestExport = async (generation: number) => {
      const manifest = {
        generation,
        kernelAbi: 14,
        mode: "nommu" as const,
        system: `/nix/store/nommu-system-${String(generation)}`,
      };
      const generationDir = `${linuxBootDir()}/generation-${String(generation)}`;
      for (const dir of [linuxBootDir(), generationDir, guestCurrent]) await v.mkdir(dir);
      for (const [name, byte] of [
        ["vmlinux.wasm", 0xca],
        ["initramfs.cpio.gz", 0xcb],
      ] as const) {
        const blob = new Blob([new Uint8Array([byte])]);
        await v.write(`${generationDir}/${name}`, { type: "file", blob, size: blob.size });
      }
      const body = JSON.stringify(manifest);
      for (const dir of [generationDir, guestCurrent]) {
        await v.write(`${dir}/manifest.json`, { type: "file", body, size: body.length });
      }
      return manifest;
    };

    await writeGuestExport(1);
    const originalWrite = v.write.bind(v);
    let switched = false;
    v.write = async (path, record) => {
      const result = await originalWrite(path, record);
      if (!switched && path.endsWith("/nommu/current/manifest.json")) {
        switched = true;
        await writeGuestExport(2);
      }
      return result;
    };

    expect(await archiveGuestBootMirror("nommu", v)).toBe(true);
    expect(await v.stat(`${linuxBootDir()}/generation-2/vmlinux.wasm`)).not.toBeNull();
    expect(
      JSON.parse(await (await v.readBlob(`${guestCurrent}/manifest.json`)).text()),
    ).toMatchObject({ generation: 2 });
  });

  it("keeps rollback selections per mode and uses shared selected.json only as a handoff", async () => {
    const v = memVfs();
    const mmu = { generation: 2, kernelAbi: 14, mode: "mmu" as const };
    const nommu = { generation: 3, kernelAbi: 14, mode: "nommu" as const };
    await writeBootSelection(mmu, v, "mmu");
    await writeBootSelection(nommu, v, "nommu");

    expect(JSON.parse(await (await v.readBlob(linuxBootSelectedPath("mmu"))).text())).toEqual(mmu);
    expect(JSON.parse(await (await v.readBlob(linuxBootSelectedPath("nommu"))).text())).toEqual(
      nommu,
    );
    expect(JSON.parse(await (await v.readBlob(`${linuxBootDir()}/selected.json`)).text())).toEqual(
      nommu,
    );

    await writeBootSelection(null, v, "nommu");
    expect(await v.stat(linuxBootSelectedPath("mmu"))).not.toBeNull();
    expect(await v.stat(linuxBootSelectedPath("nommu"))).toBeNull();
    expect(await v.stat(`${linuxBootDir()}/selected.json`)).toBeNull();
  });

  it("archives a legacy guest export before another mode reuses its generation", async () => {
    const v = memVfs();
    const manifest = {
      generation: 1,
      kernelAbi: 14,
      mode: "nommu" as const,
      system: "/nix/store/nommu-system",
    };
    const guestGeneration = `${linuxBootDir()}/generation-1`;
    const guestCurrent = `${linuxBootDir()}/current`;
    for (const dir of [linuxBootDir(), guestGeneration, guestCurrent]) await v.mkdir(dir);
    for (const [path, blob] of [
      [`${guestGeneration}/vmlinux.wasm`, new Blob([new Uint8Array([0xca])])],
      [`${guestGeneration}/initramfs.cpio.gz`, new Blob([new Uint8Array([0xcb])])],
    ] as const) {
      await v.write(path, {
        type: "file",
        blob,
        size: blob.size,
        versioning: false,
      });
    }
    const body = JSON.stringify(manifest);
    for (const dir of [guestGeneration, guestCurrent]) {
      await v.write(`${dir}/manifest.json`, {
        type: "file",
        body,
        size: body.length,
      });
    }

    expect(await archiveGuestBootMirror("nommu", v)).toBe(true);
    expect(
      new Uint8Array(
        requireFixture(
          await loadBootMirror(v, "nommu"),
          'linux-store.test.ts:893: expected (await loadBootMirror(v, "nommu"))',
        ).vmlinux,
      ),
    ).toEqual(new Uint8Array([0xca]));
    expect(await listBootGenerations(v, "nommu")).toEqual([1]);
    expect(await v.stat(`${guestGeneration}/vmlinux.wasm`)).toBeNull();
    expect(await v.stat(`${guestGeneration}/initramfs.cpio.gz`)).toBeNull();
    expect(await v.stat(`${guestGeneration}/manifest.json`)).toBeNull();
    expect(await v.stat(`${guestCurrent}/manifest.json`)).toBeNull();
  });

  it("refuses rollback when no earlier compatible generation exists", async () => {
    const v = memVfs();
    await writeBootMirror(
      {
        generation: 1,
        vmlinux: new Uint8Array([1]),
        initramfs: new Uint8Array([2]),
        manifest: { generation: 1, kernelAbi: 14, mode: "mmu" },
      },
      v,
    );
    expect(rollbackBootGeneration({ mode: "mmu", kernelAbi: 14 }, v)).rejects.toThrow(
      "No earlier compatible Linux generation",
    );
  });

  it("propagates persistence failures instead of trying an older generation", async () => {
    const v = memVfs();
    const writeGeneration = (generation: number) =>
      writeBootMirror(
        {
          generation,
          vmlinux: new Uint8Array([generation]),
          initramfs: new Uint8Array([generation + 10]),
          manifest: {
            kernelAbi: 14,
            system: `/nix/store/system-${String(generation)}`,
            generation,
            mode: "mmu",
          },
        },
        v,
      );

    await writeGeneration(1);
    await writeGeneration(2);
    await writeGeneration(3);

    const write = v.write.bind(v);
    v.write = async (path, record) => {
      if (path === `${linuxBootCurrentDir()}/manifest.json`) throw new Error("quota exhausted");
      return write(path, record);
    };

    expect(rollbackBootGeneration({ mode: "mmu", kernelAbi: 14 }, v)).rejects.toThrow(
      "quota exhausted",
    );
  });

  it("allows rollback across backward-compatible ABI range [minKernelAbi, kernelAbi] while skipping older ABIs", async () => {
    const v = memVfs();
    await writeBootMirror(
      {
        generation: 1,
        vmlinux: new Uint8Array([1]),
        initramfs: new Uint8Array([11]),
        manifest: { generation: 1, kernelAbi: 14, mode: "mmu", system: "/nix/store/sys-1" },
      },
      v,
    );
    await writeBootMirror(
      {
        generation: 2,
        vmlinux: new Uint8Array([2]),
        initramfs: new Uint8Array([12]),
        manifest: { generation: 2, kernelAbi: 13, mode: "mmu", system: "/nix/store/sys-2" },
      },
      v,
    );
    await writeBootMirror(
      {
        generation: 3,
        vmlinux: new Uint8Array([3]),
        initramfs: new Uint8Array([13]),
        manifest: { generation: 3, kernelAbi: 14, mode: "mmu", system: "/nix/store/sys-3" },
      },
      v,
    );

    const selected = await rollbackBootGeneration(
      { mode: "mmu", kernelAbi: 15, minKernelAbi: 14 },
      v,
    );
    expect(selected.generation).toBe(1);
    expect(selected.kernelAbi).toBe(14);
  });
});

it.each([
  { raw: null, expected: null },
  { raw: 42, expected: null },
  { raw: { generation: "2" }, expected: null },
  { raw: { mode: "invalid" }, expected: null },
  {
    raw: { generation: 2, mode: "mmu", extra: { retained: true } },
    expected: { generation: 2, mode: "mmu", extra: { retained: true } },
  },
])(
  "legacy boot mirror admits checked manifest fields without stripping metadata %j",
  async ({ raw, expected }) => {
    const v = memVfs();
    const dir = linuxBootCurrentDir();
    await v.write(`${dir}/vmlinux.wasm`, { type: "file", blob: new Blob([new Uint8Array([1])]) });
    await v.write(`${dir}/initramfs.cpio.gz`, {
      type: "file",
      blob: new Blob([new Uint8Array([2])]),
    });
    await v.write(`${dir}/manifest.json`, { type: "file", body: JSON.stringify(raw) });
    const mirror = await loadBootMirror(v);
    expect(mirror).not.toBeNull();
    expect(mirror?.manifest).toEqual(expected);
  },
);
