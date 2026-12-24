// Unified SMB client supporting SMB 2.0.2–3.1.1 (Direct TCP :445) with
// automatic fallback to SMB1 / CIFS (Direct TCP :445 or NetBIOS Session :139)
// for classic Windows 95/98/ME/NT4/2000/XP guests.
//
// Reuses wire codecs from smb2.ts, smb1.ts, ntlm.ts, rpc.ts, netbios.ts, and
// crypto.ts, enforcing strict hostile-server bounds (frame size cap, per-call
// timeout, pagination cap) and never logging credentials or hashes.

import { YoreError } from "../../../std/errors.ts";
import type { OpenedFile } from "../../neighbors/internal/replace.ts";
import {
  concatBytes,
  constantTimeEqual,
  encodeOem,
  encodeUtf16Le,
  FILE_ATTR,
  NTSTATUS,
  SMB2_DIALECT,
  u8,
  unixMsToFiletime,
} from "./types.ts";
import {
  buildNtlmAuthenticate,
  buildNtlmNegotiate,
  encodeSpnegoNegTokenInit,
  encodeSpnegoNegTokenResp,
  parseNtlmMessage,
  unwrapSpnegoOrRawNtlm,
} from "./ntlm.ts";
import {
  encodeDirectTcpFrame,
  encodeNbtSessionPacket,
  encodeNbtSessionRequest,
  NBT_SESSION_TYPE,
  SmbStreamFramer,
} from "./netbios.ts";
import {
  buildNetrShareEnumRequest,
  buildRapNetShareEnumRequest,
  buildSrvsvcBind,
  parseNetrShareEnumResponse,
  parseRapNetShareEnumResponse,
  type RpcShareInfo,
} from "./rpc.ts";
import {
  ACCESS_MASK,
  CREATE_DISP,
  CREATE_OPT,
  SmbStatusError,
  type SmbFileStat,
} from "./shares.ts";
import {
  buildSmb2CloseRequest,
  buildSmb2CreateRequest,
  buildSmb2FlushRequest,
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
  FILE_INFO_CLASS,
  FSCTL,
  negotiateInfoAnswered,
  negotiateInfoAsked,
  parseDirectoryEntries,
  parseSmb2CreateResponse,
  parseSmb2Header,
  parseSmb2IoctlResponse,
  parseSmb2NegotiateResponse,
  parseSmb2QueryDirResponse,
  parseSmb2ReadResponse,
  parseSmb2SessionSetupResponse,
  parseSmb2TreeConnectResponse,
  parseSmb2WriteResponse,
  FS_INFO_CLASS,
  parseFsFullSizeInfo,
  parseSmb2QueryInfoResponse,
  SMB2_INFO_TYPE,
  SMB2_SECURITY_MODE,
  SMB2_SESSION_FLAG,
  SMB2_SHAREFLAG,
  type Smb2FileId,
} from "./smb2.ts";
import { isSignedWith, Smb2Link, somebodyElse, type SmbSecrets } from "./smb2-link.ts";
import { PREAUTH_START, preauthNext, SMB3_CIPHER_AES128_GCM, smb3Keys } from "./smb3-keys.ts";
import {
  buildSmb1ExtSessionSetupRequest,
  buildSmb1NegotiateRequest,
  buildSmb1Packet,
  buildSmb1SessionSetupRequest,
  buildSmb1Trans2Request,
  buildSmb1TransactionRequest,
  buildSmb1TreeConnectRequest,
  encodeSmb1Header,
  parseSmb1ExtSessionSetupResponse,
  parseSmb1FindEntries,
  parseSmb1Header,
  parseSmb1TransResponse,
  SMB1_CAP,
  SMB1_CMD,
  SMB1_FIND_INFO,
  SMB1_FLAGS,
  SMB1_FLAGS2,
  SMB1_HEADER_SIZE,
  TRANS2_SUB,
  TRANS_NMPIPE_SUB,
} from "./smb1.ts";

/** Minimal full-duplex TCP byte stream (matches vnet's HostSocket). */
export interface SmbByteStream {
  onData: ((bytes: Uint8Array) => void) | null;
  onClose: ((hadError: boolean) => void) | null;
  send(bytes: Uint8Array): void;
  close(): void;
}

export interface SmbCredentials {
  readonly kind: "guest" | "user";
  readonly user?: string;
  readonly password?: string;
  readonly domain?: string;
}

export interface SmbConnectOptions {
  readonly host: string;
  readonly serverName: string;
  readonly credentials: SmbCredentials;
  readonly connectTcp: (host: string, port: number) => Promise<SmbByteStream>;
  readonly timeoutMs?: number;
  readonly forceDialect?: "smb2" | "smb1";
  /** For a network that others are on, too: what goes to and fro is signed, or
   *  sealed for a server that wants that, and one that lets a user in as a guest
   *  did not know them. */
  readonly isStrict?: boolean;
}

export interface SmbOpenWays {
  readonly read: boolean;
  readonly write: boolean;
  /** Makes it: "new" refuses one that is there, "any" opens that. */
  readonly create?: "new" | "any";
}

/** A file kept open. Several calls may run at once. */
export interface SmbOpenFile {
  /** As it was when it was opened. */
  readonly stat: SmbFileStat;
  /** Fewer than `count` only at the end. */
  read(at: number, count: number): Promise<Uint8Array>;
  write(at: number, bytes: Uint8Array): Promise<void>;
  resize(length: number): Promise<void>;
  setModified(at: number): Promise<void>;
  /** Has the server put it on its disk. */
  flush(): Promise<void>;
  close(): Promise<void>;
}

export interface SmbShareClient {
  readonly shareName: string;
  listDir(relPath: string): Promise<readonly SmbFileStat[]>;
  stat(relPath: string): Promise<SmbFileStat | null>;
  /** The length of a file as the server gives it when the file is opened, or
   *  null for none: what a copy is held to. A listing may have an older one. */
  sizeOf(relPath: string): Promise<number | null>;
  readRange(relPath: string, offset: number, length: number): Promise<Uint8Array>;
  readAll(relPath: string): Promise<Uint8Array>;
  /** Opens a file for writing: one that is there, or a new one, which must not
   *  be there. `mtimeMs` is the date it gets when it is closed. */
  openWriter(
    relPath: string,
    how: "there" | "new",
    opts?: { readonly mtimeMs?: number },
  ): Promise<OpenedFile>;
  mkdir(relPath: string): Promise<void>;
  rename(fromRel: string, toRel: string, replaceIfExists?: boolean): Promise<void>;
  /** Whether `rename` can put a file at the place of another, in one step. SMB1
   *  cannot. */
  readonly oneStepReplace: boolean;
  /** A rename that takes no other file's place, to a name whose letters are
   *  plain or those of a name this server gave: it gets them as it gave them. */
  renameBack(fromRel: string, toRel: string): Promise<void>;
  remove(relPath: string, isDir?: boolean): Promise<void>;
  /** Only over SMB2, as are the next two. */
  openFile?(relPath: string, ways: SmbOpenWays): Promise<SmbOpenFile>;
  setModified?(relPath: string, at: number): Promise<void>;
  /** In bytes. */
  space?(): Promise<{ readonly total: number; readonly free: number }>;
  disconnect(): Promise<void>;
}

export interface SmbClientSession {
  readonly dialect: "smb2" | "smb1";
  readonly port: number;
  readonly host: string;
  readonly serverName: string;
  listShares(): Promise<readonly RpcShareInfo[]>;
  connectShare(shareName: string, sharePassword?: string): Promise<SmbShareClient>;
  /** Whether the connection has ended. */
  isOver?(): boolean;
  close(): Promise<void>;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_FRAME_BYTES = 1024 * 1024;
const MAX_DIR_PAGES = 1024;
/** How a search that found nothing answers. Windows 95, 98 and ME say it with a
 *  DOS error (its class in the low byte, its code in the high word). */
const NOTHING_THERE = new Set<number>([
  NTSTATUS.NO_SUCH_FILE,
  NTSTATUS.NO_MORE_FILES,
  NTSTATUS.OBJECT_NAME_NOT_FOUND,
  0x00020001, // ERRDOS, ERRbadfile
  0x00120001, // ERRDOS, ERRnofiles
]);

/** How a read at the end of a file answers over SMB1. */
const THE_END = new Set<number>([
  NTSTATUS.END_OF_FILE,
  0x00260001, // ERRDOS, ERRhandleEOF
]);

/** Whether every letter of a name fits a byte. */
const fitsBytes = (name: string) => name.split("").every((char) => char.charCodeAt(0) < 256);

/** Letters that every old character set has in the same place. */
const isPlain = (name: string) => name.split("").every((char) => char.charCodeAt(0) < 128);

const refuseName = (name: string): never => {
  throw new YoreError(`That computer cannot have a file named “${name}”`, "EINVAL");
};

/** What one readRange gives at most. */
const MAX_READ_BYTES = 64 * 1024 * 1024;

/** The largest file held in memory whole. */
const MAX_WHOLE_BYTES = 1024 * 1024 * 1024;

/** A whole file, in pieces of at most `MAX_READ_BYTES`. As long as the server
 *  says it is, or an error: never part of one. */
export async function readWhole(
  share: Pick<SmbShareClient, "sizeOf" | "readRange">,
  relPath: string,
): Promise<Uint8Array[]> {
  const size = await share.sizeOf(relPath);
  if (size === null) throw new YoreError(`No such file: ${relPath}`, "ENOENT");
  // The size is the server's word, so it is looked at before anything is read.
  if (!Number.isSafeInteger(size) || size < 0)
    throw new YoreError(`The server states no usable size for ${relPath}`, "EIO");
  if (size > MAX_WHOLE_BYTES)
    throw new YoreError(`${relPath} is too large to copy this way (over 1 GB)`, "EFBIG");
  const pieces: Uint8Array[] = [];
  let got = 0;
  while (got < size) {
    const piece = await share.readRange(relPath, got, Math.min(size - got, MAX_READ_BYTES));
    if (piece.length === 0) break;
    pieces.push(piece);
    got += piece.length;
    if (got > size) break; // more than was asked for
  }
  if (got !== size)
    throw new YoreError(
      `Only ${String(got)} of ${String(size)} bytes of ${relPath} could be read`,
      "EIO",
    );
  return pieces;
}

/** Framed request/response transport over a single TCP stream (:445 or :139). */
class FramedRpcTransport {
  readonly #stream: SmbByteStream;
  readonly #directTcp: boolean;
  readonly #framer: SmbStreamFramer;
  readonly #timeoutMs: number;
  readonly #inbox: { readonly type: number; readonly payload: Uint8Array }[] = [];
  readonly #waiters: Array<{
    resolve: (f: { readonly type: number; readonly payload: Uint8Array }) => void;
    reject: (err: unknown) => void;
  }> = [];
  #closed = false;

