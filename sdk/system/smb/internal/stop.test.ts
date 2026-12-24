// Real-VFS ordered stop tests (mirroring sdk/system/appletalk/internal/stop.test.ts):
// runs ShareHost + SmbConnectionMux against Yore's real native SQLite VFS
// (`createNativeVfs`) to prove:
//   1. A finished SMB2 guest copy commits cleanly to the real VFS.
//   2. Stopping the server while an SMB2 guest still has an open write handle
//      stores what it had written, and says that the file may be incomplete.
//   3. Stopping the server while a commit is already in flight waits for that
//      commit to finish cleanly without losing or corrupting the file.

import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNativeVfs } from "../../apps/internal/native-app-vfs.ts";
import {
  ACCESS_MASK,
  CREATE_DISP,
  CREATE_OPT,
  ShareHost,
  shareSpecs,
  type ShareVfs,
  type ShareWriteRecord,
} from "./shares.ts";

const enc = new TextEncoder();
const cleanup: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

async function makeRealVfs(commitDelayMs = 0) {
  const rootDirectory = mkdtempSync(join(tmpdir(), "yore-smb-stop-"));
  const files = createNativeVfs({ rootDirectory, catalog: {} });
  await files.init();
  cleanup.push(async () => {
    await files.dispose();
    rmSync(rootDirectory, { recursive: true, force: true });
  });
  await files.mkdir("/Home/Shared");

  let commitsStarted = 0;
  const vfs: ShareVfs = {
    list: (p) => files.list(p),
    stat: (p) => files.stat(p),
    readBlob: (p) => files.readBlob(p),
    write: (p, r: ShareWriteRecord, o) => files.write(p, r, o),
    renameById: (id, to) => files.renameById(id, to),
    removeById: (id) => files.removeById(id),
    statById: (id) => files.statById(id),
    writeById: async (id, r: ShareWriteRecord, o) => {
      commitsStarted++;
      if (commitDelayMs > 0) await new Promise((res) => setTimeout(res, commitDelayMs));
      return await files.writeById(id, r, o);
    },
    isWritablePath: (p) => files.isWritablePath(p),
    beginSession: (p) => files.beginSession(p, { app: "smb" }),
    pathFor: (id) => files.pathFor(id),
  };
  return { files, vfs, getCommitsStarted: () => commitsStarted };
}

describe("SMB ordered stop over real SQLite VFS", () => {
  test("a finished write and one cut off by the stop are both stored; the user hears of the second", async () => {
    const { files, vfs } = await makeRealVfs(0);
    const notices: string[] = [];
    const host = new ShareHost({
      vfs,
      shares: shareSpecs(["/Shared"], (p) => vfs.isWritablePath(p), "/Home"),
      isShared: () => true,
      tell: ({ text }) => notices.push(text),
    });

    // 1. Completed write commits cleanly to real VFS
    const ok = await host.open({
      ownerSession: "sess-1",
      shareName: "Shared",
      relativePath: "Finished.txt",
      desiredAccess: ACCESS_MASK.GENERIC_WRITE,
      createDisposition: CREATE_DISP.CREATE,
      createOptions: CREATE_OPT.NON_DIRECTORY_FILE,
    });
    await host.write(ok.handleId, 0, enc.encode("complete payload"));
    await host.closeHandle(ok.handleId);

    const saved = await files.stat("/Home/Shared/Finished.txt");
    expect(saved).not.toBeNull();
    expect(await (await files.readBlob("/Home/Shared/Finished.txt")).text()).toBe(
      "complete payload",
    );

    // 2. A write cut off by the stop
    const partial = await host.open({
      ownerSession: "sess-1",
      shareName: "Shared",
      relativePath: "Partial.bin",
      desiredAccess: ACCESS_MASK.GENERIC_WRITE,
      createDisposition: CREATE_DISP.CREATE,
      createOptions: CREATE_OPT.NON_DIRECTORY_FILE,
    });
    await host.write(partial.handleId, 0, enc.encode("half written"));
    expect(host.filesBeingWritten).toBe(1);
    expect(await files.stat("/Home/Shared/Partial.bin")).not.toBeNull();

    await host.close();
    expect(host.filesBeingWritten).toBe(0);
    const stored = async (name: string) => (await files.readBlob(`/Home/Shared/${name}`)).text();
    expect(await stored("Partial.bin")).toBe("half written");
    expect(await stored("Finished.txt")).toBe("complete payload");
    expect(notices).toEqual(["“Partial.bin” may be incomplete."]);
  });

  test("a document left open: flushed or left alone it is stored, and a lost connection takes nothing", async () => {
    const { files, vfs } = await makeRealVfs(0);
    const notices: string[] = [];
    const host = new ShareHost({
      vfs: { ...vfs, keepOld: async (id) => (await files.checkpointById(id)) !== null },
      shares: shareSpecs(["/Shared"], (p) => vfs.isWritablePath(p), "/Home"),
      isShared: () => true,
      tell: ({ text }) => notices.push(text),
      storeTimes: { quietMs: 50 },
    });
    const { handleId } = await host.open({
      ownerSession: "sess-1",
      shareName: "Shared",
      relativePath: "Letter.txt",
      desiredAccess: ACCESS_MASK.GENERIC_WRITE,
      createDisposition: CREATE_DISP.CREATE,
      createOptions: CREATE_OPT.NON_DIRECTORY_FILE,
    });
    const stored = async () => (await files.readBlob("/Home/Shared/Letter.txt")).text();
    await host.write(handleId, 0, enc.encode("one"));
    await host.flush(handleId);
    expect(await stored()).toBe("one");
    await host.write(handleId, 3, enc.encode(" two"));
    for (let i = 0; i < 200 && host.filesBeingWritten; i++)
      await new Promise((r) => setTimeout(r, 10));
    expect(await stored()).toBe("one two");
    // Emptied to be written anew, and then the computer is switched off.
    await host.setEndOfFile(handleId, 0);
    await host.closeSessionHandles("sess-1");
    expect(await stored()).toBe("one two");
    expect(notices).toEqual([]);
    await host.close();
  });

  test("server stop waits for an in-flight commit without corrupting it", async () => {
    const { files, vfs, getCommitsStarted } = await makeRealVfs(80);
    const host = new ShareHost({
      vfs,
      shares: shareSpecs(["/Shared"], (p) => vfs.isWritablePath(p), "/Home"),
      isShared: () => true,
    });

    const h = await host.open({
      ownerSession: "sess-2",
      shareName: "Shared",
      relativePath: "InFlight.txt",
      desiredAccess: ACCESS_MASK.GENERIC_WRITE,
      createDisposition: CREATE_DISP.CREATE,
      createOptions: CREATE_OPT.NON_DIRECTORY_FILE,
    });
    await host.write(h.handleId, 0, enc.encode("must survive stop"));

    // Start closeHandle (triggers slow writeById), then immediately stop the server
    const closing = host.closeHandle(h.handleId);
    while (getCommitsStarted() === 0) await new Promise((r) => setTimeout(r, 5));
    const stopping = host.close();

    await Promise.all([closing, stopping]);
    const content = await (await files.readBlob("/Home/Shared/InFlight.txt")).text();
    expect(content).toBe("must survive stop");
  });
});
