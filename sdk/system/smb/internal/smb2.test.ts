// End-to-end protocol tests for SMB 2.0.2 – 3.1.1 server & wire codecs (smb2.ts).

import { describe, expect, test } from "bun:test";
import type { FileEntry, WriteRecord } from "../../files.ts";
import { concatBytes, encodeUtf16Le, NTSTATUS, SMB2_DIALECT } from "./types.ts";
import {
  buildNtlmAuthenticate,
  buildNtlmNegotiate,
  encodeSpnegoNegTokenInit,
  encodeSpnegoNegTokenResp,
  parseNtlmMessage,
  unwrapSpnegoOrRawNtlm,
} from "./ntlm.ts";
import {
  buildNetrShareEnumRequest,
  buildSrvsvcBind,
  parseNetrShareEnumResponse,
  STYPE,
} from "./rpc.ts";
import { ShareHost, shareSpecs, type ShareVfs } from "./shares.ts";
import {
  ACCESS_MASK,
  buildSmb2CloseRequest,
  buildSmb2CreateRequest,
  buildSmb2IoctlRequest,
  buildSmb2LogoffRequest,
  buildSmb2NegotiateRequest,
  buildSmb2QueryDirRequest,
  buildSmb2QueryInfoRequest,
  buildSmb2ReadRequest,
  buildSmb2SessionSetupRequest,
  buildSmb2SetInfoRequest,
  buildSmb2TreeConnectRequest,
  buildSmb2TreeDisconnectRequest,
  buildSmb2WriteRequest,
  COMPOUND_FILE_ID,
  CREATE_DISP,
  CREATE_OPT,
  FILE_INFO_CLASS,
  FS_INFO_CLASS,
  FSCTL,
  parseDirectoryEntries,
  parseSmb2CreateResponse,
  parseSmb2Header,
  parseSmb2IoctlResponse,
  parseSmb2NegotiateResponse,
  parseSmb2QueryDirResponse,
  parseSmb2QueryInfoResponse,
  parseSmb2ReadResponse,
  parseSmb2SessionSetupResponse,
  parseSmb2TreeConnectResponse,
  parseSmb2WriteResponse,
  SMB2_FLAG,
  SMB2_INFO_TYPE,
  SMB2_SESSION_FLAG,
  SMB2_SHARE_TYPE,
  Smb2ServerConnection,
  type SmbServerBackend,
} from "./smb2.ts";

const enc = new TextEncoder();
const dec = new TextDecoder();

