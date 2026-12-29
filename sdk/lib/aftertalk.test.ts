import { expect, test } from "bun:test";
import {
  createMemoryByteTree,
  createMemoryMetaStore,
} from "../system/files/internal/backends/memory-tree-store.ts";
import {
  createTreeUserFs,
  createTreeUserFsStorage,
} from "../system/files/internal/backends/tree-user-fs.ts";
import { createVfsInstance } from "../system/files/internal/vfs-instance.ts";
import {
  DEFAULT_AFTERTALK_BASE_URL,
  RESOURCE_FORK_XATTR,
  aftertalkSavePath,
  loadPersistedAfterTalkTree,
  persistAfterTalkFile,
  persistAfterTalkXattrDelete,
  persistAfterTalkXattrSet,
  resolveAfterTalkBaseUrl,
  type AfterTalkPosixMeta,
} from "./aftertalk.ts";
import {
  WASI_WIN_FLAG_FOCUSED,
  WASI_WIN_FLAG_POPUP,
  parseWasiWindowsPacket,
} from "./aftertalk/internal/aftertalk-worker.ts";

test("resolveAfterTalkBaseUrl uses default GitHub Pages URL and honors ?base= override", () => {
  expect(resolveAfterTalkBaseUrl()).toBe(DEFAULT_AFTERTALK_BASE_URL);
  expect(resolveAfterTalkBaseUrl("aftertalk://app")).toBe(DEFAULT_AFTERTALK_BASE_URL);
  expect(resolveAfterTalkBaseUrl("aftertalk://app?base=http://127.0.0.1:9000/demo")).toBe(
    "http://127.0.0.1:9000/demo/",
  );
  expect(resolveAfterTalkBaseUrl("aftertalk://app?base=javascript:alert(1)")).toBe(
    DEFAULT_AFTERTALK_BASE_URL,
  );
});

test("aftertalkSavePath rejects traversal and normalizes relative paths", () => {
  expect(aftertalkSavePath("")).toBeNull();
  expect(aftertalkSavePath("../escape")).toBeNull();
  expect(aftertalkSavePath("foo/../bar")).toBeNull();
  expect(aftertalkSavePath(".config/aftertalk/prefs.plist", "/Library/aftertalk")).toBe(
    "/Library/aftertalk/.config/aftertalk/prefs.plist",
  );
});

test("native YoreFS forks.rsrc and posix.xattrs round-trip cleanly with zero .xattrs sidecars", async () => {
  const tree = createMemoryByteTree();
  const meta = createMemoryMetaStore();
  const userFs = createTreeUserFs(createTreeUserFsStorage({ tree, meta, name: "tree:aftertalk" }));
  const vfs = createVfsInstance({ userFs });
  await vfs.init();

  const root = "/Home/Library/aftertalk";
  const filePath = `${root}/Shared/ClassicApp`;
  const dataBytes = new Uint8Array([1, 2, 3, 4]);
  const rsrcBytes = new Uint8Array([0x00, 0x00, 0x01, 0x00, 0xca, 0xfe, 0xba, 0xbe]);
  const finderInfo = new Uint8Array(32);
  finderInfo.set(new TextEncoder().encode("APPLMACS"), 0);
  const prodosInfo = new Uint8Array([0xb3, 0x00, 0x01, 0x02]);

  await persistAfterTalkFile(vfs, filePath, dataBytes);
  await persistAfterTalkXattrSet(vfs, filePath, RESOURCE_FORK_XATTR, rsrcBytes);
  await persistAfterTalkXattrSet(vfs, filePath, "com.apple.FinderInfo", finderInfo);
  await persistAfterTalkXattrSet(vfs, filePath, "org.aftertalk.ProDOSInfo", prodosInfo);

  // Overwriting data fork must preserve native forks.rsrc and posix.xattrs!
  const updatedData = new Uint8Array([9, 8, 7, 6, 5]);
  await persistAfterTalkFile(vfs, filePath, updatedData);

  // Verify ZERO `.xattrs` directory exists in YoreFS!
  const rootEntries = await vfs.list(root);
  expect(rootEntries.map((e) => e.name)).not.toContain(".xattrs");

  // Verify native YoreFS `readFork` and `posix.xattrs` directly on the file record!
  const directFork = await vfs.readFork(filePath, "rsrc");
  expect(directFork).not.toBeNull();
  expect(new Uint8Array(await (directFork as Blob).arrayBuffer())).toEqual(rsrcBytes);
  const directStat = (await vfs.stat(filePath)) as { posix?: AfterTalkPosixMeta } | null;
  expect(directStat?.posix?.xattrs?.["com.apple.FinderInfo"]).toEqual(finderInfo);
  expect(directStat?.posix?.xattrs?.["org.aftertalk.ProDOSInfo"]).toEqual(prodosInfo);

  // Verify hydration loader returns data, forks.rsrc, and posix.xattrs cleanly!
  const loaded = await loadPersistedAfterTalkTree(vfs, root);
  const fileNode = loaded.nodes.find((n) => n.relPath === "Shared/ClassicApp");
  expect(fileNode).toBeDefined();
  expect(fileNode?.isDir).toBe(false);
  expect(new Uint8Array(fileNode?.bytes ?? new ArrayBuffer(0))).toEqual(updatedData);
  const xMap = new Map(fileNode?.xattrs.map((x) => [x.name, new Uint8Array(x.bytes)]));
  expect(xMap.get(RESOURCE_FORK_XATTR)).toEqual(rsrcBytes);
  expect(xMap.get("com.apple.FinderInfo")).toEqual(finderInfo);
  expect(xMap.get("org.aftertalk.ProDOSInfo")).toEqual(prodosInfo);

  // Verify deleting both resource fork and posix xattr clears them cleanly
  await persistAfterTalkXattrDelete(vfs, filePath, RESOURCE_FORK_XATTR);
  await persistAfterTalkXattrDelete(vfs, filePath, "com.apple.FinderInfo");
  expect(await vfs.readFork(filePath, "rsrc")).toBeNull();
  const afterDel = (await vfs.stat(filePath)) as { posix?: AfterTalkPosixMeta } | null;
  expect(afterDel?.posix?.xattrs?.["com.apple.FinderInfo"]).toBeUndefined();
  expect(afterDel?.posix?.xattrs?.["org.aftertalk.ProDOSInfo"]).toEqual(prodosInfo);
});

