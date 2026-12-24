// SMB server transport multiplexer:
//   - TCP :445 (Direct TCP, [MS-SMB2] §2.1) & TCP :139 (NBT Session Service, [RFC1002] §4.3)
//   - Multi-protocol dispatch: SMB2/3 (0xFE 'S' 'M' 'B'), SMB1->SMB2 Negotiate upgrade,
//     and SMB1/CIFS (0xFF 'S' 'M' 'B').
//   - UDP :137 NBNS Name Query & NBSTAT Node Status responder ([RFC1002] §4.2).
//   - UDP :138 NetBIOS Datagram / CIFS Browser responder & announcer ([MS-BRWS] §2.2).

import {
  BROWSER_OPCODE,
  buildBrowserDatagram,
  buildGetBackupListResponseFrame,
  buildHostAnnouncementFrame,
  buildNbnsPositiveResponse,
  buildNbstatResponse,
  encodeDirectTcpFrame,
  encodeNbtSessionPacket,
  NB_SUFFIX,
  NBDGM_TYPE,
  NBNS_TYPE,
  NBT_SESSION_TYPE,
  parseBrowserDatagram,
  parseNbnsQuery,
  parseNbtSessionRequest,
  SmbStreamFramer,
  SV_TYPE,
} from "./netbios.ts";
import type { RpcServerInfo } from "./rpc.ts";
import { isSmb1Packet, parseSmb1NegotiateDialects, Smb1ServerConnection } from "./smb1.ts";
import {
  SMB2_PROTOCOL_ID,
  Smb2ServerConnection,
  type SmbDoor,
  type SmbServerBackend,
} from "./smb2.ts";
import { SMB3_SEALED_ID } from "./smb3-keys.ts";

export interface SmbServerIdentity {
  readonly serverName: string;
  readonly workgroup: string;
  readonly ip: string;
  readonly comment: string;
  /** Additional NetBIOS names hosted on this gateway (YoreNet Peer Gateway virtual servers). */
  readonly virtualNames?: () => readonly { readonly name: string; readonly comment: string }[];
}

export interface BrowserAnnouncementEvent {
  readonly ip: string;
  readonly serverName: string;
  readonly workgroup: string;
  readonly comment: string;
  readonly serverType: number;
}

/** The longest message: of a stranger, who has only a password to say, and of
 *  one who came in by the door, who writes a megabyte at a time. */
const [BEFORE_LOGIN, ONCE_IN] = [68 * 1024, 1088 * 1024];

/** As much as may be on its way to a visitor before the next question is looked
 *  at. */
const MOST_UNTAKEN = 2 * 1024 * 1024;

/** How much of what was answered has not gone out yet, for a mux that has not
 *  the connection itself. `room` is its `sent`. */
export class UntakenAnswers {
  #bytes = 0;
  #isOver = false;
  #goOn: (() => void) | null = null;

  sent(bytes: number): void {
    this.#bytes += bytes;
  }

  taken(bytes: number): void {
    this.#bytes -= bytes;
    if (this.#hasRoom) this.#goOn?.();
  }

  /** The connection is over: nothing more is taken, and nobody waits for it. */
  end(): void {
    this.#isOver = true;
    this.#goOn?.();
  }

  room(): Promise<void> | undefined {
    if (this.#hasRoom) return undefined;
    return new Promise((resolve) => {
      this.#goOn = resolve;
    });
  }

  get #hasRoom(): boolean {
    return this.#isOver || this.#bytes <= MOST_UNTAKEN;
  }
}

/**
 * Per-TCP-connection SMB multiplexer handling both Direct TCP (:445) and
 * NetBIOS Session Service (:139) framing, automatic SMB1 -> SMB2 upgrade,
 * and serialized in-order message processing per connection.
 */
export class SmbConnectionMux {
  readonly #directTcp: boolean;
  readonly #backend: SmbServerBackend;
  readonly #connId: string;
  readonly #serversForBrowser?: () => readonly RpcServerInfo[];
  readonly #framer: SmbStreamFramer;
  readonly #send: (bytes: Uint8Array) => void;
  readonly #sent?: () => Promise<void> | undefined;
  readonly #onFull?: (isFull: boolean) => void;
  readonly #onFatal?: () => void;
  readonly #door: SmbDoor | null;