function makeBackend(): {
  backend: SmbServerBackend;
  files: Map<string, FileEntry & { _bytes?: Uint8Array }>;
  host: ShareHost;
} {
  let nextId = 1;
  const byId = new Map<string, FileEntry & { _bytes?: Uint8Array }>();
  const byPath = new Map<string, FileEntry & { _bytes?: Uint8Array }>();

  const seed = (path: string, type: "folder" | "file", body?: string, hidden = false) => {
    const id = `id-${String(nextId++)}`;
    const name = path.slice(path.lastIndexOf("/") + 1) || "/";
    const parent = path.slice(0, path.lastIndexOf("/")) || "/";
    const bytes = body !== undefined ? enc.encode(body) : undefined;
    const rec: FileEntry & { _bytes?: Uint8Array } = {
      id,
      name,
      path,
      parent,
      type,
      size: bytes?.length ?? 0,
      modifiedAt: 1_700_000_000_000,
      createdAt: 1_700_000_000_000,
      ...(hidden ? { hidden: true } : {}),
      _bytes: bytes,
    };
    byId.set(id, rec);
    byPath.set(path, rec);
  };

  seed("/Home/Shared", "folder");
  seed("/Home/Shared/Readme.txt", "file", "Welcome to Yore SMB!");
  seed("/Home/Shared/Secret.txt", "file", "hidden", true);
  seed("/Home/Shared/Sub", "folder");

  const vfs: ShareVfs = {
    list(path) {
      return Promise.resolve(
        [...byPath.values()].filter((r) => r.parent === path && r.path !== path),
      );
    },
    stat(path) {
      return Promise.resolve(byPath.get(path) ?? null);
    },
    readBlob(path) {
      const r = byPath.get(path);
      if (!r) return Promise.reject(new Error("ENOENT"));
      return Promise.resolve(new Blob([r._bytes ? r._bytes.slice() : new Uint8Array(0)]));
    },
    async write(path, record: WriteRecord) {
      const blob = record.blob instanceof Blob ? record.blob : new Blob([]);
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const id = `id-${String(nextId++)}`;
      const rec: FileEntry & { _bytes?: Uint8Array } = {
        id,
        name: path.slice(path.lastIndexOf("/") + 1),
        path,
        parent: path.slice(0, path.lastIndexOf("/")) || "/",
        type: "file",
        size: bytes.length,
        modifiedAt: 1_700_000_000_000,
        createdAt: 1_700_000_000_000,
        _bytes: bytes,
      };
      byId.set(id, rec);
      byPath.set(path, rec);
      return rec;
    },
    renameById(id, to) {
      const r = byId.get(id);
      if (!r) return Promise.reject(new Error("ENOENT"));
      if (r.path) byPath.delete(r.path);
      const nextPath = `${r.parent ?? ""}/${to.name}`;
      const updated = { ...r, name: to.name, path: nextPath };
      byId.set(id, updated);
      byPath.set(nextPath, updated);
      return Promise.resolve(updated);
    },
    removeById(id) {
      const r = byId.get(id);
      if (r) {
        byId.delete(id);
        if (r.path) byPath.delete(r.path);
      }
      return Promise.resolve();
    },
    isWritablePath: () => true,
    beginSession: () => Promise.resolve({ id: "s1", end: () => Promise.resolve() }),
    pathFor: (id) => Promise.resolve(byId.get(id)?.path ?? null),
    statById: (id) => Promise.resolve(byId.get(id) ?? null),
    async writeById(id, record: WriteRecord) {
      const r = byId.get(id);
      if (!r) throw new Error("ENOENT");
      const blob = record.blob instanceof Blob ? record.blob : new Blob([]);
      const bytes = new Uint8Array(await blob.arrayBuffer());
      r._bytes = bytes;
      r.size = bytes.length;
      if (typeof record.modifiedAt === "number") r.modifiedAt = record.modifiedAt;
      return r;
    },
  };

  const host = new ShareHost({
    vfs,
    shares: shareSpecs(["/Shared"], () => true, "/Home"),
    isShared: () => true,
  });

  const backend: SmbServerBackend = {
    serverName: "YORE",
    workgroup: "WORKGROUP",
    serverGuid: new Uint8Array(16).fill(0x55),
    comment: "Yore Desktop",
    listShares: () =>
      Promise.resolve([
        ...host.shares.map((s) => ({ name: s.name, type: STYPE.DISKTREE, remark: s.remark })),
        { name: "IPC$", type: STYPE.IPC_SPECIAL, remark: "IPC Service" },
      ]),
    findShare: (_srv, name) => Promise.resolve(host.findShare(name)),
    open: (p) => host.open(p),
    read: (h, o, l) => host.read(h, o, l),
    write: (h, o, d) => host.write(h, o, d),
    setEndOfFile: (h, s) => host.setEndOfFile(h, s),
    setMtime: (h, m) => host.setBasicInfo(h, m),
    setDeleteOnClose: (h, f) => host.setDeleteOnClose(h, f),
    rename: (h, t, r) => host.rename(h, t, r),
    statHandle: (h) => host.statHandle(h),
    queryDirectory: (h, pat, o) => host.queryDirectory(h, pat, o),
    fsSpace: (_srv, name) => host.fsSpace(name),
    flush: (h) => host.flush(h),
    closeHandle: (h, a) => host.closeHandle(h, a),
    closeSession: (k) => host.closeSessionHandles(k),
  };

  return { backend, files: byPath, host };
}

