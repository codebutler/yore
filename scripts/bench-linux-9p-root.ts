#!/usr/bin/env bun
// Repeatable Phase 1 benchmark harness for GitHub issue #2562:
// Compares the new worker-direct 9P2000.L Linux root server (`cache=loose` vs
// `cache=none`) directly over YoreFS's OPFS-shaped ByteTree + MirroredMetaStore
// against the legacy VFS-mediated 9P server (`ninep-vfs.ts` +
// `vendor/linux-wasm/runtime/ninep/server.ts` over `createTreeUserFs` +
// `createVfsInstance`).
//
// Usage:
//   bun scripts/bench-linux-9p-root.ts [--entries 2000] [--writes 500] [--json]

import { cpus, platform, arch, release } from "node:os";
import {
  createMemoryByteTree,
  createMemoryMetaStore,
} from "../sdk/system/files/internal/backends/memory-tree-store.ts";
import { createMirroredMetaStore } from "../sdk/system/files/internal/backends/mirrored-meta-store.ts";
import {
  createTreeUserFs,
  createTreeUserFsStorage,
} from "../sdk/system/files/internal/backends/tree-user-fs.ts";
import { createVfsInstance } from "../sdk/system/files/internal/vfs-instance.ts";
import { ninePVfs } from "../sdk/system/files/internal/ninep-vfs.ts";
import { createNinePServer as createLegacyNinePServer } from "../vendor/linux-wasm/runtime/ninep/server.ts";
import {
  createLinuxRootFs,
  type LinuxRootCacheMode,
} from "../sdk/lib/linux/internal/linux-root-fs.ts";
import { createNinePRootServer } from "../sdk/lib/linux/internal/ninep-root-server.ts";
import {
  P9,
  P9_DOTL_O,
  P9_DOTL_VERSION,
  P9_GETATTR,
  P9_NOFID,
  decodeP9,
  encodeP9,
  unpackP9Dirents,
  type P9Reply,
  type P9Request,
} from "../sdk/lib/linux/internal/ninep-protocol.ts";

interface WorkloadResult {
  readonly totalMs: number;
  readonly ops: number;
  readonly opsPerSec: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly opfsStats?: number;
}

interface BenchmarkRow {
  readonly mode: string;
  readonly lookupGetattr: WorkloadResult;
  readonly treeWalk: WorkloadResult;
  readonly writeRenameStat: WorkloadResult;
}

function parseIntArg(flag: string, fallback: number): number {
  const idx = process.argv.indexOf(flag);
  if (idx < 0) return fallback;
  const raw = Number(process.argv[idx + 1]);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : fallback;
}

function summarize(totalMs: number, latencies: number[], opfsStats?: number): WorkloadResult {
  const sorted = latencies.slice().sort((a, b) => a - b);
  const ops = latencies.length;
  const p50Ms = sorted[Math.floor(sorted.length * 0.5)] ?? 0;
  const p95Ms = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0;
  return {
    totalMs: Number(totalMs.toFixed(2)),
    ops,
    opsPerSec: Math.round(ops / Math.max(totalMs / 1000, 1e-6)),
    p50Ms: Number(p50Ms.toFixed(4)),
    p95Ms: Number(p95Ms.toFixed(4)),
    ...(opfsStats !== undefined ? { opfsStats } : {}),
  };
}

type RpcFn = (req: P9Request) => Promise<P9Reply>;