  #calledServerName: string | null = null;
  #smb2: Smb2ServerConnection | null = null;
  #smb1: Smb1ServerConnection | null = null;
  /** The work on what has come; done while nothing waits. */
  #work: Promise<void> = Promise.resolve();
  #isWorking = false;
  #isFull = false;
  #closed = false;

  constructor(opts: {
    readonly directTcp: boolean;
    readonly backend: SmbServerBackend;
    readonly connId: string;
    readonly send: (bytes: Uint8Array) => void;
    /** Resolves when there is room for more answers. No question is looked at
     *  before that. */
    readonly sent?: () => Promise<void> | undefined;
    /** Hears when so much waits that no more should be read, and when it may be
     *  read again. */
    readonly onFull?: (isFull: boolean) => void;
    readonly onFatal?: () => void;
    /** Who may in. With one nobody is a guest, and SMB1, which could not keep
     *  that promise, is not spoken. */
    readonly door?: SmbDoor;
    readonly serversForBrowser?: () => readonly RpcServerInfo[];
  }) {
    this.#directTcp = opts.directTcp;
    this.#backend = opts.backend;
    this.#connId = opts.connId;
    this.#send = opts.send;
    this.#sent = opts.sent;
    this.#onFull = opts.onFull;
    this.#onFatal = opts.onFatal;
    this.#door = opts.door ?? null;
    this.#serversForBrowser = opts.serversForBrowser;
    this.#framer = new SmbStreamFramer({
      directTcp: opts.directTcp,
      maxBytes: opts.door ? BEFORE_LOGIN : 1024 * 1024,
    });
  }

  /** With a door: whether somebody has come in by it. */
  get isIn(): boolean {
    return this.#smb2?.isIn ?? false;
  }

  /** Whether a question is being answered. */
  get isAnswering(): boolean {
    return this.#isWorking;
  }

  get calledServerName(): string | null {
    return this.#calledServerName;
  }

  /** Feed raw TCP stream bytes: questions are answered one after the other. */
  pushBytes(chunk: Uint8Array): void {
    if (this.#closed) return;
    this.#framer.add(chunk);
    if (!this.#isWorking) this.#work = this.#answerAll();
    this.#tellFull();
  }

  /** Answers what waits, one frame at a time. Until its turn a frame is only the
   *  bytes it came as: a frame can be four bytes, and what is made of it takes
   *  seventy times that. */
  async #answerAll(): Promise<void> {
    this.#isWorking = true;
    try {
      for (;;) {
        const frame = this.#closed ? null : this.#framer.next();
        if (!frame) break;
        this.#tellFull();
        await this.#handleFrame(frame.type, frame.payload);
        await this.#sent?.();
      }
    } catch {
      this.#end();
    }
    this.#isWorking = false;
    this.#tellFull();
  }

  /** It is full with as much as the longest frame, so there is always one to be
   *  answered then; and it is read on from half of that, or when what waits is
   *  only the beginning of one. */
  #tellFull(): void {
    const most = this.#framer.maxBytes + 4;
    const { held } = this.#framer;
    const isFull = this.#isWorking && held >= (this.#isFull ? most / 2 : most);
    if (isFull === this.#isFull) return;
    this.#isFull = isFull;
    this.#onFull?.(isFull);
  }

  /** Wait for the frame under way and close underlying SMB1/SMB2 session state. */
  async close(abortWrites = true): Promise<void> {
    this.#closed = true;
    this.#framer.clear();
    await this.#work;
    if (this.#smb2) await this.#smb2.close(abortWrites).catch(() => {});
    if (this.#smb1) await this.#smb1.close(abortWrites).catch(() => {});
  }

  async #handleFrame(type: number, payload: Uint8Array): Promise<void> {
    if (this.#closed) return;

    // [RFC1002] §4.3: NetBIOS Session Service control packets on TCP :139.
    if (!this.#directTcp) {
      if (type === NBT_SESSION_TYPE.REQUEST) {
        const parsed = parseNbtSessionRequest(payload);
        if (!parsed) {
          this.#send(
            encodeNbtSessionPacket(NBT_SESSION_TYPE.NEGATIVE_RESPONSE, Uint8Array.from([0x82])),
          );
          return;
        }
        const called = parsed.called.name.trim();
        this.#calledServerName = called === "*SMBSERVER" ? this.#backend.serverName : called;
        this.#send(encodeNbtSessionPacket(NBT_SESSION_TYPE.POSITIVE_RESPONSE));
        return;
      }
      if (type === NBT_SESSION_TYPE.KEEP_ALIVE) {
        return;
      }
      if (type !== NBT_SESSION_TYPE.MESSAGE) {
        return;
      }
    }

    const magic =
      payload.length < 4
        ? null
        : new DataView(payload.buffer, payload.byteOffset, 4).getUint32(0, true);

    let reply: Uint8Array | null = null;
    if (magic === SMB2_PROTOCOL_ID || (magic === SMB3_SEALED_ID && this.#smb2)) {
      if (!this.#smb2) {
        this.#smb2 = new Smb2ServerConnection({
          backend: this.#backend,
          connId: this.#connId,
          calledServerName: this.#calledServerName,
          door: this.#door,
        });
      }
      reply = await this.#smb2.handleMessage(payload);
    } else if (isSmb1Packet(payload)) {
      // [MS-SMB2] §3.3.5.3: Multi-protocol SMB1 NEGOTIATE offering SMB 2.??? or SMB 2.002
      // upgrades the connection directly into SMB2 mode.
      if (!this.#smb2 && !this.#smb1) {
        const dialects = parseSmb1NegotiateDialects(payload);
        if (dialects && (dialects.includes("SMB 2.???") || dialects.includes("SMB 2.002"))) {
          const smb2 = new Smb2ServerConnection({
            backend: this.#backend,
            connId: this.#connId,
            calledServerName: this.#calledServerName,
            door: this.#door,
          });
          const upg = smb2.handleSmb1UpgradeNegotiate(dialects);
          if (upg) {
            this.#smb2 = smb2;
            reply = upg;
          }
        }
      }
      if (reply === null && this.#door) this.#end();
      else if (reply === null) {
        if (!this.#smb1) {
          this.#smb1 = new Smb1ServerConnection({
            backend: this.#backend,
            connId: this.#connId,
            calledServerName: this.#calledServerName,
            serversForBrowser: this.#serversForBrowser,
          });
        }
        reply = await this.#smb1.handleMessage(payload);
      }
    } else if (this.#door && !this.isIn) {
      // A stranger who says nothing that means anything is not listened to.
      this.#end();
    }

    if (reply) {
      this.#send(
        this.#directTcp
          ? encodeDirectTcpFrame(reply)
          : encodeNbtSessionPacket(NBT_SESSION_TYPE.MESSAGE, reply),
      );
    }
    if (this.#smb2?.isOver) this.#end();
    else if (this.isIn && this.#door) this.#framer.maxBytes = ONCE_IN;
  }

  #end(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#framer.clear();
    this.#onFatal?.();
  }
}