describe("SMB2/3 server connection ([MS-SMB2])", () => {
  test("full SMB 3.1.1 flow: Negotiate, SPNEGO Guest Auth, IPC$ srvsvc enum, compound read, and drop-box write", async () => {
    const { backend, files } = makeBackend();
    const server = new Smb2ServerConnection({ backend, connId: "c1" });
    let msgId = 0n;

    // 1. SMB2 NEGOTIATE (propose up to 3.1.1)
    const hello = buildSmb2NegotiateRequest({
      messageId: msgId++,
      clientGuid: new Uint8Array(16).fill(0x11),
    });
    const negResp = await server.handleMessage(hello);
    if (!negResp) throw new Error("expected negResp");
    expect(parseSmb2Header(negResp)?.status).toBe(NTSTATUS.SUCCESS);
    const negParsed = parseSmb2NegotiateResponse(negResp);
    expect(negParsed?.dialectRevision).toBe(SMB2_DIALECT.V311);

    // 2. SESSION_SETUP leg 1 (SPNEGO NTLMSSP Type 1)
    const ss1 = await server.handleMessage(
      buildSmb2SessionSetupRequest({
        messageId: msgId++,
        sessionId: 0n,
        securityBuffer: encodeSpnegoNegTokenInit(buildNtlmNegotiate()),
      }),
    );
    if (!ss1) throw new Error("expected ss1");
    const ss1Hdr = parseSmb2Header(ss1);
    expect(ss1Hdr?.status).toBe(NTSTATUS.MORE_PROCESSING_REQUIRED);
    const sessionId = ss1Hdr?.sessionId ?? 0n;
    expect(sessionId).not.toBe(0n);

    const ss1Body = parseSmb2SessionSetupResponse(ss1);
    const unwrappedCh = unwrapSpnegoOrRawNtlm(ss1Body?.securityBuffer ?? new Uint8Array(0));
    const ch = unwrappedCh.ntlm ? parseNtlmMessage(unwrappedCh.ntlm) : null;
    if (ch?.type !== 2) throw new Error("expected NTLM Type 2 challenge");

    // 3. SESSION_SETUP leg 2 (Guest Type 3)
    const { message: type3 } = buildNtlmAuthenticate({
      challenge: ch,
      user: "Guest",
      password: "",
      domain: "",
      workstation: "LINUX",
      clientChallenge: new Uint8Array(8).fill(3),
      randomSessionKey: new Uint8Array(16).fill(4),
      time: 0n,
    });
    const ss2 = await server.handleMessage(
      buildSmb2SessionSetupRequest({
        messageId: msgId++,
        sessionId,
        securityBuffer: encodeSpnegoNegTokenResp({ responseToken: type3 }),
      }),
    );
    if (!ss2) throw new Error("expected ss2");
    expect(parseSmb2Header(ss2)?.status).toBe(NTSTATUS.SUCCESS);
    expect(parseSmb2SessionSetupResponse(ss2)?.sessionFlags).toBe(SMB2_SESSION_FLAG.IS_GUEST);

    // 4. TREE_CONNECT to IPC$ and enumerate shares via \srvsvc FSCTL_PIPE_TRANSCEIVE
    const tcIpc = await server.handleMessage(
      buildSmb2TreeConnectRequest({ messageId: msgId++, sessionId, uncPath: "\\\\YORE\\IPC$" }),
    );
    if (!tcIpc) throw new Error("expected tcIpc");
    const ipcTreeId = parseSmb2Header(tcIpc)?.treeId ?? 0;
    expect(parseSmb2TreeConnectResponse(tcIpc)?.shareType).toBe(SMB2_SHARE_TYPE.PIPE);

    const pipeOpen = await server.handleMessage(
      buildSmb2CreateRequest({
        messageId: msgId++,
        sessionId,
        treeId: ipcTreeId,
        name: "srvsvc",
        desiredAccess: ACCESS_MASK.FILE_READ_DATA | ACCESS_MASK.FILE_WRITE_DATA,
        createDisposition: CREATE_DISP.OPEN,
      }),
    );
    if (!pipeOpen) throw new Error("expected pipeOpen");
    const pipeFid = parseSmb2CreateResponse(pipeOpen)?.fileId;
    if (!pipeFid) throw new Error("expected pipeFid");

    const bindResp = await server.handleMessage(
      buildSmb2IoctlRequest({
        messageId: msgId++,
        sessionId,
        treeId: ipcTreeId,
        fileId: pipeFid,
        ctlCode: FSCTL.PIPE_TRANSCEIVE,
        input: buildSrvsvcBind(1),
      }),
    );
    expect(parseSmb2Header(bindResp ?? new Uint8Array(0))?.status).toBe(NTSTATUS.SUCCESS);

    const enumResp = await server.handleMessage(
      buildSmb2IoctlRequest({
        messageId: msgId++,
        sessionId,
        treeId: ipcTreeId,
        fileId: pipeFid,
        ctlCode: FSCTL.PIPE_TRANSCEIVE,
        input: buildNetrShareEnumRequest("\\\\YORE", 2),
      }),
    );
    if (!enumResp) throw new Error("expected enumResp");
    const rpcOut = parseSmb2IoctlResponse(enumResp);
    if (!rpcOut) throw new Error("expected rpcOut");
    const shares = parseNetrShareEnumResponse(rpcOut);
    expect(shares.some((s) => s.name === "Shared" && s.type === STYPE.DISKTREE)).toBe(true);
    expect(shares.some((s) => s.name === "IPC$")).toBe(true);

    // 5. TREE_CONNECT to \\YORE\Shared + QUERY_DIRECTORY + FileFsAttributeInformation
    const tcDisk = await server.handleMessage(
      buildSmb2TreeConnectRequest({ messageId: msgId++, sessionId, uncPath: "\\\\YORE\\Shared" }),
    );
    if (!tcDisk) throw new Error("expected tcDisk");
    const diskTreeId = parseSmb2Header(tcDisk)?.treeId ?? 0;
    expect(parseSmb2TreeConnectResponse(tcDisk)?.shareType).toBe(SMB2_SHARE_TYPE.DISK);

    const rootOpen = await server.handleMessage(
      buildSmb2CreateRequest({
        messageId: msgId++,
        sessionId,
        treeId: diskTreeId,
        name: "",
        desiredAccess: ACCESS_MASK.FILE_READ_DATA,
        createDisposition: CREATE_DISP.OPEN,
        createOptions: CREATE_OPT.DIRECTORY_FILE,
      }),
    );
    const rootFid = parseSmb2CreateResponse(rootOpen ?? new Uint8Array(0))?.fileId;
    if (!rootFid) throw new Error("expected rootFid");

    const qdir = await server.handleMessage(
      buildSmb2QueryDirRequest({
        messageId: msgId++,
        sessionId,
        treeId: diskTreeId,
        fileId: rootFid,
        infoClass: FILE_INFO_CLASS.ID_BOTH_DIRECTORY,
        pattern: "*",
      }),
    );
    const dirBuf = parseSmb2QueryDirResponse(qdir ?? new Uint8Array(0));
    const dirEntries = parseDirectoryEntries(
      FILE_INFO_CLASS.ID_BOTH_DIRECTORY,
      dirBuf ?? new Uint8Array(0),
    );
    expect(dirEntries.map((e) => e.name).sort()).toEqual([".", "..", "Readme.txt", "Sub"]);

    // Second QUERY_DIRECTORY returns STATUS_NO_MORE_FILES
    const qdir2 = await server.handleMessage(
      buildSmb2QueryDirRequest({
        messageId: msgId++,
        sessionId,
        treeId: diskTreeId,
        fileId: rootFid,
      }),
    );
    expect(parseSmb2Header(qdir2 ?? new Uint8Array(0))?.status).toBe(NTSTATUS.NO_MORE_FILES);

    // FileFsAttributeInformation must have FILE_NAMED_STREAMS (0x00040000) cleared
    const fsAttrResp = await server.handleMessage(
      buildSmb2QueryInfoRequest({
        messageId: msgId++,
        sessionId,
        treeId: diskTreeId,
        fileId: rootFid,
        infoType: SMB2_INFO_TYPE.FILESYSTEM,
        infoClass: FS_INFO_CLASS.ATTRIBUTE,
      }),
    );
    const fsAttrBuf = parseSmb2QueryInfoResponse(fsAttrResp ?? new Uint8Array(0));
    if (!fsAttrBuf) throw new Error("expected fsAttrBuf");
    const fsAttrs = new DataView(fsAttrBuf.buffer, fsAttrBuf.byteOffset).getUint32(0, true);
    expect((fsAttrs & 0x00040000) === 0).toBe(true);

    // No file has a second, short name.
    const shortName = await server.handleMessage(
      buildSmb2QueryInfoRequest({
        messageId: msgId++,
        sessionId,
        treeId: diskTreeId,
        fileId: rootFid,
        infoType: SMB2_INFO_TYPE.FILE,
        infoClass: FILE_INFO_CLASS.ALTERNATE_NAME,
      }),
    );
    expect(parseSmb2Header(shortName ?? new Uint8Array(0))?.status).toBe(NTSTATUS.NOT_SUPPORTED);
    // Nor extended attributes: Linux takes any other answer for a failed read.
    const attributes = await server.handleMessage(
      buildSmb2QueryInfoRequest({
        messageId: msgId++,
        sessionId,
        treeId: diskTreeId,
        fileId: rootFid,
        infoType: SMB2_INFO_TYPE.FILE,
        infoClass: FILE_INFO_CLASS.FULL_EA,
      }),
    );
    expect(parseSmb2Header(attributes ?? new Uint8Array(0))?.status).toBe(NTSTATUS.NO_EAS_ON_FILE);

    // 6. Compounded related request: CREATE + READ + CLOSE in a single message
    const c1 = buildSmb2CreateRequest({
      messageId: msgId++,
      sessionId,
      treeId: diskTreeId,
      name: "Readme.txt",
      desiredAccess: ACCESS_MASK.FILE_READ_DATA,
      createDisposition: CREATE_DISP.OPEN,
    });
    const c2 = buildSmb2ReadRequest({
      messageId: msgId++,
      sessionId,
      treeId: diskTreeId,
      fileId: COMPOUND_FILE_ID,
      offset: 0n,
      length: 1024,
    });
    const c3 = buildSmb2CloseRequest({
      messageId: msgId++,
      sessionId,
      treeId: diskTreeId,
      fileId: COMPOUND_FILE_ID,
    });
    const pad1 = (c1.length + 7) & ~7;
    const pad2 = (c2.length + 7) & ~7;
    const p1 = new Uint8Array(pad1);
    p1.set(c1);
    new DataView(p1.buffer).setUint32(20, pad1, true);
    const p2 = new Uint8Array(pad2);
    p2.set(c2);
    new DataView(p2.buffer).setUint32(16, SMB2_FLAG.RELATED_OPERATIONS, true);
    new DataView(p2.buffer).setUint32(20, pad2, true);
    const p3 = new Uint8Array(c3.length);
    p3.set(c3);
    new DataView(p3.buffer).setUint32(16, SMB2_FLAG.RELATED_OPERATIONS, true);

    const compResp = await server.handleMessage(concatBytes(p1, p2, p3));
    if (!compResp) throw new Error("expected compResp");
    const rh1 = parseSmb2Header(compResp, 0);
    expect(rh1?.status).toBe(NTSTATUS.SUCCESS);
    expect(rh1?.nextCommand).toBeGreaterThan(0);
    const off2 = rh1?.nextCommand ?? 0;
    const rh2 = parseSmb2Header(compResp, off2);
    expect(rh2?.status).toBe(NTSTATUS.SUCCESS);
    const readSlice = compResp.subarray(off2, off2 + (rh2?.nextCommand ?? 0));
    expect(dec.decode(parseSmb2ReadResponse(readSlice) ?? new Uint8Array(0))).toBe(
      "Welcome to Yore SMB!",
    );

    // 7. Drop-box write + rename + commit on CLOSE
    const wrOpen = await server.handleMessage(
      buildSmb2CreateRequest({
        messageId: msgId++,
        sessionId,
        treeId: diskTreeId,
        name: "Temp.tmp",
        desiredAccess: ACCESS_MASK.GENERIC_WRITE,
        createDisposition: CREATE_DISP.CREATE,
        createOptions: CREATE_OPT.NON_DIRECTORY_FILE,
      }),
    );
    const wrFid = parseSmb2CreateResponse(wrOpen ?? new Uint8Array(0))?.fileId;
    if (!wrFid) throw new Error("expected wrFid");

    const wrResp = await server.handleMessage(
      buildSmb2WriteRequest({
        messageId: msgId++,
        sessionId,
        treeId: diskTreeId,
        fileId: wrFid,
        offset: 0n,
        data: enc.encode("dropped via smb2"),
      }),
    );
    expect(parseSmb2WriteResponse(wrResp ?? new Uint8Array(0))).toBe(16);

    // Rename Temp.tmp -> Final.txt via SET_INFO FileRenameInformation
    const targetName = encodeUtf16Le("Final.txt");
    const renBuf = new Uint8Array(20 + targetName.length);
    renBuf[0] = 0; // ReplaceIfExists = false
    new DataView(renBuf.buffer).setUint32(16, targetName.length, true);
    renBuf.set(targetName, 20);
    const renResp = await server.handleMessage(
      buildSmb2SetInfoRequest({
        messageId: msgId++,
        sessionId,
        treeId: diskTreeId,
        fileId: wrFid,
        infoType: SMB2_INFO_TYPE.FILE,
        infoClass: FILE_INFO_CLASS.RENAME,
        buffer: renBuf,
      }),
    );
    expect(parseSmb2Header(renResp ?? new Uint8Array(0))?.status).toBe(NTSTATUS.SUCCESS);

    await server.handleMessage(
      buildSmb2CloseRequest({ messageId: msgId++, sessionId, treeId: diskTreeId, fileId: wrFid }),
    );
    expect(dec.decode(files.get("/Home/Shared/Final.txt")?._bytes)).toBe("dropped via smb2");

    // Clean tree disconnect & logoff
    await server.handleMessage(
      buildSmb2TreeDisconnectRequest({ messageId: msgId++, sessionId, treeId: diskTreeId }),
    );
    await server.handleMessage(buildSmb2LogoffRequest({ messageId: msgId++, sessionId }));

    // What the client offered is said again, signed: another offer than the one
    // that came was changed on its way.
    const body = hello.subarray(64);
    const dialects = body.subarray(36, 36 + new DataView(body.buffer, 64).getUint16(2, true) * 2);
    const offer = concatBytes(
      body.subarray(8, 28),
      body.subarray(4, 6),
      body.subarray(2, 4),
      dialects,
    );
    const again = async (as: bigint, input: Uint8Array) => {
      const answer = await server.handleMessage(
        buildSmb2IoctlRequest({
          messageId: msgId++,
          sessionId: as,
          treeId: ipcTreeId,
          fileId: pipeFid,
          ctlCode: FSCTL.VALIDATE_NEGOTIATE_INFO,
          input,
        }),
      );
      return parseSmb2Header(answer ?? new Uint8Array(0))?.status;
    };
    // The session that ended is asked nothing more, and the next one is.
    expect(await again(sessionId, offer)).toBe(NTSTATUS.USER_SESSION_DELETED);
    const entered = await server.handleMessage(
      buildSmb2SessionSetupRequest({
        messageId: msgId++,
        sessionId: 0n,
        securityBuffer: new Uint8Array(0),
      }),
    );
    const next = parseSmb2Header(entered ?? new Uint8Array(0));
    if (!next) throw new Error("expected another session");
    expect(next.status).toBe(NTSTATUS.SUCCESS);
    expect(next.sessionId).not.toBe(sessionId);
    expect(await again(next.sessionId, offer)).toBe(NTSTATUS.SUCCESS);
    const changed = offer.slice();
    changed[4] = 0x99;
    await again(next.sessionId, changed);
    expect(server.isOver).toBe(true);
    await server.close();
  });

  test("SMB1 multi-protocol NEGOTIATE upgrade responds with SMB2 0x02FF wildcard", () => {
    const { backend } = makeBackend();
    const server = new Smb2ServerConnection({ backend, connId: "c2" });
    const resp = server.handleSmb1UpgradeNegotiate(["NT LM 0.12", "SMB 2.002", "SMB 2.???"]);
    if (!resp) throw new Error("expected SMB2 upgrade response");
    const parsed = parseSmb2NegotiateResponse(resp);
    expect(parsed?.dialectRevision).toBe(SMB2_DIALECT.WILDCARD);
  });
});

test("a listing whose entries lie in one another is refused", () => {
  const entry = (name: string, next: number) => {
    const letters = new Uint8Array(
      Uint16Array.from({ length: name.length }, (_, at) => name.charCodeAt(at)).buffer,
    );
    const bytes = new Uint8Array(Math.max(next, 104 + letters.length));
    const view = new DataView(bytes.buffer);
    view.setUint32(0, next, true);
    view.setUint32(60, letters.length, true);
    bytes.set(letters, 104);
    return bytes;
  };
  const read = (...parts: Uint8Array[]) =>
    parseDirectoryEntries(
      FILE_INFO_CLASS.ID_BOTH_DIRECTORY,
      Uint8Array.from(parts.flatMap((each) => [...each])),
    ).map(({ name }) => name);
  expect(read(entry("a", 112), entry("b", 0))).toEqual(["a", "b"]);
  expect(read()).toEqual([]);
  expect(() => read(entry("abcd", 8), entry("b", 0))).toThrow("damaged");
  expect(() => read(entry("x".repeat(256), 0))).toThrow("damaged");
  // It says that there is more, and there is none.
  expect(() => read(entry("a", 112))).toThrow("damaged");
});
