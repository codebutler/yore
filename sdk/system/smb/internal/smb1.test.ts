// End-to-end protocol tests for SMB1 / CIFS server & codecs (smb1.ts),
// covering both Win9x (OEM + RAP \PIPE\LANMAN) and WinXP (Unicode + SPNEGO + srvsvc).

import { describe, expect, test } from "bun:test";
import type { FileEntry, WriteRecord } from "../../files.ts";
import { concatBytes, encodeOem, NTSTATUS, u8 } from "./types.ts";
import { buildRapNetShareEnumRequest, parseRapNetShareEnumResponse, STYPE } from "./rpc.ts";
import { ShareHost, shareSpecs, type ShareVfs } from "./shares.ts";
import type { SmbServerBackend } from "./smb2.ts";
import {
  buildSmb1NegotiateRequest,
  buildSmb1Packet,
  buildSmb1SessionSetupRequest,
  buildSmb1Trans2Request,
  buildSmb1TransactionRequest,
  buildSmb1TreeConnectRequest,
  encodeSmb1Header,
  parseSmb1FindEntries,
  parseSmb1Header,
  parseSmb1NegotiateDialects,
  parseSmb1TransResponse,
  SMB1_CMD,
  SMB1_FILE_INFO,
  SMB1_FIND_INFO,
  SMB1_FLAGS,
  SMB1_FLAGS2,
  Smb1ServerConnection,
  TRANS2_SUB,
} from "./smb1.ts";

const enc = new TextEncoder();
const dec = new TextDecoder();