/**
 * Handle an incoming NBNS / NBSTAT UDP :137 datagram ([RFC1002] §4.2).
 * Returns the reply datagram bytes if this query matches our server name,
 * workgroup Local Master Browser `<1D>`, any YoreNet Peer Gateway virtual name,
 * or is a wildcard NBSTAT (`*<00>`) status probe.
 */
export function handleNbnsDatagram(
  datagram: Uint8Array,
  identity: SmbServerIdentity,
): Uint8Array | null {
  const q = parseNbnsQuery(datagram);
  if (!q || q.isResponse) return null;

  const rawQuestionName = datagram.subarray(12, q.questionName.nextOffset);
  const localName = identity.serverName.toUpperCase().slice(0, 15);
  const wg = identity.workgroup.toUpperCase().slice(0, 15);
  const virtuals = identity.virtualNames?.() ?? [];

  // NBSTAT (Node Status Query, QTYPE = 0x0021)
  if (q.questionType === NBNS_TYPE.NBSTAT) {
    const target = q.questionName.name.toUpperCase();
    const isWildcard = target === "*" || target === localName;
    const isVirtual = virtuals.some((v) => v.name.toUpperCase().slice(0, 15) === target);
    if (!isWildcard && !isVirtual) return null;
    const entries = [
      { name: localName, suffix: NB_SUFFIX.WORKSTATION, group: false, active: true },
      { name: localName, suffix: NB_SUFFIX.FILE_SERVER, group: false, active: true },
      { name: wg, suffix: NB_SUFFIX.WORKSTATION, group: true, active: true },
      { name: wg, suffix: NB_SUFFIX.LOCAL_MASTER_BROWSER, group: false, active: true },
      ...virtuals.map((v) => ({
        name: v.name.toUpperCase().slice(0, 15),
        suffix: NB_SUFFIX.FILE_SERVER,
        group: false,
        active: true,
      })),
    ];
    return buildNbstatResponse({
      trnId: q.trnId,
      encodedName: rawQuestionName,
      entries,
    });
  }

  // Standard NB Name Query (QTYPE = 0x0020)
  if (q.questionType === NBNS_TYPE.NB) {
    const qName = q.questionName.name.toUpperCase();
    const suf = q.questionName.suffix;

    // Our own computer name (<00> Workstation or <20> File Server)
    if (qName === localName && (suf === NB_SUFFIX.WORKSTATION || suf === NB_SUFFIX.FILE_SERVER)) {
      return buildNbnsPositiveResponse({
        trnId: q.trnId,
        encodedName: rawQuestionName,
        ip: identity.ip,
        group: false,
      });
    }

    // Workgroup Local Master Browser (<1D>) or Master Browser (<1E>)
    if (
      qName === wg &&
      (suf === NB_SUFFIX.LOCAL_MASTER_BROWSER || suf === NB_SUFFIX.BROWSER_ELECTION)
    ) {
      return buildNbnsPositiveResponse({
        trnId: q.trnId,
        encodedName: rawQuestionName,
        ip: identity.ip,
        group: suf === NB_SUFFIX.BROWSER_ELECTION,
      });
    }

    // Special "\x01\x02__MSBROWSE__\x02<01>" group name
    if (q.questionName.name.includes("__MSBROWSE__")) {
      return buildNbnsPositiveResponse({
        trnId: q.trnId,
        encodedName: rawQuestionName,
        ip: identity.ip,
        group: true,
      });
    }

    // YoreNet Peer Gateway virtual NetBIOS names
    if (
      (suf === NB_SUFFIX.FILE_SERVER || suf === NB_SUFFIX.WORKSTATION) &&
      virtuals.some((v) => v.name.toUpperCase().slice(0, 15) === qName)
    ) {
      return buildNbnsPositiveResponse({
        trnId: q.trnId,
        encodedName: rawQuestionName,
        ip: identity.ip,
        group: false,
      });
    }
  }

  return null;
}