async function runWorkloads(
  rpc: RpcFn,
  dirCount: number,
  filesPerDir: number,
  writeIters: number,
  getOpfsStats?: () => number,
): Promise<{
  lookupGetattr: WorkloadResult;
  treeWalk: WorkloadResult;
  writeRenameStat: WorkloadResult;
}> {
  // Handshake + attach
  await rpc({ type: P9.Tversion, msize: 512 * 1024, version: P9_DOTL_VERSION });
  await rpc({
    type: P9.Tattach,
    fid: 0,
    afid: P9_NOFID,
    uname: "root",
    aname: "/",
    n_uname: 0,
  });

  // Seed nested tree: /pkg-000 .. /pkg-N with filesPerDir files each
  const seedPayload = new Uint8Array(256);
  seedPayload.fill(0x61);
  for (let d = 0; d < dirCount; d++) {
    const dirName = `pkg-${String(d).padStart(3, "0")}`;
    await rpc({ type: P9.Tmkdir, dfid: 0, name: dirName, mode: 0o755, gid: 0 });
    await rpc({ type: P9.Twalk, fid: 0, newfid: 1, wnames: [dirName] });
    for (let f = 0; f < filesPerDir; f++) {
      await rpc({ type: P9.Twalk, fid: 1, newfid: 2, wnames: [] });
      await rpc({
        type: P9.Tlcreate,
        fid: 2,
        name: `file-${String(f).padStart(3, "0")}.dat`,
        flags: P9_DOTL_O.RDWR | P9_DOTL_O.CREAT,
        mode: 0o644,
        gid: 0,
      });
      await rpc({ type: P9.Twrite, fid: 2, offset: 0, data: seedPayload });
      await rpc({ type: P9.Tclunk, fid: 2 });
    }
    await rpc({ type: P9.Tclunk, fid: 1 });
  }

  // Workload 1: Large-tree Twalk + Tgetattr (boot / Nix store lookup)
  const lookupLatencies: number[] = [];
  const statsBeforeLookup = getOpfsStats?.();
  const t0 = performance.now();
  for (let d = 0; d < dirCount; d++) {
    const dirName = `pkg-${String(d).padStart(3, "0")}`;
    for (let f = 0; f < filesPerDir; f++) {
      const fileName = `file-${String(f).padStart(3, "0")}.dat`;
      const s = performance.now();
      await rpc({ type: P9.Twalk, fid: 0, newfid: 10, wnames: [dirName, fileName] });
      await rpc({ type: P9.Tgetattr, fid: 10, request_mask: P9_GETATTR.BASIC });
      await rpc({ type: P9.Tclunk, fid: 10 });
      lookupLatencies.push(performance.now() - s);
    }
  }
  const lookupTotalMs = performance.now() - t0;
  const statsAfterLookup = getOpfsStats?.();
  const lookupGetattr = summarize(
    lookupTotalMs,
    lookupLatencies,
    statsBeforeLookup !== undefined && statsAfterLookup !== undefined
      ? statsAfterLookup - statsBeforeLookup
      : undefined,
  );

  // Workload 2: git-status-like tree walk (Treaddir + getattr per child)
  const walkLatencies: number[] = [];
  const statsBeforeWalk = getOpfsStats?.();
  const t1 = performance.now();
  await rpc({ type: P9.Twalk, fid: 0, newfid: 20, wnames: [] });
  await rpc({ type: P9.Tlopen, fid: 20, flags: P9_DOTL_O.RDONLY | P9_DOTL_O.DIRECTORY });
  const rootRd = await rpc({ type: P9.Treaddir, fid: 20, offset: 0, count: 65536 });
  const rootNames =
    rootRd.type === P9.Rreaddir
      ? unpackP9Dirents(rootRd.data)
          .map((d) => d.name)
          .filter((n) => n !== "." && n !== "..")
      : [];
  await rpc({ type: P9.Tclunk, fid: 20 });

  for (const dirName of rootNames) {
    const s = performance.now();
    await rpc({ type: P9.Twalk, fid: 0, newfid: 21, wnames: [dirName] });
    await rpc({ type: P9.Tlopen, fid: 21, flags: P9_DOTL_O.RDONLY | P9_DOTL_O.DIRECTORY });
    const dirRd = await rpc({ type: P9.Treaddir, fid: 21, offset: 0, count: 65536 });
    const childNames =
      dirRd.type === P9.Rreaddir
        ? unpackP9Dirents(dirRd.data)
            .map((d) => d.name)
            .filter((n) => n !== "." && n !== "..")
        : [];
    for (const child of childNames) {
      await rpc({ type: P9.Twalk, fid: 21, newfid: 22, wnames: [child] });
      await rpc({ type: P9.Tgetattr, fid: 22, request_mask: P9_GETATTR.BASIC });
      await rpc({ type: P9.Tclunk, fid: 22 });
    }
    await rpc({ type: P9.Tclunk, fid: 21 });
    walkLatencies.push(performance.now() - s);
  }
  const walkTotalMs = performance.now() - t1;
  const statsAfterWalk = getOpfsStats?.();
  const treeWalk = summarize(
    walkTotalMs,
    walkLatencies,
    statsBeforeWalk !== undefined && statsAfterWalk !== undefined
      ? statsAfterWalk - statsBeforeWalk
      : undefined,
  );

  // Workload 3: Write + fsync + atomic rename + stat + unlink churn (4 KiB payload)
  const writePayload = new Uint8Array(4096);
  writePayload.fill(0x7a);
  await rpc({ type: P9.Tmkdir, dfid: 0, name: "work", mode: 0o755, gid: 0 });
  await rpc({ type: P9.Twalk, fid: 0, newfid: 30, wnames: ["work"] });
  const writeLatencies: number[] = [];
  const t2 = performance.now();
  for (let i = 0; i < writeIters; i++) {
    const tmpName = `tmp-${String(i)}`;
    const finalName = `cfg-${String(i)}`;
    const s = performance.now();
    await rpc({ type: P9.Twalk, fid: 30, newfid: 31, wnames: [] });
    await rpc({
      type: P9.Tlcreate,
      fid: 31,
      name: tmpName,
      flags: P9_DOTL_O.RDWR | P9_DOTL_O.CREAT,
      mode: 0o644,
      gid: 0,
    });
    await rpc({ type: P9.Twrite, fid: 31, offset: 0, data: writePayload });
    await rpc({ type: P9.Tfsync, fid: 31, datasync: 0 });
    await rpc({ type: P9.Tclunk, fid: 31 });
    await rpc({
      type: P9.Trenameat,
      olddirfid: 30,
      oldname: tmpName,
      newdirfid: 30,
      newname: finalName,
    });
    await rpc({ type: P9.Twalk, fid: 30, newfid: 32, wnames: [finalName] });
    await rpc({ type: P9.Tgetattr, fid: 32, request_mask: P9_GETATTR.BASIC });
    await rpc({ type: P9.Tclunk, fid: 32 });
    await rpc({ type: P9.Tunlinkat, dirfid: 30, name: finalName, flags: 0 });
    writeLatencies.push(performance.now() - s);
  }
  const writeTotalMs = performance.now() - t2;
  await rpc({ type: P9.Tclunk, fid: 30 });
  const writeRenameStat = summarize(writeTotalMs, writeLatencies);

  return { lookupGetattr, treeWalk, writeRenameStat };
}