function makeSmb1Backend(): {
  backend: SmbServerBackend;
  files: Map<string, FileEntry & { _bytes?: Uint8Array }>;
} {
  let nextId = 1;
  const byId = new Map<string, FileEntry & { _bytes?: Uint8Array }>();
  const byPath = new Map<string, FileEntry & { _bytes?: Uint8Array }>();
  const seed = (path: string, type: "folder" | "file", body?: string) => {
    const id = `id-${String(nextId++)}`;
    const bytes = body !== undefined ? enc.encode(body) : undefined;
    const rec: FileEntry & { _bytes?: Uint8Array } = {
      id,
      name: path.slice(path.lastIndexOf("/") + 1) || "/",
      path,
      parent: path.slice(0, path.lastIndexOf("/")) || "/",
      type,
      size: bytes?.length ?? 0,
      modifiedAt: 1_700_000_000_000,
      createdAt: 1_700_000_000_000,
      _bytes: bytes,
    };
    byId.set(id, rec);
    byPath.set(path, rec);
  };
  seed("/Home/Shared", "folder");
  seed("/Home/Shared/Hello.txt", "file", "hello win98");

  const vfs: ShareVfs = {
    list: (path) =>
      Promise.resolve([...byPath.values()].filter((r) => r.parent === path && r.path !== path)),
    stat: (path) => Promise.resolve(byPath.get(path) ?? null),
    readBlob: (path) => {
      const r = byPath.get(path);
      if (!r) return Promise.reject(new Error("ENOENT"));
      return Promise.resolve(new Blob([r._bytes ? r._bytes.slice() : new Uint8Array(0)]));
    },
    async write(path, record: WriteRecord) {
      const bytes = new Uint8Array(
        await (record.blob instanceof Blob ? record.blob : new Blob([])).arrayBuffer(),
      );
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
    renameById: () => Promise.reject(new Error("unused")),
    removeById: (id) => {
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
      const bytes = new Uint8Array(
        await (record.blob instanceof Blob ? record.blob : new Blob([])).arrayBuffer(),
      );
      r._bytes = bytes;
      r.size = bytes.length;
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
    serverGuid: new Uint8Array(16).fill(0x22),
    comment: "Yore Desktop",
    listShares: () =>
      Promise.resolve([
        ...host.shares.map((s) => ({ name: s.name, type: STYPE.DISKTREE, remark: s.remark })),
        { name: "IPC$", type: STYPE.IPC_SPECIAL, remark: "IPC Service" },
      ]),
    findShare: (_s, name) => Promise.resolve(host.findShare(name)),
    open: (p) => host.open(p),
    read: (h, o, l) => host.read(h, o, l),
    write: (h, o, d) => host.write(h, o, d),
    setEndOfFile: (h, s) => host.setEndOfFile(h, s),
    setMtime: (h, m) => host.setBasicInfo(h, m),
    setDeleteOnClose: (h, f) => host.setDeleteOnClose(h, f),
    rename: (h, t, r) => host.rename(h, t, r),
    statHandle: (h) => host.statHandle(h),
    queryDirectory: (h, pat, o) => host.queryDirectory(h, pat, o),
    fsSpace: (_s, name) => host.fsSpace(name),
    flush: (h) => host.flush(h),
    closeHandle: (h, a) => host.closeHandle(h, a),
    closeSession: (k) => host.closeSessionHandles(k),
  };

  return { backend, files: byPath };
}

describe("SMB1 / CIFS server ([MS-CIFS] & [MS-SMB])", () => {
  test("Win9x OEM flow: Negotiate -> Guest Session -> RAP NetShareEnum -> FIND_FIRST2 -> Read & Drop-box Write", async () => {
    const { backend, files } = makeSmb1Backend();
    const srv = new Smb1ServerConnection({ backend, connId: "c1" });

    // 1. Negotiate (non-extended Win9x)
    const negReq = buildSmb1NegotiateRequest(["LANMAN1.0", "NT LM 0.12"], 1);
    expect(parseSmb1NegotiateDialects(negReq)).toEqual(["LANMAN1.0", "NT LM 0.12"]);
    // Clear EXTENDED_SECURITY & UNICODE to simulate Win98
    new DataView(negReq.buffer).setUint16(10, SMB1_FLAGS2.LONG_NAMES | SMB1_FLAGS2.NT_STATUS, true);

    const negResp = await srv.handleMessage(negReq);
    if (!negResp) throw new Error("expected negResp");
    expect(parseSmb1Header(negResp)?.status).toBe(NTSTATUS.SUCCESS);
    expect(new DataView(negResp.buffer).getUint16(33, true)).toBe(1); // DialectIndex = 1 ("NT LM 0.12")

    // 2. Non-extended Session Setup
    const ssResp = await srv.handleMessage(
      buildSmb1SessionSetupRequest({ mid: 2, accountName: "GUEST", unicode: false }),
    );
    if (!ssResp) throw new Error("expected ssResp");
    const ssHdr = parseSmb1Header(ssResp);
    expect(ssHdr?.status).toBe(NTSTATUS.SUCCESS);
    const uid = ssHdr?.uid ?? 0;
    expect(uid).toBeGreaterThan(0);

    // 3. Tree Connect IPC$ + RAP \PIPE\LANMAN NetShareEnum
    const ipcResp = await srv.handleMessage(
      buildSmb1TreeConnectRequest({ uid, mid: 3, path: "\\\\YORE\\IPC$", service: "IPC" }),
    );
    const ipcTid = parseSmb1Header(ipcResp ?? new Uint8Array(0))?.tid ?? 0;
    expect(ipcTid).toBeGreaterThan(0);

    const rapResp = await srv.handleMessage(
      buildSmb1TransactionRequest({
        uid,
        tid: ipcTid,
        mid: 4,
        name: "\\PIPE\\LANMAN",
        params: buildRapNetShareEnumRequest(4096),
      }),
    );
    const tx = parseSmb1TransResponse(rapResp ?? new Uint8Array(0));
    if (!tx) throw new Error("expected RAP trans response");
    const shares = parseRapNetShareEnumResponse(tx.params, tx.data);
    expect(shares.some((s) => s.name === "Shared")).toBe(true);

    // 4. Tree Connect \\YORE\Shared + TRANS2_FIND_FIRST2
    const diskResp = await srv.handleMessage(
      buildSmb1TreeConnectRequest({ uid, mid: 5, path: "\\\\YORE\\Shared" }),
    );
    const tid = parseSmb1Header(diskResp ?? new Uint8Array(0))?.tid ?? 0;
    expect(tid).toBeGreaterThan(0);

    const ffParams = new Uint8Array(12 + 3);
    const fdv = new DataView(ffParams.buffer);
    fdv.setUint16(0, 0x16, true); // SearchAttributes
    fdv.setUint16(2, 100, true); // SearchCount
    fdv.setUint16(4, 0x0003, true); // CloseAfterRequest | CloseAtEos
    fdv.setUint16(6, SMB1_FIND_INFO.BOTH_DIRECTORY_INFO, true);
    ffParams.set(concatBytes(encodeOem("\\*"), Uint8Array.from([0])), 12);

    const ffResp = await srv.handleMessage(
      buildSmb1Trans2Request({
        uid,
        tid,
        mid: 6,
        subcommand: TRANS2_SUB.FIND_FIRST2,
        params: ffParams,
        unicode: false,
      }),
    );
    const ffTx = parseSmb1TransResponse(ffResp ?? new Uint8Array(0));
    if (!ffTx) throw new Error("expected find_first2 response");
    const found = parseSmb1FindEntries(SMB1_FIND_INFO.BOTH_DIRECTORY_INFO, ffTx.data, false);
    expect(found.map((f) => f.name).sort()).toEqual([".", "..", "Hello.txt"]);

    // 5. OPEN_ANDX read Hello.txt -> READ_ANDX -> CLOSE
    const openWords = new Uint8Array(30);
    openWords[0] = SMB1_CMD.NO_ANDX_COMMAND;
    new DataView(openWords.buffer).setUint16(6, 0, true); // read-only
    new DataView(openWords.buffer).setUint16(16, 1, true); // open existing
    const openResp = await srv.handleMessage(
      buildSmb1Packet(
        encodeSmb1Header({
          command: SMB1_CMD.OPEN_ANDX,
          flags: SMB1_FLAGS.CASE_INSENSITIVE,
          flags2: SMB1_FLAGS2.LONG_NAMES | SMB1_FLAGS2.NT_STATUS,
          uid,
          tid,
          mid: 7,
        }),
        openWords,
        concatBytes(encodeOem("Hello.txt"), Uint8Array.from([0])),
      ),
    );
    if (!openResp) throw new Error("expected openResp");
    expect(parseSmb1Header(openResp)?.status).toBe(NTSTATUS.SUCCESS);
    const fid = new DataView(openResp.buffer).getUint16(33 + 4, true);

    const readWords = new Uint8Array(24);
    readWords[0] = SMB1_CMD.NO_ANDX_COMMAND;
    new DataView(readWords.buffer).setUint16(4, fid, true);
    new DataView(readWords.buffer).setUint32(6, 0, true);
    new DataView(readWords.buffer).setUint16(10, 100, true);
    const readResp = await srv.handleMessage(
      buildSmb1Packet(
        encodeSmb1Header({
          command: SMB1_CMD.READ_ANDX,
          flags2: SMB1_FLAGS2.NT_STATUS,
          uid,
          tid,
          mid: 8,
        }),
        readWords,
        new Uint8Array(0),
      ),
    );
    if (!readResp) throw new Error("expected readResp");
    const rdv = new DataView(readResp.buffer, 33);
    const dLen = rdv.getUint16(10, true);
    const dOff = rdv.getUint16(12, true);
    expect(dec.decode(readResp.subarray(dOff, dOff + dLen))).toBe("hello win98");

    // 6. Drop-box write via OPEN_ANDX (create) + WRITE_ANDX + CLOSE
    const createWords = new Uint8Array(30);
    createWords[0] = SMB1_CMD.NO_ANDX_COMMAND;
    new DataView(createWords.buffer).setUint16(6, 1, true); // write-only
    new DataView(createWords.buffer).setUint16(16, 0x10, true); // create if not exist
    const crResp = await srv.handleMessage(
      buildSmb1Packet(
        encodeSmb1Header({
          command: SMB1_CMD.OPEN_ANDX,
          flags2: SMB1_FLAGS2.LONG_NAMES | SMB1_FLAGS2.NT_STATUS,
          uid,
          tid,
          mid: 9,
        }),
        createWords,
        concatBytes(encodeOem("Win98.txt"), Uint8Array.from([0])),
      ),
    );
    if (!crResp) throw new Error("expected crResp");
    const wrFid = new DataView(crResp.buffer).getUint16(33 + 4, true);

    const payload = enc.encode("from win98!");
    const wrWords = new Uint8Array(28);
    wrWords[0] = SMB1_CMD.NO_ANDX_COMMAND;
    const wdv = new DataView(wrWords.buffer);
    wdv.setUint16(4, wrFid, true);
    wdv.setUint32(6, 0, true);
    wdv.setUint16(20, payload.length, true);
    wdv.setUint16(22, 32 + 1 + 28 + 2, true);
    const wrResp = await srv.handleMessage(
      buildSmb1Packet(
        encodeSmb1Header({
          command: SMB1_CMD.WRITE_ANDX,
          flags2: SMB1_FLAGS2.NT_STATUS,
          uid,
          tid,
          mid: 10,
        }),
        wrWords,
        payload,
      ),
    );
    expect(parseSmb1Header(wrResp ?? new Uint8Array(0))?.status).toBe(NTSTATUS.SUCCESS);

    const clWords = new Uint8Array(6);
    new DataView(clWords.buffer).setUint16(0, wrFid, true);
    await srv.handleMessage(
      buildSmb1Packet(
        encodeSmb1Header({
          command: SMB1_CMD.CLOSE,
          flags2: SMB1_FLAGS2.NT_STATUS,
          uid,
          tid,
          mid: 11,
        }),
        clWords,
        new Uint8Array(0),
      ),
    );
    expect(dec.decode(files.get("/Home/Shared/Win98.txt")?._bytes)).toBe("from win98!");
    expect(u8(clWords, 0)).toBeGreaterThan(0);
    await srv.close();
  });

  test("a write and a read of more than 64 KB are taken whole", async () => {
    const { backend, files } = makeSmb1Backend();
    const srv = new Smb1ServerConnection({ backend, connId: "large" });
    let mid = 1;
    let uid = 0;
    let tid = 0;
    const flags2 = SMB1_FLAGS2.LONG_NAMES | SMB1_FLAGS2.NT_STATUS;
    const ask = async (command: number, words: Uint8Array, data = new Uint8Array(0)) => {
      const header = encodeSmb1Header({ command, flags2, uid, tid, mid: ++mid });
      const answer = await srv.handleMessage(buildSmb1Packet(header, words, data));
      expect(parseSmb1Header(answer ?? new Uint8Array(0))?.status).toBe(NTSTATUS.SUCCESS);
      return answer ?? new Uint8Array(0);
    };
    /** The words of a command that nothing follows. */
    const wordsOf = (size: number, fill: (words: DataView) => void): Uint8Array => {
      const words = new Uint8Array(size);
      words[0] = SMB1_CMD.NO_ANDX_COMMAND;
      fill(new DataView(words.buffer));
      return words;
    };

    const negotiate = buildSmb1NegotiateRequest(["NT LM 0.12"], 1);
    new DataView(negotiate.buffer).setUint16(10, flags2, true);
    await srv.handleMessage(negotiate);
    const session = await srv.handleMessage(
      buildSmb1SessionSetupRequest({ mid: ++mid, accountName: "GUEST", unicode: false }),
    );
    uid = parseSmb1Header(session ?? new Uint8Array(0))?.uid ?? 0;
    const tree = await srv.handleMessage(
      buildSmb1TreeConnectRequest({ uid, mid: ++mid, path: "\\\\YORE\\Shared" }),
    );
    tid = parseSmb1Header(tree ?? new Uint8Array(0))?.tid ?? 0;
    const opened = await ask(
      SMB1_CMD.OPEN_ANDX,
      wordsOf(30, (words) => {
        words.setUint16(6, 2, true); // to read and write
        words.setUint16(16, 0x12, true); // made, or emptied
      }),
      concatBytes(encodeOem("Large.bin"), Uint8Array.from([0])),
    );
    const fid = new DataView(opened.buffer, opened.byteOffset + 33).getUint16(4, true);

    const sent = Uint8Array.from({ length: 100_000 }, (_, i) => (i * 7 + (i >> 8)) & 0xff);
    const wrote = await ask(
      SMB1_CMD.WRITE_ANDX,
      wordsOf(28, (words) => {
        words.setUint16(4, fid, true);
        words.setUint16(18, sent.length >> 16, true);
        words.setUint16(20, sent.length & 0xffff, true);
        words.setUint16(22, 32 + 1 + 28 + 2, true);
      }),
      sent,
    );
    const count = new DataView(wrote.buffer, wrote.byteOffset + 33);
    expect(count.getUint16(4, true) + count.getUint16(8, true) * 0x10000).toBe(sent.length);

    const read = async (offset: number, most: number, high: number): Promise<Uint8Array> => {
      const answer = await ask(
        SMB1_CMD.READ_ANDX,
        wordsOf(24, (words) => {
          words.setUint16(4, fid, true);
          words.setUint32(6, offset, true);
          words.setUint16(10, most & 0xffff, true);
          words.setUint32(14, high, true);
        }),
      );
      const words = new DataView(answer.buffer, answer.byteOffset + 33);
      const at = words.getUint16(12, true);
      const length = words.getUint16(10, true) + words.getUint16(14, true) * 0x10000;
      return answer.slice(at, at + length);
    };
    expect(await read(0, 0x10000, 1)).toEqual(sent.slice(0, 0x10000));
    // An older client has a timeout in that place.
    expect(await read(0x10000, 1000, 0xffffffff)).toEqual(sent.slice(0x10000, 0x10000 + 1000));

    // Flushed, by its number or as one of all, it is in the user's file.
    const stored = () => files.get("/Home/Shared/Large.bin")?._bytes;
    expect(stored()).toEqual(new Uint8Array(0));
    await ask(SMB1_CMD.FLUSH, Uint8Array.from([fid & 0xff, fid >> 8]));
    expect(stored()).toEqual(sent);
    await ask(
      SMB1_CMD.WRITE_ANDX,
      wordsOf(28, (words) => {
        words.setUint16(4, fid, true);
        words.setUint16(20, 1, true);
        words.setUint16(22, 32 + 1 + 28 + 2, true);
      }),
      Uint8Array.of(99),
    );
    sent[0] = 99;
    await ask(SMB1_CMD.FLUSH, Uint8Array.of(0xff, 0xff));
    expect(stored()).toEqual(sent);

    await ask(SMB1_CMD.CLOSE, Uint8Array.from([fid & 0xff, fid >> 8, 0, 0, 0, 0]));
    expect(files.get("/Home/Shared/Large.bin")?._bytes).toEqual(sent);
    await srv.close();
  });

  test("Windows XP SMB_COM_WRITE (0x0B), SMB_COM_READ (0x0A), and PASSTHRU file info levels", async () => {
    const { backend, files } = makeSmb1Backend();
    const srv = new Smb1ServerConnection({ backend, connId: "c2" });

    const negReq = buildSmb1NegotiateRequest(["NT LM 0.12"], 1);
    new DataView(negReq.buffer).setUint16(10, SMB1_FLAGS2.LONG_NAMES | SMB1_FLAGS2.NT_STATUS, true);
    await srv.handleMessage(negReq);

    const ssResp = await srv.handleMessage(
      buildSmb1SessionSetupRequest({ mid: 2, accountName: "GUEST", unicode: false }),
    );
    const uid = parseSmb1Header(ssResp ?? new Uint8Array(0))?.uid ?? 0;

    const tcResp = await srv.handleMessage(
      buildSmb1TreeConnectRequest({ uid, mid: 3, path: "\\\\YORE\\Shared" }),
    );
    const tid = parseSmb1Header(tcResp ?? new Uint8Array(0))?.tid ?? 0;

    // Create Echo.txt via OPEN_ANDX
    const crWords = new Uint8Array(30);
    crWords[0] = SMB1_CMD.NO_ANDX_COMMAND;
    const crDv = new DataView(crWords.buffer);
    crDv.setUint16(6, 2, true); // AccessMode = RW
    crDv.setUint16(16, 0x12, true); // Create + Truncate
    const crResp = await srv.handleMessage(
      buildSmb1Packet(
        encodeSmb1Header({
          command: SMB1_CMD.OPEN_ANDX,
          flags: SMB1_FLAGS.CASE_INSENSITIVE,
          flags2: SMB1_FLAGS2.LONG_NAMES | SMB1_FLAGS2.NT_STATUS,
          uid,
          tid,
          mid: 4,
        }),
        crWords,
        concatBytes(encodeOem("Echo.txt"), Uint8Array.from([0])),
      ),
    );
    expect(parseSmb1Header(crResp ?? new Uint8Array(0))?.status).toBe(NTSTATUS.SUCCESS);
    const fid = new DataView((crResp ?? new Uint8Array(40)).buffer, 33).getUint16(4, true);

    // Classic SMB_COM_WRITE (0x0B) as sent by cmd.exe echo > redirection on Windows XP
    const body = enc.encode("hello xp\r\n");
    const wWords = new Uint8Array(10);
    const wDv = new DataView(wWords.buffer);
    wDv.setUint16(0, fid, true);
    wDv.setUint16(2, body.length, true);
    wDv.setUint32(4, 0, true);
    const wData = new Uint8Array(3 + body.length);
    wData[0] = 0x01;
    new DataView(wData.buffer).setUint16(1, body.length, true);
    wData.set(body, 3);
    const wResp = await srv.handleMessage(
      buildSmb1Packet(
        encodeSmb1Header({
          command: SMB1_CMD.WRITE,
          flags2: SMB1_FLAGS2.NT_STATUS,
          uid,
          tid,
          mid: 5,
        }),
        wWords,
        wData,
      ),
    );
    expect(parseSmb1Header(wResp ?? new Uint8Array(0))?.status).toBe(NTSTATUS.SUCCESS);

    // Classic SMB_COM_READ (0x0A)
    const rWords = new Uint8Array(10);
    const rDv = new DataView(rWords.buffer);
    rDv.setUint16(0, fid, true);
    rDv.setUint16(2, 64, true);
    rDv.setUint32(4, 0, true);
    const rResp = await srv.handleMessage(
      buildSmb1Packet(
        encodeSmb1Header({
          command: SMB1_CMD.READ,
          flags2: SMB1_FLAGS2.NT_STATUS,
          uid,
          tid,
          mid: 6,
        }),
        rWords,
        new Uint8Array(0),
      ),
    );
    expect(parseSmb1Header(rResp ?? new Uint8Array(0))?.status).toBe(NTSTATUS.SUCCESS);

    // TRANS2_QUERY_FILE_INFORMATION with PASSTHRU_NAME & PASSTHRU_STREAM
    for (const [i, level] of [
      SMB1_FILE_INFO.PASSTHRU_NAME,
      SMB1_FILE_INFO.PASSTHRU_STREAM,
    ].entries()) {
      const qParams = new Uint8Array(4);
      new DataView(qParams.buffer).setUint16(0, fid, true);
      new DataView(qParams.buffer).setUint16(2, level, true);
      const qResp = await srv.handleMessage(
        buildSmb1Trans2Request({
          uid,
          tid,
          mid: 7 + i,
          subcommand: TRANS2_SUB.QUERY_FILE_INFO,
          params: qParams,
          unicode: false,
        }),
      );
      expect(parseSmb1Header(qResp ?? new Uint8Array(0))?.status).toBe(NTSTATUS.SUCCESS);
    }

    const clWords = new Uint8Array(6);
    new DataView(clWords.buffer).setUint16(0, fid, true);
    await srv.handleMessage(
      buildSmb1Packet(
        encodeSmb1Header({
          command: SMB1_CMD.CLOSE,
          flags2: SMB1_FLAGS2.NT_STATUS,
          uid,
          tid,
          mid: 10,
        }),
        clWords,
        new Uint8Array(0),
      ),
    );
    expect(dec.decode(files.get("/Home/Shared/Echo.txt")?._bytes)).toBe("hello xp\r\n");
    await srv.close();
  });
});