/**
 * Handle an incoming UDP :138 NetBIOS Datagram / CIFS Browser frame ([MS-BRWS]).
 * - Reports peer HostAnnouncement / LocalMasterAnnouncement to `onAnnouncement`
 *   (feeding passive discovery in `SmbNeighbors`).
 * - Responds to `GetBackupListRequest` (so Windows Network Neighborhood queries
 *   us for the browse list via RAP `NetServerEnum2`) and `RequestAnnouncement`.
 */
export function handleBrowserDatagram(
  datagram: Uint8Array,
  identity: SmbServerIdentity,
  onAnnouncement?: (ev: BrowserAnnouncementEvent) => void,
): {
  readonly replyTo: { readonly host: string; readonly port: number; readonly data: Uint8Array }[];
} {
  const parsed = parseBrowserDatagram(datagram);
  if (!parsed) return { replyTo: [] };

  const replies: { readonly host: string; readonly port: number; readonly data: Uint8Array }[] = [];

  if (parsed.frame.kind === "host-announcement") {
    onAnnouncement?.({
      ip: parsed.sourceIp,
      serverName: parsed.frame.serverName,
      workgroup: parsed.destName.name,
      comment: parsed.frame.comment,
      serverType: parsed.frame.serverType,
    });
  } else if (parsed.frame.kind === "get-backup-list-request") {
    const respFrame = buildGetBackupListResponseFrame(parsed.frame.token, [identity.serverName]);
    const respDgm = buildBrowserDatagram({
      msgType: NBDGM_TYPE.DIRECT_UNIQUE,
      dgmId: Math.floor(Math.random() * 0xffff) + 1,
      sourceIp: identity.ip,
      sourceName: identity.serverName,
      sourceSuffix: NB_SUFFIX.WORKSTATION,
      destName: parsed.sourceName.name,
      destSuffix: parsed.sourceName.suffix,
      browserFrame: respFrame,
    });
    replies.push({ host: parsed.sourceIp, port: 138, data: respDgm });
  } else {
    for (const dgm of buildAllBrowserAnnouncements(identity)) {
      replies.push({ host: parsed.sourceIp, port: 138, data: dgm });
    }
  }

  return { replyTo: replies };
}