  constructor(stream: SmbByteStream, directTcp: boolean, timeoutMs: number) {
    this.#stream = stream;
    this.#directTcp = directTcp;
    this.#timeoutMs = timeoutMs;
    this.#framer = new SmbStreamFramer({ directTcp, maxBytes: MAX_FRAME_BYTES });

    stream.onData = (chunk) => {
      let frames;
      try {
        frames = this.#framer.push(chunk);
      } catch (err) {
        this.#failAll(err);
        this.close();
        return;
      }
      for (const f of frames) {
        if (!this.#directTcp && f.type === NBT_SESSION_TYPE.KEEP_ALIVE) continue;
        const waiter = this.#waiters.shift();
        if (waiter) waiter.resolve(f);
        else this.#inbox.push(f);
      }
    };
    stream.onClose = () => {
      this.#failAll(new SmbStatusError(NTSTATUS.NETWORK_NAME_DELETED, "SMB connection closed"));
    };
  }

  #failAll(err: unknown): void {
    this.#closed = true;
    while (this.#waiters.length > 0) {
      this.#waiters.shift()?.reject(err);
    }
  }

  sendRaw(bytes: Uint8Array): void {
    if (this.#closed) throw new SmbStatusError(NTSTATUS.NETWORK_NAME_DELETED, "connection closed");
    this.#stream.send(bytes);
  }

  sendSmb(payload: Uint8Array): void {
    this.sendRaw(
      this.#directTcp
        ? encodeDirectTcpFrame(payload)
        : encodeNbtSessionPacket(NBT_SESSION_TYPE.MESSAGE, payload),
    );
  }

  nextFrame(): Promise<{ readonly type: number; readonly payload: Uint8Array }> {
    const queued = this.#inbox.shift();
    if (queued) return Promise.resolve(queued);
    if (this.#closed) {
      return Promise.reject(new SmbStatusError(NTSTATUS.NETWORK_NAME_DELETED, "connection closed"));
    }
    return new Promise((resolve, reject) => {
      let done = false;
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        const idx = this.#waiters.indexOf(entry);
        if (idx >= 0) this.#waiters.splice(idx, 1);
        reject(new SmbStatusError(NTSTATUS.CANCELLED, "SMB request timed out"));
      }, this.#timeoutMs);
      const entry = {
        resolve: (f: { readonly type: number; readonly payload: Uint8Array }) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolve(f);
        },
        reject: (err: unknown) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          reject(err instanceof Error ? err : new Error(String(err)));
        },
      };
      this.#waiters.push(entry);
    });
  }

  async roundTrip(payload: Uint8Array): Promise<Uint8Array> {
    this.sendSmb(payload);
    const frame = await this.nextFrame();
    return frame.payload;
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#stream.onData = null;
    this.#stream.onClose = null;
    this.#stream.close();
  }
}

/**
 * Connect to an SMB server, automatically trying SMB 2.0.2–3.1.1 over TCP :445
 * and falling back to SMB1 over TCP :445 or NetBIOS Session :139.
 */
export async function connectSmbClient(opts: SmbConnectOptions): Promise<SmbClientSession> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  if (opts.forceDialect !== "smb1") {
    try {
      const stream = await opts.connectTcp(opts.host, 445);
      const client = await handshakeSmb2(stream, opts, timeoutMs);
      return client;
    } catch (err) {
      if (opts.forceDialect === "smb2") throw err;
      // Do not fall back to SMB1 on an explicit authentication rejection!
      if (err instanceof SmbStatusError && err.status === NTSTATUS.LOGON_FAILURE) throw err;
    }
  }

  // SMB1 fallback: try TCP :445 first, then NetBIOS Session :139.
  try {
    const stream445 = await opts.connectTcp(opts.host, 445);
    return await handshakeSmb1(stream445, true, 445, opts, timeoutMs);
  } catch (err) {
    if (err instanceof SmbStatusError && err.status === NTSTATUS.LOGON_FAILURE) throw err;
  }

  const stream139 = await opts.connectTcp(opts.host, 139);
  return await handshakeSmb1(stream139, false, 139, opts, timeoutMs);
}

// ---------------------------------------------------------------------------
// SMB2/3 Client Implementation
// ---------------------------------------------------------------------------

/** The answer said yes. */
function succeeded(answer: Uint8Array, what: string): void {
  const status = parseSmb2Header(answer)?.status ?? NTSTATUS.INVALID_SMB;
  if (status !== NTSTATUS.SUCCESS) throw new SmbStatusError(status, what);
}

/** FileBasicInformation that changes one time: 0 leaves the others. */
function modifiedInfo(at: number): Uint8Array {
  const basic = new Uint8Array(40);
  new DataView(basic.buffer).setBigUint64(16, unixMsToFiletime(at), true);
  return basic;
}

const encryptedOnly = (isGuest: boolean) =>
  new YoreError(
    isGuest
      ? "This server takes encrypted connections only, and those need a name and a password"
      : "This server takes encrypted connections only, in a way that Yore does not know",
    "EPROTONOSUPPORT",
  );