async function benchWorkerDirect(
  mode: LinuxRootCacheMode,
  dirCount: number,
  filesPerDir: number,
  writeIters: number,
): Promise<BenchmarkRow> {
  const tree = createMemoryByteTree();
  const meta = createMirroredMetaStore(createMemoryMetaStore());
  const fs = createLinuxRootFs({
    tree,
    meta,
    cachePolicy: { defaultMode: mode },
  });
  await fs.init();
  const server = createNinePRootServer({ fs });
  let tag = 1;
  const rpc: RpcFn = async (req) => {
    const out = await server.handle(encodeP9({ ...req, tag: req.tag ?? tag++ }));
    return decodeP9(out) as P9Reply;
  };
  const results = await runWorkloads(
    rpc,
    dirCount,
    filesPerDir,
    writeIters,
    () => fs.metrics().opfsStats,
  );
  await server.dispose();
  await meta.close();
  return { mode: `worker-direct (cache=${mode})`, ...results };
}

async function benchLegacyVfsProxy(
  dirCount: number,
  filesPerDir: number,
  writeIters: number,
): Promise<BenchmarkRow> {
  const tree = createMemoryByteTree();
  const meta = createMirroredMetaStore(createMemoryMetaStore());
  const storage = createTreeUserFsStorage({ tree, meta, name: "tree:bench" });
  const vfs = createVfsInstance({ userFs: createTreeUserFs(storage) });
  await vfs.init();
  const rootPath = vfs.appDataFolder("linux");
  await vfs.mkdir(rootPath);
  const server = createLegacyNinePServer({
    vfs: ninePVfs(vfs),
    root: rootPath,
    msize: 512 * 1024,
  });
  let tag = 1;
  const rpc: RpcFn = async (req) => {
    const out = await server.handle(encodeP9({ ...req, tag: req.tag ?? tag++ }));
    return decodeP9(out) as P9Reply;
  };
  const results = await runWorkloads(rpc, dirCount, filesPerDir, writeIters);
  await vfs.dispose();
  return { mode: "legacy-vfs-proxy (ninep-vfs + vfs)", ...results };
}

async function main() {
  const entries = parseIntArg("--entries", 2000);
  const writeIters = parseIntArg("--writes", 500);
  const jsonMode = process.argv.includes("--json");

  const dirCount = Math.max(1, Math.min(40, Math.floor(Math.sqrt(entries))));
  const filesPerDir = Math.max(1, Math.floor(entries / dirCount));
  const actualEntries = dirCount * filesPerDir;

  const rows: BenchmarkRow[] = [
    await benchWorkerDirect("loose", dirCount, filesPerDir, writeIters),
    await benchWorkerDirect("none", dirCount, filesPerDir, writeIters),
    await benchLegacyVfsProxy(dirCount, filesPerDir, writeIters),
  ];

  const env = {
    runtime: `Bun ${Bun.version}`,
    os: `${platform()} ${release()} (${arch()})`,
    cpu: cpus()[0]?.model ?? "unknown",
    entries: actualEntries,
    dirs: dirCount,
    filesPerDir,
    writeIters,
  };

  if (jsonMode) {
    console.log(JSON.stringify({ env, rows }, null, 2));
    return;
  }

  console.log("## Linux 9P Root Phase 1 Benchmark (#2562)");
  console.log(
    `Environment: ${env.runtime} · ${env.os} · ${env.cpu} · ${String(actualEntries)} files (${String(dirCount)} dirs × ${String(filesPerDir)}) · ${String(writeIters)} write/rename/stat cycles\n`,
  );
  console.log(
    "| Backend | Lookup+Getattr (ms / ops/s / p95 / OPFS stats) | Tree Walk (ms / dir/s / OPFS stats) | Write+Fsync+Rename+Stat (ms / cycles/s / p95) |",
  );
  console.log("|---|---:|---:|---:|");
  for (const r of rows) {
    const l = r.lookupGetattr;
    const w = r.treeWalk;
    const m = r.writeRenameStat;
    const lStats = l.opfsStats !== undefined ? ` / ${String(l.opfsStats)}` : "";
    const wStats = w.opfsStats !== undefined ? ` / ${String(w.opfsStats)}` : "";
    console.log(
      `| ${r.mode} | ${String(l.totalMs)} ms / ${String(l.opsPerSec)}/s / ${String(l.p95Ms)} ms${lStats} | ${String(w.totalMs)} ms / ${String(w.opsPerSec)}/s${wStats} | ${String(m.totalMs)} ms / ${String(m.opsPerSec)}/s / ${String(m.p95Ms)} ms |`,
    );
  }
}

await main();