/**
 * Build periodic CIFS Browser announcement datagrams ([MS-BRWS] §2.2.1 & §2.2.11)
 * for this desktop plus any active YoreNet Peer Gateway virtual servers.
 */
export function buildAllBrowserAnnouncements(identity: SmbServerIdentity): Uint8Array[] {
  const out: Uint8Array[] = [];
  const dgmIdBase = (Math.floor(Date.now() / 1000) & 0x7fff) + 1;

  // Local server: announce as Workstation + Server + NT + Potential/Master Browser
  const localAnn = buildHostAnnouncementFrame({
    opcode: BROWSER_OPCODE.LOCAL_MASTER_ANNOUNCEMENT,
    periodicityMs: 60_000,
    serverName: identity.serverName,
    serverType:
      SV_TYPE.WORKSTATION |
      SV_TYPE.SERVER |
      SV_TYPE.NT |
      SV_TYPE.POTENTIAL_BROWSER |
      SV_TYPE.MASTER_BROWSER,
    comment: identity.comment,
  });
  out.push(
    buildBrowserDatagram({
      msgType: NBDGM_TYPE.DIRECT_GROUP,
      dgmId: dgmIdBase,
      sourceIp: identity.ip,
      sourceName: identity.serverName,
      sourceSuffix: NB_SUFFIX.WORKSTATION,
      destName: identity.workgroup,
      destSuffix: NB_SUFFIX.BROWSER_ELECTION,
      browserFrame: localAnn,
    }),
  );

  // Also send HostAnnouncement for each YoreNet Peer Gateway virtual server
  const virtuals = identity.virtualNames?.() ?? [];
  for (let i = 0; i < virtuals.length; i++) {
    const v = virtuals[i];
    if (!v) continue;
    const peerAnn = buildHostAnnouncementFrame({
      opcode: BROWSER_OPCODE.HOST_ANNOUNCEMENT,
      periodicityMs: 60_000,
      serverName: v.name,
      serverType: SV_TYPE.WORKSTATION | SV_TYPE.SERVER | SV_TYPE.NT,
      comment: v.comment,
    });
    out.push(
      buildBrowserDatagram({
        msgType: NBDGM_TYPE.DIRECT_GROUP,
        dgmId: (dgmIdBase + 1 + i) & 0xffff,
        sourceIp: identity.ip,
        sourceName: v.name,
        sourceSuffix: NB_SUFFIX.WORKSTATION,
        destName: identity.workgroup,
        destSuffix: NB_SUFFIX.LOCAL_MASTER_BROWSER,
        browserFrame: peerAnn,
      }),
    );
  }
  return out;
}