async function handshakeSmb2(
  stream: SmbByteStream,
  opts: SmbConnectOptions,
  timeoutMs: number,
): Promise<SmbClientSession> {
  const link = new Smb2Link(stream, timeoutMs);
  const isStrict = opts.isStrict ?? false;
  try {
    // The link gives each request its number.
    const messageId = 0n;
    const clientGuid = new Uint8Array(16);
    crypto.getRandomValues(clientGuid);

    // 1. SMB2 NEGOTIATE (3.1.1, whose messages can be sealed, only where others are on the network)
    const negResp = await link.call(
      buildSmb2NegotiateRequest({
        messageId,
        clientGuid,
        dialects: [
          SMB2_DIALECT.V202,
          SMB2_DIALECT.V210,
          SMB2_DIALECT.V300,
          SMB2_DIALECT.V302,
          ...(isStrict ? [SMB2_DIALECT.V311] : []),
        ],
        ciphers: [SMB3_CIPHER_AES128_GCM],
      }),
    );
    const negHdr = parseSmb2Header(negResp);
    if (!negHdr || negHdr.status !== NTSTATUS.SUCCESS) {
      throw new SmbStatusError(negHdr?.status ?? NTSTATUS.NOT_SUPPORTED, "SMB2 negotiate failed");
    }
    const neg = parseSmb2NegotiateResponse(negResp);
    const [asked] = link.beginning;
    if (!neg || !asked)
      throw new SmbStatusError(NTSTATUS.INVALID_SMB, "bad SMB2 negotiate response");
    const dialect = neg.dialectRevision;
    let secrets: SmbSecrets | null = null;
    let isSealed = false;
    const maxRead = Math.max(4096, Math.min(neg.maxReadSize, 65536));
    const maxWrite = Math.max(4096, Math.min(neg.maxWriteSize, 65536));
    const signingRequired =
      isStrict || (neg.securityMode & SMB2_SECURITY_MODE.SIGNING_REQUIRED) !== 0;

    // 2. SESSION_SETUP leg 1 (SPNEGO NTLMSSP Type 1)
    const ss1Resp = await link.call(
      buildSmb2SessionSetupRequest({
        messageId,
        sessionId: 0n,
        securityBuffer: encodeSpnegoNegTokenInit(buildNtlmNegotiate()),
        signingRequired,
      }),
    );
    const ss1Hdr = parseSmb2Header(ss1Resp);
    if (
      !ss1Hdr ||
      (ss1Hdr.status !== NTSTATUS.MORE_PROCESSING_REQUIRED && ss1Hdr.status !== NTSTATUS.SUCCESS)
    ) {
      throw new SmbStatusError(
        ss1Hdr?.status ?? NTSTATUS.LOGON_FAILURE,
        "SMB2 session setup 1 failed",
      );
    }
    const sessionId = ss1Hdr.sessionId;
    if (isStrict && ss1Hdr.status === NTSTATUS.SUCCESS && opts.credentials.kind === "user")
      throw new SmbStatusError(NTSTATUS.LOGON_FAILURE, "let in without being asked who it is");
    if (ss1Hdr.status === NTSTATUS.MORE_PROCESSING_REQUIRED) {
      const ss1Body = parseSmb2SessionSetupResponse(ss1Resp);
      const unwrapped = unwrapSpnegoOrRawNtlm(ss1Body?.securityBuffer ?? new Uint8Array(0));
      const ch = unwrapped.ntlm ? parseNtlmMessage(unwrapped.ntlm) : null;
      if (!ch || ch.type !== 2) {
        throw new SmbStatusError(NTSTATUS.LOGON_FAILURE, "missing NTLM challenge");
      }

      const clientChallenge = new Uint8Array(8);
      const randomSessionKey = new Uint8Array(16);
      crypto.getRandomValues(clientChallenge);
      crypto.getRandomValues(randomSessionKey);

      const isGuest = opts.credentials.kind === "guest";
      const { message: type3, exportedSessionKey } = buildNtlmAuthenticate({
        challenge: ch,
        user: isGuest ? "" : (opts.credentials.user ?? ""),
        password: isGuest ? "" : (opts.credentials.password ?? ""),
        domain: isGuest ? "" : (opts.credentials.domain ?? ""),
        workstation: "YORE",
        clientChallenge,
        randomSessionKey,
        time: unixMsToFiletime(Date.now()),
      });

      const outToken = unwrapped.wrappedInSpnego
        ? encodeSpnegoNegTokenResp({ responseToken: type3 })
        : type3;
      const ss2Resp = await link.call(
        buildSmb2SessionSetupRequest({
          messageId,
          sessionId,
          securityBuffer: outToken,
          signingRequired,
        }),
      );
      const ss2Hdr = parseSmb2Header(ss2Resp);
      if (!ss2Hdr || ss2Hdr.status !== NTSTATUS.SUCCESS) {
        throw new SmbStatusError(
          ss2Hdr?.status ?? NTSTATUS.LOGON_FAILURE,
          "SMB2 authentication failed",
        );
      }
      const ss2Body = parseSmb2SessionSetupResponse(ss2Resp);
      const sFlags = ss2Body?.sessionFlags ?? 0;
      const guestOrNull = (sFlags & (SMB2_SESSION_FLAG.IS_GUEST | SMB2_SESSION_FLAG.IS_NULL)) !== 0;
      // A server that knows no such user may let anybody in as a guest.
      if (isStrict && guestOrNull && !isGuest)
        throw new SmbStatusError(NTSTATUS.LOGON_FAILURE, "only let in as a guest");
      const isKnown = !guestOrNull && !isGuest;
      if (signingRequired && isKnown) {
        // (Over all but the last answer.)
        let preauth = PREAUTH_START;
        for (const message of link.beginning.slice(0, -1))
          preauth = await preauthNext(preauth, message);
        const keys = await smb3Keys(dialect, exportedSessionKey, preauth);
        secrets = { dialect, sessionId, keys };
        // From 3.1.1 on this proves that nobody changed how it began.
        if (dialect >= SMB2_DIALECT.V311 && !(await isSignedWith(secrets, ss2Resp)))
          throw somebodyElse();
      }
      isSealed = (sFlags & SMB2_SESSION_FLAG.ENCRYPT_DATA) !== 0;
    }
    link.secure(secrets);
    const seal = () => {
      if (!secrets) throw encryptedOnly(true);
      if (!neg.ciphers.includes(SMB3_CIPHER_AES128_GCM)) throw encryptedOnly(false);
      link.seal();
    };
    if (isSealed) seal();

    const sendSigned = (req: Uint8Array): Promise<Uint8Array> => link.call(req);

    /** Before 3.1.1 the keys say nothing of how it began, and somebody between
     *  could have made both sides speak an older version, in which nothing is
     *  sealed. So the server is asked again, signed ([MS-SMB2] §3.2.5.5). It
     *  needs a tree, but is of the whole session. */
    const confirmNow = async (treeId: number): Promise<void> => {
      if (!secrets || dialect >= SMB2_DIALECT.V311) return;
      const end = (error: YoreError) => {
        link.close(error);
        return error;
      };
      const unconfirmed = (cause?: unknown) =>
        end(
          new YoreError("The server did not confirm how the connection began", "ENOTCONN", {
            cause,
          }),
        );
      const answer = await sendSigned(
        buildSmb2IoctlRequest({
          messageId,
          sessionId,
          treeId,
          fileId: COMPOUND_FILE_ID,
          ctlCode: FSCTL.VALIDATE_NEGOTIATE_INFO,
          input: negotiateInfoAsked(asked),
          maxOutputResponse: 24,
        }),
      ).catch((error: unknown) => {
        throw error instanceof YoreError ? error : unconfirmed(error);
      });
      const status = parseSmb2Header(answer)?.status;
      // (Its signature says that it is the server that is too old to know it.)
      if (
        status === NTSTATUS.NOT_SUPPORTED ||
        status === NTSTATUS.INVALID_DEVICE_REQUEST ||
        status === NTSTATUS.FILE_CLOSED
      )
        return;
      if (status === NTSTATUS.ACCESS_DENIED) throw end(somebodyElse());
      if (status !== NTSTATUS.SUCCESS)
        throw unconfirmed(
          new SmbStatusError(status ?? 0, `it answered 0x${(status ?? 0).toString(16)}`),
        );
      const again = parseSmb2IoctlResponse(answer);
      if (!again || !constantTimeEqual(again, negotiateInfoAnswered(negResp)))
        throw end(somebodyElse());
    };
    let confirmed: Promise<void> | null = null;
    const confirmBeginning = (treeId: number) => (confirmed ??= confirmNow(treeId));

    return {
      dialect: "smb2",
      port: 445,
      host: opts.host,
      serverName: opts.serverName,
      isOver: () => link.isOver,
      async listShares() {
        const tcResp = await sendSigned(
          buildSmb2TreeConnectRequest({
            messageId,
            sessionId,
            uncPath: `\\\\${opts.host}\\IPC$`,
          }),
        );
        const tcHdr = parseSmb2Header(tcResp);
        if (!tcHdr || tcHdr.status !== NTSTATUS.SUCCESS) {
          throw new SmbStatusError(
            tcHdr?.status ?? NTSTATUS.BAD_NETWORK_NAME,
            "IPC$ connect failed",
          );
        }
        const treeId = tcHdr.treeId;
        await confirmBeginning(treeId);
        try {
          const openResp = await sendSigned(
            buildSmb2CreateRequest({
              messageId,
              sessionId,
              treeId,
              name: "srvsvc",
              desiredAccess: ACCESS_MASK.FILE_READ_DATA | ACCESS_MASK.FILE_WRITE_DATA,
              createDisposition: CREATE_DISP.OPEN,
            }),
          );
          const openHdr = parseSmb2Header(openResp);
          const opened = parseSmb2CreateResponse(openResp);
          if (!openHdr || openHdr.status !== NTSTATUS.SUCCESS || !opened) {
            throw new SmbStatusError(
              openHdr?.status ?? NTSTATUS.ACCESS_DENIED,
              "open srvsvc failed",
            );
          }
          try {
            const bindResp = await sendSigned(
              buildSmb2IoctlRequest({
                messageId,
                sessionId,
                treeId,
                fileId: opened.fileId,
                ctlCode: FSCTL.PIPE_TRANSCEIVE,
                input: buildSrvsvcBind(1),
              }),
            );
            const bindHdr = parseSmb2Header(bindResp);
            if (!bindHdr || bindHdr.status !== NTSTATUS.SUCCESS) {
              throw new SmbStatusError(
                bindHdr?.status ?? NTSTATUS.UNSUCCESSFUL,
                "srvsvc bind failed",
              );
            }
            const enumResp = await sendSigned(
              buildSmb2IoctlRequest({
                messageId,
                sessionId,
                treeId,
                fileId: opened.fileId,
                ctlCode: FSCTL.PIPE_TRANSCEIVE,
                input: buildNetrShareEnumRequest(`\\\\${opts.serverName || opts.host}`, 2),
              }),
            );
            const enumHdr = parseSmb2Header(enumResp);
            if (!enumHdr || enumHdr.status !== NTSTATUS.SUCCESS) {
              throw new SmbStatusError(
                enumHdr?.status ?? NTSTATUS.UNSUCCESSFUL,
                "NetrShareEnum failed",
              );
            }
            const out = parseSmb2IoctlResponse(enumResp) ?? new Uint8Array(0);
            return parseNetrShareEnumResponse(out) ?? [];
          } finally {
            await sendSigned(
              buildSmb2CloseRequest({
                messageId,
                sessionId,
                treeId,
                fileId: opened.fileId,
              }),
            ).catch(() => {});
          }
        } finally {
          await sendSigned(buildSmb2TreeDisconnectRequest({ messageId, sessionId, treeId })).catch(
            () => {},
          );
        }
      },

      async connectShare(shareName: string): Promise<SmbShareClient> {
        const tcResp = await sendSigned(
          buildSmb2TreeConnectRequest({
            messageId,
            sessionId,
            uncPath: `\\\\${opts.host}\\${shareName}`,
          }),
        );
        const tcHdr = parseSmb2Header(tcResp);
        if (!tcHdr || tcHdr.status !== NTSTATUS.SUCCESS || !parseSmb2TreeConnectResponse(tcResp)) {
          throw new SmbStatusError(
            tcHdr?.status ?? NTSTATUS.BAD_NETWORK_NAME,
            `connect ${shareName} failed`,
          );
        }
        const treeId = tcHdr.treeId;
        const { shareFlags = 0 } = parseSmb2TreeConnectResponse(tcResp) ?? {};
        // (All of the session from now on, which is no harm.)
        if ((shareFlags & SMB2_SHAREFLAG.ENCRYPT_DATA) !== 0) seal();
        await confirmBeginning(treeId);

        const openPath = async (
          relPath: string,
          desiredAccess: number,
          createDisposition: number,
          createOptions = 0,
        ): Promise<{ readonly fileId: Smb2FileId; readonly stat: SmbFileStat }> => {
          const clean = relPath.replace(/^[/\\]+/, "").replace(/\//g, "\\");
          const resp = await sendSigned(
            buildSmb2CreateRequest({
              messageId,
              sessionId,
              treeId,
              name: clean,
              desiredAccess,
              createDisposition,
              createOptions,
            }),
          );
          const hdr = parseSmb2Header(resp);
          const parsed = parseSmb2CreateResponse(resp);
          if (!hdr || hdr.status !== NTSTATUS.SUCCESS || !parsed) {
            throw new SmbStatusError(
              hdr?.status ?? NTSTATUS.OBJECT_NAME_NOT_FOUND,
              `open ${clean} failed`,
            );
          }
          const leaf = clean.split("\\").pop() ?? "";
          return {
            fileId: parsed.fileId,
            stat: {
              name: leaf,
              isDir: (parsed.fileAttributes & FILE_ATTR.DIRECTORY) !== 0,
              size: parsed.endOfFile,
              allocationSize: parsed.allocationSize,
              attributes: parsed.fileAttributes,
              createdMs: parsed.createdMs,
              modifiedMs: parsed.modifiedMs,
              indexNumber: parsed.fileId.persistent,
            },
          };
        };

        /** A server may say only now that what was written has no room. */
        const closeWritten = async (fileId: Smb2FileId) => {
          const resp = await sendSigned(
            buildSmb2CloseRequest({ messageId, sessionId, treeId, fileId }),
          );
          const status = parseSmb2Header(resp)?.status ?? NTSTATUS.ACCESS_DENIED;
          if (status !== NTSTATUS.SUCCESS) throw new SmbStatusError(status, "SMB2 close failed");
        };

        const closeFid = async (fileId: Smb2FileId) => {
          await sendSigned(buildSmb2CloseRequest({ messageId, sessionId, treeId, fileId })).catch(
            () => {},
          );
        };

        const setInfo = async (fileId: Smb2FileId, infoClass: number, buffer: Uint8Array) => {
          succeeded(
            await sendSigned(
              buildSmb2SetInfoRequest({
                messageId,
                sessionId,
                treeId,
                fileId,
                infoType: SMB2_INFO_TYPE.FILE,
                infoClass,
                buffer,
              }),
            ),
            "SMB2 set info failed",
          );
        };

        const openFile = async (
          relPath: string,
          { read, write, create }: SmbOpenWays,
        ): Promise<SmbOpenFile> => {
          const { fileId, stat } = await openPath(
            relPath,
            ACCESS_MASK.FILE_READ_ATTRIBUTES |
              (read ? ACCESS_MASK.FILE_READ_DATA : 0) |
              (write
                ? ACCESS_MASK.FILE_WRITE_DATA |
                  ACCESS_MASK.FILE_APPEND_DATA |
                  ACCESS_MASK.FILE_WRITE_ATTRIBUTES
                : 0),
            create === "new"
              ? CREATE_DISP.CREATE
              : create === "any"
                ? CREATE_DISP.OPEN_IF
                : CREATE_DISP.OPEN,
            CREATE_OPT.NON_DIRECTORY_FILE,
          );
          const readPart = async (at: number, count: number) => {
            const resp = await sendSigned(
              buildSmb2ReadRequest({
                messageId,
                sessionId,
                treeId,
                fileId,
                offset: BigInt(at),
                length: count,
              }),
            );
            if (parseSmb2Header(resp)?.status === NTSTATUS.END_OF_FILE) return new Uint8Array(0);
            succeeded(resp, "SMB2 read failed");
            const data = parseSmb2ReadResponse(resp);
            if (!data || data.length > count)
              throw new SmbStatusError(NTSTATUS.INVALID_SMB, "bad SMB2 read response");
            return data;
          };
          return {
            stat,
            async read(at, count) {
              const parts: Promise<Uint8Array>[] = [];
              for (let from = 0; from < count; from += maxRead)
                parts.push(readPart(at + from, Math.min(maxRead, count - from)));
              const whole: Uint8Array[] = [];
              for (const [i, part] of (await Promise.all(parts)).entries()) {
                whole.push(part);
                // What comes after a short one is not next to it.
                if (part.length < Math.min(maxRead, count - i * maxRead)) break;
              }
              return concatBytes(...whole);
            },
            async write(at, bytes) {
              let done = 0;
              while (done < bytes.length) {
                const data = bytes.subarray(done, done + maxWrite);
                const resp = await sendSigned(
                  buildSmb2WriteRequest({
                    messageId,
                    sessionId,
                    treeId,
                    fileId,
                    offset: BigInt(at + done),
                    data,
                  }),
                );
                succeeded(resp, "SMB2 write failed");
                const taken = parseSmb2WriteResponse(resp) ?? 0;
                if (taken <= 0 || taken > data.length)
                  throw new YoreError("The server stopped taking the file", "EIO");
                done += taken;
              }
            },
            async resize(length) {
              const buffer = new Uint8Array(8);
              new DataView(buffer.buffer).setBigUint64(0, BigInt(length), true);
              await setInfo(fileId, FILE_INFO_CLASS.END_OF_FILE, buffer);
            },
            setModified: (at) => setInfo(fileId, FILE_INFO_CLASS.BASIC, modifiedInfo(at)),
            async flush() {
              succeeded(
                await sendSigned(buildSmb2FlushRequest({ messageId, sessionId, treeId, fileId })),
                "SMB2 flush failed",
              );
            },
            close: () => closeWritten(fileId),
          };
        };

        const readRange = async (
          relPath: string,
          offset: number,
          length: number,
        ): Promise<Uint8Array> => {
          const { fileId } = await openPath(
            relPath,
            ACCESS_MASK.FILE_READ_DATA,
            CREATE_DISP.OPEN,
            CREATE_OPT.NON_DIRECTORY_FILE,
          );
          try {
            const chunks: Uint8Array[] = [];
            let pos = offset;
            let rem = Math.min(length, MAX_READ_BYTES);
            while (rem > 0) {
              const take = Math.min(rem, maxRead);
              const resp = await sendSigned(
                buildSmb2ReadRequest({
                  messageId,
                  sessionId,
                  treeId,
                  fileId,
                  offset: BigInt(pos),
                  length: take,
                }),
              );
              const hdr = parseSmb2Header(resp);
              if (hdr?.status === NTSTATUS.END_OF_FILE) break;
              // Anything else that brings no bytes is no end: whoever took it
              // for one would believe that it has the whole file.
              if (hdr?.status !== NTSTATUS.SUCCESS)
                throw new SmbStatusError(hdr?.status ?? NTSTATUS.INVALID_SMB, "SMB2 read failed");
              const data = parseSmb2ReadResponse(resp);
              if (!data || data.length > take)
                throw new SmbStatusError(NTSTATUS.INVALID_SMB, "bad SMB2 read response");
              if (data.length === 0) break;
              chunks.push(data);
              pos += data.length;
              rem -= data.length;
            }
            return concatBytes(...chunks);
          } finally {
            await closeFid(fileId);
          }
        };

        const rename = async (fromRel: string, toRel: string, replaceIfExists = true) => {
          const { fileId } = await openPath(
            fromRel,
            ACCESS_MASK.DELETE | ACCESS_MASK.FILE_READ_ATTRIBUTES,
            CREATE_DISP.OPEN,
            0,
          );
          try {
            const target = toRel.replace(/^[/\\]+/, "").replace(/\//g, "\\");
            const targetBytes = encodeUtf16Le(target);
            const buf = new Uint8Array(Math.max(24, 20 + targetBytes.length));
            buf[0] = replaceIfExists ? 1 : 0;
            new DataView(buf.buffer).setUint32(16, targetBytes.length, true);
            buf.set(targetBytes, 20);
            const resp = await sendSigned(
              buildSmb2SetInfoRequest({
                messageId,
                sessionId,
                treeId,
                fileId,
                infoType: SMB2_INFO_TYPE.FILE,
                infoClass: FILE_INFO_CLASS.RENAME,
                buffer: buf,
              }),
            );
            const hdr = parseSmb2Header(resp);
            if (!hdr || hdr.status !== NTSTATUS.SUCCESS) {
              throw new SmbStatusError(hdr?.status ?? NTSTATUS.ACCESS_DENIED, "SMB2 rename failed");
            }
          } finally {
            await closeFid(fileId);
          }
        };

        return {
          shareName,
          async listDir(relPath: string) {
            const { fileId } = await openPath(
              relPath,
              ACCESS_MASK.FILE_READ_DATA,
              CREATE_DISP.OPEN,
              CREATE_OPT.DIRECTORY_FILE,
            );
            try {
              const all: SmbFileStat[] = [];
              // All of it, or an error: a part would look like the whole.
              for (let page = 0; ; page++) {
                if (page === MAX_DIR_PAGES)
                  throw new YoreError(`Too many files in ${relPath || "the share"}`, "EOVERFLOW");
                const resp = await sendSigned(
                  buildSmb2QueryDirRequest({
                    messageId,
                    sessionId,
                    treeId,
                    fileId,
                    infoClass: FILE_INFO_CLASS.ID_BOTH_DIRECTORY,
                    pattern: "*",
                  }),
                );
                const hdr = parseSmb2Header(resp);
                if (!hdr) break;
                if (hdr.status === NTSTATUS.NO_MORE_FILES || hdr.status === NTSTATUS.NO_SUCH_FILE)
                  break;
                if (hdr.status !== NTSTATUS.SUCCESS) {
                  throw new SmbStatusError(hdr.status, "query directory failed");
                }
                const buf = parseSmb2QueryDirResponse(resp);
                if (!buf || buf.length === 0) break;
                const batch = parseDirectoryEntries(FILE_INFO_CLASS.ID_BOTH_DIRECTORY, buf);
                for (const e of batch) {
                  if (e.name !== "." && e.name !== "..") all.push(e);
                }
              }
              return all;
            } finally {
              await closeFid(fileId);
            }
          },

          async stat(relPath: string) {
            try {
              const { fileId, stat } = await openPath(
                relPath,
                ACCESS_MASK.FILE_READ_ATTRIBUTES,
                CREATE_DISP.OPEN,
                0,
              );
              await closeFid(fileId);
              return stat;
            } catch (err) {
              if (
                err instanceof SmbStatusError &&
                (err.status === NTSTATUS.OBJECT_NAME_NOT_FOUND ||
                  err.status === NTSTATUS.OBJECT_PATH_NOT_FOUND)
              ) {
                return null;
              }
              throw err;
            }
          },

          // (Its stat opens the file.)
          async sizeOf(this: SmbShareClient, relPath: string) {
            return (await this.stat(relPath))?.size ?? null;
          },

          readRange,

          async readAll(this: SmbShareClient, relPath: string) {
            return concatBytes(...(await readWhole(this, relPath)));
          },

          async openWriter(relPath, how, wOpts) {
            const { fileId } = await openPath(
              relPath,
              ACCESS_MASK.GENERIC_WRITE | ACCESS_MASK.FILE_WRITE_ATTRIBUTES,
              how === "new" ? CREATE_DISP.CREATE : CREATE_DISP.OPEN,
              CREATE_OPT.NON_DIRECTORY_FILE,
            );
            return {
              async write(at, data) {
                for (let pos = 0; pos < data.length; ) {
                  const slice = data.subarray(pos, Math.min(data.length, pos + maxWrite));
                  const resp = await sendSigned(
                    buildSmb2WriteRequest({
                      messageId,
                      sessionId,
                      treeId,
                      fileId,
                      offset: BigInt(at + pos),
                      data: slice,
                    }),
                  );
                  const hdr = parseSmb2Header(resp);
                  if (!hdr || hdr.status !== NTSTATUS.SUCCESS) {
                    throw new SmbStatusError(
                      hdr?.status ?? NTSTATUS.ACCESS_DENIED,
                      "SMB2 write failed",
                    );
                  }
                  const count = parseSmb2WriteResponse(resp) ?? slice.length;
                  // (One that says it took more would leave a gap that nobody sees.)
                  if (count <= 0 || count > slice.length)
                    throw new YoreError("The server stopped taking the file", "EIO");
                  pos += count;
                }
              },
              async setLength(size) {
                const end = new Uint8Array(8);
                new DataView(end.buffer).setBigUint64(0, BigInt(size), true);
                await setInfo(fileId, FILE_INFO_CLASS.END_OF_FILE, end);
              },
              async close() {
                if (wOpts?.mtimeMs !== undefined) {
                  await setInfo(fileId, FILE_INFO_CLASS.BASIC, modifiedInfo(wOpts.mtimeMs)).catch(
                    () => {},
                  );
                }
                await closeWritten(fileId);
              },
            };
          },

          async mkdir(relPath: string) {
            const { fileId } = await openPath(
              relPath,
              ACCESS_MASK.FILE_READ_DATA | ACCESS_MASK.FILE_WRITE_DATA,
              CREATE_DISP.CREATE,
              CREATE_OPT.DIRECTORY_FILE,
            );
            await closeFid(fileId);
          },

          rename,

          oneStepReplace: true,
          renameBack: (fromRel, toRel) => rename(fromRel, toRel, false),

          async remove(relPath: string, isDir = false) {
            const { fileId } = await openPath(
              relPath,
              ACCESS_MASK.DELETE,
              CREATE_DISP.OPEN,
              isDir ? CREATE_OPT.DIRECTORY_FILE : 0,
            );
            try {
              const resp = await sendSigned(
                buildSmb2SetInfoRequest({
                  messageId,
                  sessionId,
                  treeId,
                  fileId,
                  infoType: SMB2_INFO_TYPE.FILE,
                  infoClass: FILE_INFO_CLASS.DISPOSITION,
                  buffer: Uint8Array.from([1]),
                }),
              );
              const hdr = parseSmb2Header(resp);
              if (!hdr || hdr.status !== NTSTATUS.SUCCESS) {
                throw new SmbStatusError(
                  hdr?.status ?? NTSTATUS.ACCESS_DENIED,
                  "SMB2 delete failed",
                );
              }
            } finally {
              await closeFid(fileId);
            }
          },

          openFile: (relPath, ways) => openFile(relPath, ways),

          async setModified(relPath: string, at: number) {
            const { fileId } = await openPath(
              relPath,
              ACCESS_MASK.FILE_WRITE_ATTRIBUTES,
              CREATE_DISP.OPEN,
            );
            try {
              await setInfo(fileId, FILE_INFO_CLASS.BASIC, modifiedInfo(at));
            } finally {
              await closeFid(fileId);
            }
          },

          async space() {
            const { fileId } = await openPath(
              "",
              ACCESS_MASK.FILE_READ_ATTRIBUTES,
              CREATE_DISP.OPEN,
              CREATE_OPT.DIRECTORY_FILE,
            );
            try {
              const resp = await sendSigned(
                buildSmb2QueryInfoRequest({
                  messageId,
                  sessionId,
                  treeId,
                  fileId,
                  infoType: SMB2_INFO_TYPE.FILESYSTEM,
                  infoClass: FS_INFO_CLASS.FULL_SIZE,
                }),
              );
              succeeded(resp, "SMB2 query info failed");
              const space = parseFsFullSizeInfo(
                parseSmb2QueryInfoResponse(resp) ?? new Uint8Array(0),
              );
              if (!space) throw new SmbStatusError(NTSTATUS.INVALID_SMB, "bad size information");
              return space;
            } finally {
              await closeFid(fileId);
            }
          },

          async disconnect() {
            await sendSigned(
              buildSmb2TreeDisconnectRequest({ messageId, sessionId, treeId }),
            ).catch(() => {});
          },
        };
      },

      async close() {
        await sendSigned(buildSmb2LogoffRequest({ messageId, sessionId })).catch(() => {});
        link.close();
      },
    };
  } catch (err) {
    link.close();
    throw err;
  }
}

// ---------------------------------------------------------------------------
// SMB1 / CIFS Client Implementation (Win95/98/ME/NT4/2000/XP fallback)
// ---------------------------------------------------------------------------

async function handshakeSmb1(
  stream: SmbByteStream,
  directTcp: boolean,
  port: number,
  opts: SmbConnectOptions,
  timeoutMs: number,
): Promise<SmbClientSession> {
  const transport = new FramedRpcTransport(stream, directTcp, timeoutMs);
  try {
    // On TCP :139, establish NetBIOS Session first ([RFC1002] §4.3.2).
    if (!directTcp) {
      const called = (opts.serverName || "*SMBSERVER").toUpperCase().slice(0, 15);
      transport.sendRaw(encodeNbtSessionRequest(called, "YORE"));
      const nbtResp = await transport.nextFrame();
      if (nbtResp.type !== NBT_SESSION_TYPE.POSITIVE_RESPONSE) {
        // Retry with generic "*SMBSERVER" if named NetBIOS call was rejected.
        if (called !== "*SMBSERVER") {
          transport.sendRaw(encodeNbtSessionRequest("*SMBSERVER", "YORE"));
          const retry = await transport.nextFrame();
          if (retry.type !== NBT_SESSION_TYPE.POSITIVE_RESPONSE) {
            throw new SmbStatusError(NTSTATUS.BAD_NETWORK_NAME, "NetBIOS session rejected");
          }
        } else {
          throw new SmbStatusError(NTSTATUS.BAD_NETWORK_NAME, "NetBIOS session rejected");
        }
      }
    }

    let nextMid = 1;
    const mid = () => nextMid++ & 0xffff;

    // 1. SMB_COM_NEGOTIATE ([MS-CIFS] §2.2.4.52.1 & [MS-SMB] §2.2.4.5.1):
    //    Offer LANMAN1.0 .. NT LM 0.12 with EXTENDED_SECURITY so Windows
    //    2000/XP/2003/Samba can negotiate SPNEGO/NTLMv2 while Win9x/NT4 fall
    //    back cleanly to classic SESSION_SETUP_ANDX (WordCount=13).
    const negReq = buildSmb1NegotiateRequest(["LANMAN1.0", "LM1.2X002", "NT LM 0.12"], mid());
    new DataView(negReq.buffer).setUint16(
      10,
      SMB1_FLAGS2.LONG_NAMES | SMB1_FLAGS2.EXTENDED_SECURITY | SMB1_FLAGS2.NT_STATUS,
      true,
    );
    const negResp = await transport.roundTrip(negReq);
    const negHdr = parseSmb1Header(negResp);
    if (!negHdr || negHdr.status !== NTSTATUS.SUCCESS) {
      throw new SmbStatusError(negHdr?.status ?? NTSTATUS.NOT_SUPPORTED, "SMB1 negotiate failed");
    }
    const negWc = negResp.length > 32 ? u8(negResp, 32) : 0;
    const negDv =
      negWc >= 17 && negResp.length >= 33 + 23
        ? new DataView(negResp.buffer, negResp.byteOffset + 33)
        : null;
    const serverSessionKey = negDv ? negDv.getUint32(15, true) : 0;
    const serverCaps = negDv ? negDv.getUint32(19, true) : 0;
    const useExtSec = (serverCaps & SMB1_CAP.EXTENDED_SECURITY) !== 0;

    // Names go as Unicode where the server takes them so. Windows 95, 98 and ME
    // have one byte for a letter, in a character set that they do not name: a
    // name from their listing goes back as it came, and one that they could only
    // take for another is refused.
    const unicodeNames = (serverCaps & SMB1_CAP.UNICODE) !== 0;
    const nameFlags = unicodeNames ? SMB1_FLAGS2.UNICODE : 0;
    /** A name as this server takes it, `offset` bytes into the request. */
    const nameBytes = (name: string, offset: number): Uint8Array => {
      if (unicodeNames)
        return concatBytes(new Uint8Array(offset % 2), encodeUtf16Le(name), new Uint8Array(2));
      if (!fitsBytes(name)) refuseName(name);
      return concatBytes(encodeOem(name), new Uint8Array(1));
    };
    /** The same for one file or folder: these letters would mean several, or a
     *  part of one. */
    const pathBytes = (path: string, offset: number): Uint8Array =>
      /[*?"<>|:]/.test(path) ? refuseName(path) : nameBytes(path, offset);
    /** Whether a new file or folder would get another name. */
    const getsAnotherName = (path: string) =>
      !unicodeNames && !isPlain(path.slice(path.lastIndexOf("\\") + 1));
    /** Where a request's bytes begin, behind its words. */
    const bytesAt = (words: Uint8Array) => SMB1_HEADER_SIZE + 1 + words.length + 2;

    // 2. SMB_COM_SESSION_SETUP_ANDX:
    //    [MS-SMB] Section 2.2.4.6.1 (Extended Security SPNEGO + NTLMv2) when
    //    CAP_EXTENDED_SECURITY is set by the server, or [MS-CIFS] §2.2.4.53.1
    //    (WordCount=13) for classic Win95/98/ME/NT4 servers.
    const isGuest = opts.credentials.kind === "guest";
    let uid = 0;

    const tryExtSec = async (user: string, password: string, domain: string): Promise<number> => {
      const negBlob = encodeSpnegoNegTokenInit(buildNtlmNegotiate());
      const leg1Resp = await transport.roundTrip(
        buildSmb1ExtSessionSetupRequest({
          mid: mid(),
          sessionKey: serverSessionKey,
          securityBlob: negBlob,
          unicode: false,
          unicodeNames,
        }),
      );
      const leg1 = parseSmb1ExtSessionSetupResponse(leg1Resp);
      if (
        !leg1 ||
        (leg1.hdr.status !== NTSTATUS.MORE_PROCESSING_REQUIRED &&
          leg1.hdr.status !== NTSTATUS.SUCCESS)
      ) {
        throw new SmbStatusError(
          leg1?.hdr.status ?? NTSTATUS.LOGON_FAILURE,
          "SMB1 extended session setup leg 1 failed",
        );
      }
      if (leg1.hdr.status === NTSTATUS.SUCCESS) return leg1.hdr.uid;

      const unwrapped = unwrapSpnegoOrRawNtlm(leg1.securityBlob);
      const ch = unwrapped.ntlm ? parseNtlmMessage(unwrapped.ntlm) : null;
      if (!ch || ch.type !== 2) {
        throw new SmbStatusError(NTSTATUS.LOGON_FAILURE, "SMB1 expected NTLM CHALLENGE_MESSAGE");
      }
      const clientChallenge = new Uint8Array(8);
      const randomSessionKey = new Uint8Array(16);
      crypto.getRandomValues(clientChallenge);
      crypto.getRandomValues(randomSessionKey);
      const { message: type3 } = buildNtlmAuthenticate({
        challenge: ch,
        user,
        domain,
        password,
        workstation: "YORE",
        clientChallenge,
        randomSessionKey,
        time: unixMsToFiletime(Date.now()),
      });
      const outToken = unwrapped.wrappedInSpnego
        ? encodeSpnegoNegTokenResp({ responseToken: type3 })
        : type3;
      const leg2Resp = await transport.roundTrip(
        buildSmb1ExtSessionSetupRequest({
          mid: mid(),
          uid: leg1.hdr.uid,
          sessionKey: serverSessionKey,
          securityBlob: outToken,
          unicode: false,
          unicodeNames,
        }),
      );
      const leg2 = parseSmb1ExtSessionSetupResponse(leg2Resp);
      if (!leg2 || leg2.hdr.status !== NTSTATUS.SUCCESS) {
        throw new SmbStatusError(
          leg2?.hdr.status ?? NTSTATUS.LOGON_FAILURE,
          "SMB1 extended session setup failed",
        );
      }
      return leg2.hdr.uid;
    };

    const tryClassic = async (user: string, password: string, domain: string): Promise<number> => {
      const pwBytes = password
        ? concatBytes(encodeOem(password), Uint8Array.from([0]))
        : new Uint8Array(0);
      const ssResp = await transport.roundTrip(
        buildSmb1SessionSetupRequest({
          mid: mid(),
          accountName: user,
          primaryDomain: domain,
          ansiPassword: pwBytes,
          unicode: false,
          unicodeNames,
        }),
      );
      const ssHdr = parseSmb1Header(ssResp);
      if (!ssHdr || ssHdr.status !== NTSTATUS.SUCCESS) {
        throw new SmbStatusError(
          ssHdr?.status ?? NTSTATUS.LOGON_FAILURE,
          "SMB1 session setup failed",
        );
      }
      return ssHdr.uid;
    };

    const domain = opts.credentials.domain ?? "";
    const classicDomain = opts.credentials.domain ?? "WORKGROUP";
    if (useExtSec) {
      if (isGuest) {
        // Try named "Guest" first (grants real Guest token on XP/2000/Samba),
        // then fall back to empty anonymous logon if Guest is rejected.
        try {
          uid = await tryExtSec("Guest", "", domain);
        } catch {
          uid = await tryExtSec("", "", "");
        }
      } else {
        uid = await tryExtSec(opts.credentials.user ?? "", opts.credentials.password ?? "", domain);
      }
    } else if (isGuest) {
      try {
        uid = await tryClassic("Guest", "", classicDomain);
      } catch {
        uid = await tryClassic("", "", "");
      }
    } else {
      uid = await tryClassic(
        opts.credentials.user ?? "",
        opts.credentials.password ?? "",
        classicDomain,
      );
    }
    const targetName = opts.serverName || opts.host;

    return {
      dialect: "smb1",
      port,
      host: opts.host,
      serverName: opts.serverName,
      async listShares() {
        const ipcResp = await transport.roundTrip(
          buildSmb1TreeConnectRequest({
            uid,
            mid: mid(),
            path: `\\\\${targetName}\\IPC$`,
            service: "IPC",
            unicode: false,
          }),
        );
        const ipcHdr = parseSmb1Header(ipcResp);
        if (!ipcHdr || ipcHdr.status !== NTSTATUS.SUCCESS) {
          throw new SmbStatusError(
            ipcHdr?.status ?? NTSTATUS.BAD_NETWORK_NAME,
            "SMB1 IPC$ connect failed",
          );
        }
        const tid = ipcHdr.tid;
        try {
          // 1. Prefer DCE/RPC \PIPE\srvsvc NetrShareEnum ([MS-SRVS] §3.1.4.8)
          //    for NT4/2000/XP/Samba (supports >12-char names & modern policies).
          const trySrvsvc = async (): Promise<readonly RpcShareInfo[] | null> => {
            const pipeName = concatBytes(encodeOem("\\srvsvc"), Uint8Array.from([0x00]));
            const cw = new Uint8Array(48); // WordCount = 24
            const cdv = new DataView(cw.buffer);
            cw[0] = SMB1_CMD.NO_ANDX_COMMAND;
            cdv.setUint16(5, pipeName.length - 1, true); // NameLength
            cdv.setUint32(15, ACCESS_MASK.FILE_READ_DATA | ACCESS_MASK.FILE_WRITE_DATA, true); // DesiredAccess
            cdv.setUint32(31, 0x00000003, true); // ShareAccess: R|W
            cdv.setUint32(35, CREATE_DISP.OPEN, true); // CreateDisposition
            cdv.setUint32(39, CREATE_OPT.NON_DIRECTORY_FILE, true); // CreateOptions
            const cResp = await transport.roundTrip(
              buildSmb1Packet(
                encodeSmb1Header({
                  command: SMB1_CMD.NT_CREATE_ANDX,
                  flags: SMB1_FLAGS.CASE_INSENSITIVE | SMB1_FLAGS.CANONICALIZED_PATHS,
                  flags2: SMB1_FLAGS2.LONG_NAMES | SMB1_FLAGS2.NT_STATUS,
                  uid,
                  tid,
                  mid: mid(),
                }),
                cw,
                pipeName,
              ),
            );
            const cHdr = parseSmb1Header(cResp);
            if (!cHdr || cHdr.status !== NTSTATUS.SUCCESS || cResp.length < 33 + 7) {
              return null;
            }
            const fid = new DataView(cResp.buffer, cResp.byteOffset + 33).getUint16(5, true);
            try {
              const bindResp = await transport.roundTrip(
                buildSmb1TransactionRequest({
                  uid,
                  tid,
                  mid: mid(),
                  name: "\\PIPE\\",
                  params: new Uint8Array(0),
                  data: buildSrvsvcBind(1),
                  setup: [TRANS_NMPIPE_SUB.TRANSACT, fid],
                }),
              );
              const bindHdr = parseSmb1Header(bindResp);
              if (!bindHdr || bindHdr.status !== NTSTATUS.SUCCESS) return null;

              const enumResp = await transport.roundTrip(
                buildSmb1TransactionRequest({
                  uid,
                  tid,
                  mid: mid(),
                  name: "\\PIPE\\",
                  params: new Uint8Array(0),
                  data: buildNetrShareEnumRequest(`\\\\${targetName}`, 2),
                  setup: [TRANS_NMPIPE_SUB.TRANSACT, fid],
                }),
              );
              const enumHdr = parseSmb1Header(enumResp);
              if (!enumHdr || enumHdr.status !== NTSTATUS.SUCCESS) return null;
              const enumTx = parseSmb1TransResponse(enumResp);
              if (!enumTx) return null;
              return parseNetrShareEnumResponse(enumTx.data);
            } finally {
              const closeW = new Uint8Array(6);
              new DataView(closeW.buffer).setUint16(0, fid, true);
              await transport
                .roundTrip(
                  buildSmb1Packet(
                    encodeSmb1Header({ command: SMB1_CMD.CLOSE, uid, tid, mid: mid() }),
                    closeW,
                    new Uint8Array(0),
                  ),
                )
                .catch(() => {});
            }
          };

          const rpcShares = await trySrvsvc().catch(() => null);
          if (rpcShares) return rpcShares;

          // 2. Fallback to \PIPE\LANMAN RAP NetShareEnum ([MS-RAP] §2.5.1) for Win95/98/ME.
          const rapResp = await transport.roundTrip(
            buildSmb1TransactionRequest({
              uid,
              tid,
              mid: mid(),
              name: "\\PIPE\\LANMAN",
              params: buildRapNetShareEnumRequest(8192),
            }),
          );
          const rapHdr = parseSmb1Header(rapResp);
          if (rapHdr && rapHdr.status !== NTSTATUS.SUCCESS) {
            throw new SmbStatusError(rapHdr.status, "SMB1 RAP NetShareEnum failed");
          }
          const tx = parseSmb1TransResponse(rapResp);
          if (!tx) throw new SmbStatusError(NTSTATUS.UNSUCCESSFUL, "bad RAP response");
          return parseRapNetShareEnumResponse(tx.params, tx.data) ?? [];
        } finally {
          await transport
            .roundTrip(
              buildSmb1Packet(
                encodeSmb1Header({ command: SMB1_CMD.TREE_DISCONNECT, uid, tid, mid: mid() }),
                new Uint8Array(0),
                new Uint8Array(0),
              ),
            )
            .catch(() => {});
        }
      },

      async connectShare(shareName: string, sharePassword?: string): Promise<SmbShareClient> {
        const pw = sharePassword
          ? concatBytes(encodeOem(sharePassword), Uint8Array.from([0]))
          : Uint8Array.from([0]);
        if (!unicodeNames && !fitsBytes(shareName)) refuseName(shareName);
        const tcResp = await transport.roundTrip(
          buildSmb1TreeConnectRequest({
            uid,
            mid: mid(),
            path: `\\\\${targetName}\\${shareName}`,
            password: pw,
            unicode: unicodeNames,
          }),
        );
        const tcHdr = parseSmb1Header(tcResp);
        if (!tcHdr || tcHdr.status !== NTSTATUS.SUCCESS) {
          throw new SmbStatusError(
            tcHdr?.status ?? NTSTATUS.LOGON_FAILURE,
            `SMB1 tree connect ${shareName} failed`,
          );
        }
        const tid = tcHdr.tid;

        const openFile = async (
          relPath: string,
          how: "read" | "there" | "new",
        ): Promise<{ readonly fid: number; readonly sizeLow: number }> => {
          const clean = relPath.replace(/^[/\\]+/, "").replace(/\//g, "\\");
          const w = new Uint8Array(30);
          const path = pathBytes(clean, bytesAt(w));
          if (how === "new" && getsAnotherName(clean)) refuseName(clean);
          w[0] = SMB1_CMD.NO_ANDX_COMMAND;
          const dv = new DataView(w.buffer);
          dv.setUint16(4, 1, true); // REQ_ATTRIB: without it the answer has no size
          dv.setUint16(6, how === "read" ? 0 : 2, true); // AccessMode: 0=R, 2=RW
          dv.setUint16(16, how === "new" ? 0x10 : 0x01, true); // CreateOnly or OpenExisting
          const resp = await transport.roundTrip(
            buildSmb1Packet(
              encodeSmb1Header({
                command: SMB1_CMD.OPEN_ANDX,
                flags: SMB1_FLAGS.CASE_INSENSITIVE,
                flags2: SMB1_FLAGS2.LONG_NAMES | SMB1_FLAGS2.NT_STATUS | nameFlags,
                uid,
                tid,
                mid: mid(),
              }),
              w,
              path,
            ),
          );
          const hdr = parseSmb1Header(resp);
          if (!hdr || hdr.status !== NTSTATUS.SUCCESS) {
            throw new SmbStatusError(
              hdr?.status ?? NTSTATUS.OBJECT_NAME_NOT_FOUND,
              `SMB1 open ${clean} failed`,
            );
          }
          if (resp.length < 33 + 16)
            throw new SmbStatusError(NTSTATUS.INVALID_SMB, "bad SMB1 open response");
          const about = new DataView(resp.buffer, resp.byteOffset + 33);
          return { fid: about.getUint16(4, true), sizeLow: about.getUint32(12, true) };
        };

        /** A server may say only now that what was written has no room. */
        const closeWritten = async (fid: number) => {
          const w = new Uint8Array(6);
          new DataView(w.buffer).setUint16(0, fid, true);
          const resp = await transport.roundTrip(
            buildSmb1Packet(
              encodeSmb1Header({ command: SMB1_CMD.CLOSE, uid, tid, mid: mid() }),
              w,
              new Uint8Array(0),
            ),
          );
          const status = parseSmb1Header(resp)?.status ?? NTSTATUS.ACCESS_DENIED;
          if (status !== NTSTATUS.SUCCESS) throw new SmbStatusError(status, "SMB1 close failed");
        };

        const closeFid = (fid: number) => closeWritten(fid).catch(() => {});

        const listDir = async (relPath: string, name = "*"): Promise<readonly SmbFileStat[]> => {
          const clean = relPath.replace(/^[/\\]+/, "").replace(/\//g, "\\");
          const pat = clean ? `\\${clean}\\${name}` : `\\${name}`;
          const patBytes = nameBytes(pat, 0); // the parameters begin at an even place
          const params = new Uint8Array(12 + patBytes.length);
          const dv = new DataView(params.buffer);
          dv.setUint16(0, 0x16, true); // SearchAttributes (hidden|sys|dir)
          dv.setUint16(2, 512, true);
          dv.setUint16(4, 0x0002, true); // CloseAtEos
          dv.setUint16(6, SMB1_FIND_INFO.BOTH_DIRECTORY_INFO, true);
          params.set(patBytes, 12);

          const resp = await transport.roundTrip(
            buildSmb1Trans2Request({
              uid,
              tid,
              mid: mid(),
              subcommand: TRANS2_SUB.FIND_FIRST2,
              params,
              unicode: unicodeNames,
            }),
          );
          const hdr = parseSmb1Header(resp);
          if (!hdr) return [];
          if (NOTHING_THERE.has(hdr.status)) return [];
          if (hdr.status !== NTSTATUS.SUCCESS) {
            throw new SmbStatusError(hdr.status, "SMB1 FIND_FIRST2 failed");
          }
          const tx = parseSmb1TransResponse(resp);
          if (!tx) return [];
          const respUnicode = (hdr.flags2 & SMB1_FLAGS2.UNICODE) !== 0;
          return parseSmb1FindEntries(
            SMB1_FIND_INFO.BOTH_DIRECTORY_INFO,
            tx.data,
            respUnicode,
          ).filter((e) => e.name !== "." && e.name !== "..");
        };

        const listed = async (relPath: string): Promise<SmbFileStat | null> => {
          const clean = relPath.replace(/^[/\\]+/, "").replace(/\//g, "\\");
          if (!clean) {
            return {
              name: shareName,
              isDir: true,
              size: 0,
              allocationSize: 0,
              attributes: FILE_ATTR.DIRECTORY,
              createdMs: Date.now(),
              modifiedMs: Date.now(),
              indexNumber: 0n,
            };
          }
          const lastSlash = clean.lastIndexOf("\\");
          const parent = lastSlash >= 0 ? clean.slice(0, lastSlash) : "";
          const leaf = lastSlash >= 0 ? clean.slice(lastSlash + 1) : clean;
          if (/[*?"<>|:]/.test(clean) || !(unicodeNames || fitsBytes(clean))) return null;
          // By its name: a large folder's listing may end before it.
          const siblings = await listDir(parent, leaf);
          return siblings.find((e) => e.name.toLowerCase() === leaf.toLowerCase()) ?? null;
        };

        /** NTFS lists an old size for a file that is being written, or that has
         *  a second name. An open gives the right one, of which SMB1's answer
         *  has the low 32 bits. */
        const openedSize = async (relPath: string, entry: SmbFileStat): Promise<number> => {
          if (entry.isDir || !Number.isSafeInteger(entry.size) || entry.size < 0) return entry.size;
          const { fid, sizeLow } = await openFile(relPath, "read");
          await closeFid(fid);
          const low = entry.size % 0x100000000;
          if (sizeLow === low) return entry.size;
          // The listing may be behind by more than these bits can say, and a
          // server may leave them out: a file does not go on after its end.
          for (const size of [entry.size - low + sizeLow, entry.size])
            if (!(await readRange(relPath, size, 1)).length) return size;
          throw new YoreError(`The server states no usable size for ${relPath}`, "EIO");
        };

        const sizeOf = async (relPath: string): Promise<number | null> => {
          const entry = await listed(relPath);
          return entry && (await openedSize(relPath, entry));
        };

        const stat = async (relPath: string): Promise<SmbFileStat | null> => {
          const entry = await listed(relPath);
          if (!entry || entry.isDir) return entry;
          try {
            return { ...entry, size: await openedSize(relPath, entry) };
          } catch (error) {
            // One that cannot be read is there all the same.
            if (error instanceof SmbStatusError || error instanceof YoreError) return entry;
            throw error;
          }
        };

        const readRange = async (
          relPath: string,
          offset: number,
          length: number,
        ): Promise<Uint8Array> => {
          const { fid } = await openFile(relPath, "read");
          try {
            const chunks: Uint8Array[] = [];
            let pos = offset;
            let rem = Math.min(length, MAX_READ_BYTES);
            while (rem > 0) {
              const take = Math.min(rem, 16384);
              const w = new Uint8Array(24);
              w[0] = SMB1_CMD.NO_ANDX_COMMAND;
              const dv = new DataView(w.buffer);
              dv.setUint16(4, fid, true);
              dv.setUint32(6, pos >>> 0, true);
              dv.setUint16(10, take, true);
              dv.setUint32(20, Math.floor(pos / 0x100000000) >>> 0, true);
              const resp = await transport.roundTrip(
                buildSmb1Packet(
                  encodeSmb1Header({
                    command: SMB1_CMD.READ_ANDX,
                    flags2: SMB1_FLAGS2.NT_STATUS,
                    uid,
                    tid,
                    mid: mid(),
                  }),
                  w,
                  new Uint8Array(0),
                ),
              );
              const hdr = parseSmb1Header(resp);
              if (hdr && THE_END.has(hdr.status)) break;
              // (As in SMB2: an error is no end.)
              if (hdr?.status !== NTSTATUS.SUCCESS)
                throw new SmbStatusError(hdr?.status ?? NTSTATUS.INVALID_SMB, "SMB1 read failed");
              if (resp.length < 47)
                throw new SmbStatusError(NTSTATUS.INVALID_SMB, "bad SMB1 read response");
              const rdv = new DataView(resp.buffer, resp.byteOffset + 33);
              const dLen = rdv.getUint16(10, true);
              const dOff = rdv.getUint16(12, true);
              if (dLen === 0) break;
              if (dLen > take || dOff + dLen > resp.length)
                throw new SmbStatusError(NTSTATUS.INVALID_SMB, "bad SMB1 read response");
              chunks.push(resp.slice(dOff, dOff + dLen));
              pos += dLen;
              rem -= dLen;
              if (dLen < take) break;
            }
            return concatBytes(...chunks);
          } finally {
            await closeFid(fid);
          }
        };

        const rename = async (fromRel: string, toRel: string) => {
          const fromClean = fromRel.replace(/^[/\\]+/, "").replace(/\//g, "\\");
          const toClean = toRel.replace(/^[/\\]+/, "").replace(/\//g, "\\");
          const w = new Uint8Array(2);
          new DataView(w.buffer).setUint16(0, 0x16, true);
          const from = pathBytes(fromClean, bytesAt(w) + 1);
          const to = pathBytes(toClean, bytesAt(w) + 1 + from.length + 1);
          const resp = await transport.roundTrip(
            buildSmb1Packet(
              encodeSmb1Header({
                command: SMB1_CMD.RENAME,
                flags2: SMB1_FLAGS2.LONG_NAMES | SMB1_FLAGS2.NT_STATUS | nameFlags,
                uid,
                tid,
                mid: mid(),
              }),
              w,
              concatBytes(Uint8Array.from([0x04]), from, Uint8Array.from([0x04]), to),
            ),
          );
          const hdr = parseSmb1Header(resp);
          if (!hdr || hdr.status !== NTSTATUS.SUCCESS) {
            throw new SmbStatusError(hdr?.status ?? NTSTATUS.ACCESS_DENIED, "SMB1 rename failed");
          }
        };

        const remove = async (relPath: string, isDir = false) => {
          const clean = relPath.replace(/^[/\\]+/, "").replace(/\//g, "\\");
          const cmd = isDir ? SMB1_CMD.DELETE_DIRECTORY : SMB1_CMD.DELETE;
          const w = isDir ? new Uint8Array(0) : Uint8Array.from([0x06, 0x00]);
          const path = pathBytes(clean, bytesAt(w) + 1);
          const resp = await transport.roundTrip(
            buildSmb1Packet(
              encodeSmb1Header({
                command: cmd,
                flags2: SMB1_FLAGS2.LONG_NAMES | SMB1_FLAGS2.NT_STATUS | nameFlags,
                uid,
                tid,
                mid: mid(),
              }),
              w,
              concatBytes(Uint8Array.from([0x04]), path),
            ),
          );
          const hdr = parseSmb1Header(resp);
          if (!hdr || hdr.status !== NTSTATUS.SUCCESS) {
            throw new SmbStatusError(hdr?.status ?? NTSTATUS.ACCESS_DENIED, "SMB1 remove failed");
          }
        };

        return {
          shareName,
          listDir: (relPath) => listDir(relPath),

          stat,

          sizeOf,

          readRange,

          async readAll(this: SmbShareClient, relPath: string) {
            return concatBytes(...(await readWhole(this, relPath)));
          },

          // It has no setLength: SMB1's own way to cut a file is a request that
          // this client does not speak.
          async openWriter(relPath, how) {
            const { fid } = await openFile(relPath, how);
            return {
              async write(at, data) {
                for (let sent = 0; sent < data.length; ) {
                  const slice = data.subarray(sent, Math.min(data.length, sent + 16384));
                  const pos = at + sent;
                  const w = new Uint8Array(28);
                  w[0] = SMB1_CMD.NO_ANDX_COMMAND;
                  const dv = new DataView(w.buffer);
                  dv.setUint16(4, fid, true);
                  dv.setUint32(6, pos >>> 0, true);
                  dv.setUint16(20, slice.length, true);
                  dv.setUint16(22, 32 + 1 + 28 + 2, true);
                  dv.setUint32(24, Math.floor(pos / 0x100000000) >>> 0, true);
                  const resp = await transport.roundTrip(
                    buildSmb1Packet(
                      encodeSmb1Header({
                        command: SMB1_CMD.WRITE_ANDX,
                        flags2: SMB1_FLAGS2.NT_STATUS,
                        uid,
                        tid,
                        mid: mid(),
                      }),
                      w,
                      slice,
                    ),
                  );
                  const hdr = parseSmb1Header(resp);
                  if (!hdr || hdr.status !== NTSTATUS.SUCCESS) {
                    throw new SmbStatusError(
                      hdr?.status ?? NTSTATUS.ACCESS_DENIED,
                      "SMB1 write failed",
                    );
                  }
                  // How much of it was taken: all, unless the disk is full.
                  const count = new DataView(resp.buffer, resp.byteOffset + 33).getUint16(4, true);
                  if (count === 0)
                    throw new SmbStatusError(NTSTATUS.DISK_FULL, "The server has no room");
                  if (count > slice.length)
                    throw new YoreError("The server stopped taking the file", "EIO");
                  sent += count;
                }
              },
              close: () => closeWritten(fid),
            };
          },

          async mkdir(relPath: string) {
            const clean = relPath.replace(/^[/\\]+/, "").replace(/\//g, "\\");
            const w = new Uint8Array(0);
            const path = pathBytes(clean, bytesAt(w) + 1);
            if (getsAnotherName(clean)) refuseName(clean);
            const resp = await transport.roundTrip(
              buildSmb1Packet(
                encodeSmb1Header({
                  command: SMB1_CMD.CREATE_DIRECTORY,
                  flags2: SMB1_FLAGS2.LONG_NAMES | SMB1_FLAGS2.NT_STATUS | nameFlags,
                  uid,
                  tid,
                  mid: mid(),
                }),
                w,
                concatBytes(Uint8Array.from([0x04]), path),
              ),
            );
            const hdr = parseSmb1Header(resp);
            if (!hdr || hdr.status !== NTSTATUS.SUCCESS) {
              throw new SmbStatusError(hdr?.status ?? NTSTATUS.ACCESS_DENIED, "SMB1 mkdir failed");
            }
          },

          async rename(fromRel: string, toRel: string) {
            for (const name of [fromRel, toRel]) pathBytes(name, 0); // or it is refused
            if (getsAnotherName(toRel)) refuseName(toRel);
            await rename(fromRel, toRel);
          },

          oneStepReplace: false,
          renameBack: rename,

          remove,

          async disconnect() {
            await transport
              .roundTrip(
                buildSmb1Packet(
                  encodeSmb1Header({ command: SMB1_CMD.TREE_DISCONNECT, uid, tid, mid: mid() }),
                  new Uint8Array(0),
                  new Uint8Array(0),
                ),
              )
              .catch(() => {});
          },
        };
      },

      async close() {
        await transport
          .roundTrip(
            buildSmb1Packet(
              encodeSmb1Header({ command: SMB1_CMD.LOGOFF_ANDX, uid, mid: mid() }),
              Uint8Array.from([SMB1_CMD.NO_ANDX_COMMAND, 0, 0, 0]),
              new Uint8Array(0),
            ),
          )
          .catch(() => {});
        transport.close();
      },
    };
  } catch (err) {
    transport.close();
    throw err;
  }
}

/** Suppress unused warning for u8 if needed. */
void u8;