test("parseWasiWindowsPacket decodes 16-byte header and 48-byte CImGui_WasiWindowDesc entries", () => {
  const buf = new ArrayBuffer(512);
  const dv = new DataView(buf);
  const u8 = new Uint8Array(buf);

  const title1 = new TextEncoder().encode("AfterTalk");
  const title2 = new TextEncoder().encode("MountsPopup");
  u8.set(title1, 300);
  u8.set(title2, 320);

  // List indices at offset 256: [0, 2, 1]
  dv.setUint32(256, 0, true);
  dv.setUint32(260, 2, true);
  dv.setUint32(264, 1, true);

  // Header at offset 16 (non-null WASM ptr): 2 windows at offset 64, 3 list indices at offset 256
  dv.setUint32(16 + 0, 2, true);
  dv.setUint32(16 + 4, 64, true);
  dv.setUint32(16 + 8, 3, true);
  dv.setUint32(16 + 12, 256, true);

  // Window 0 at offset 64
  dv.setUint32(64 + 0, 0x11223344, true);
  dv.setFloat32(64 + 4, 24, true);
  dv.setFloat32(64 + 8, 32, true);
  dv.setFloat32(64 + 12, 640, true);
  dv.setFloat32(64 + 16, 480, true);
  dv.setUint32(64 + 20, WASI_WIN_FLAG_FOCUSED, true);
  dv.setUint32(64 + 24, 300, true);
  dv.setUint32(64 + 28, title1.length, true);
  dv.setUint32(64 + 32, 0, true);
  dv.setUint32(64 + 36, 2, true);
  dv.setUint32(64 + 40, 1, true);

  // Window 1 at offset 112 (popup)
  dv.setUint32(112 + 0, 0x55667788, true);
  dv.setFloat32(112 + 4, 40, true);
  dv.setFloat32(112 + 8, 70, true);
  dv.setFloat32(112 + 12, 180, true);
  dv.setFloat32(112 + 16, 90, true);
  dv.setUint32(112 + 20, WASI_WIN_FLAG_POPUP, true);
  dv.setUint32(112 + 24, 320, true);
  dv.setUint32(112 + 28, title2.length, true);
  dv.setUint32(112 + 32, 2, true);
  dv.setUint32(112 + 36, 1, true);
  dv.setUint32(112 + 40, 5, true);

  const parsed = parseWasiWindowsPacket(buf, 16);
  expect(parsed).toHaveLength(2);
  expect(parsed[0]).toEqual({
    id: 0x11223344,
    x: 24,
    y: 32,
    w: 640,
    h: 480,
    flags: WASI_WIN_FLAG_FOCUSED,
    title: "AfterTalk",
    listIndices: [0, 2],
    zOrder: 1,
  });
  expect(parsed[1]).toEqual({
    id: 0x55667788,
    x: 40,
    y: 70,
    w: 180,
    h: 90,
    flags: WASI_WIN_FLAG_POPUP,
    title: "MountsPopup",
    listIndices: [1],
    zOrder: 5,
  });
});
