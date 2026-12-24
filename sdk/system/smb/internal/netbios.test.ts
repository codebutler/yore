// Unit tests for NetBIOS ([RFC1002]) and CIFS Browser Protocol ([MS-BRWS]).

import { describe, expect, test } from "bun:test";
import {
  BROWSER_OPCODE,
  buildBrowserDatagram,
  buildGetBackupListResponseFrame,
  buildHostAnnouncementFrame,
  buildNbnsPositiveResponse,
  buildNbstatRequest,
  buildNbstatResponse,
  decodeNetBiosName,
  encodeDirectTcpFrame,
  encodeNbtSessionPacket,
  encodeNbtSessionRequest,
  encodeNetBiosName,
  NB_SUFFIX,
  NBDGM_TYPE,
  NBNS_TYPE,
  NBT_SESSION_TYPE,
  parseBrowserDatagram,
  parseNbnsQuery,
  parseNbstatResponse,
  parseNbtSessionRequest,
  SmbStreamFramer,
  SV_TYPE,
} from "./netbios.ts";

describe("NetBIOS name encoding ([RFC1002] §4.1)", () => {
  test("matches RFC 1002 §4.1 'FRED' example byte-for-byte", () => {
    const encoded = encodeNetBiosName("FRED", 0x20);
    expect(encoded.length).toBe(34);
    expect(encoded[0]).toBe(0x20);
    expect(encoded[33]).toBe(0x00);
    const ascii = new TextDecoder().decode(encoded.subarray(1, 33));
    expect(ascii).toBe("EGFCEFEECACACACACACACACACACACACA");

    const decoded = decodeNetBiosName(encoded, 0);
    expect(decoded?.name).toBe("FRED");
    expect(decoded?.suffix).toBe(0x20);
    expect(decoded?.nextOffset).toBe(34);
  });

  test("round-trips NetBIOS Session Request ([RFC1002] §4.3.2) and framing", () => {
    const req = encodeNbtSessionRequest("YORE", "WIN98");
    const framer = new SmbStreamFramer({ directTcp: false });
    // Feed in fragmented chunks
    const f1 = framer.push(req.subarray(0, 10));
    expect(f1).toHaveLength(0);
    const f2 = framer.push(req.subarray(10));
    expect(f2).toHaveLength(1);
    const frame = f2[0];
    if (!frame) throw new Error("expected frame");
    expect(frame.type).toBe(NBT_SESSION_TYPE.REQUEST);
    const parsed = parseNbtSessionRequest(frame.payload);
    expect(parsed?.called.name).toBe("YORE");
    expect(parsed?.called.suffix).toBe(NB_SUFFIX.FILE_SERVER);
    expect(parsed?.calling.name).toBe("WIN98");
    expect(parsed?.calling.suffix).toBe(NB_SUFFIX.WORKSTATION);
  });

  test("Direct TCP framer supports messages > 64 KiB and rejects oversized frames", () => {
    const big = new Uint8Array(70_000).fill(0x5a);
    const framed = encodeDirectTcpFrame(big);
    const framer = new SmbStreamFramer({ directTcp: true, maxBytes: 100_000 });
    const frames = framer.push(framed);
    expect(frames).toHaveLength(1);
    expect(frames[0]?.payload.length).toBe(70_000);

    const pieces = new SmbStreamFramer({ directTcp: true });
    const [one, two] = [new Uint8Array(3000).fill(1), new Uint8Array(5).fill(2)];
    const wire = [...encodeDirectTcpFrame(one), ...encodeDirectTcpFrame(two)];
    const heard = wire.flatMap((byte) => pieces.push(Uint8Array.from([byte])));
    expect(heard.map(({ payload }) => payload)).toEqual([one, two]);

    // One at a time, with more coming in between.
    const [first, ...rest] = [...encodeDirectTcpFrame(one), ...encodeDirectTcpFrame(two)];
    pieces.add(Uint8Array.of(first ?? 0));
    expect([pieces.next(), pieces.held]).toEqual([null, 1]);
    pieces.add(Uint8Array.from(rest));
    expect(pieces.next()?.payload).toEqual(one);
    pieces.add(encodeDirectTcpFrame(one));
    expect(pieces.next()?.payload).toEqual(two);
    expect(pieces.next()?.payload).toEqual(one);
    expect([pieces.next(), pieces.held]).toEqual([null, 0]);

    const smallCap = new SmbStreamFramer({ directTcp: true, maxBytes: 1024 });
    expect(() => smallCap.push(framed)).toThrow(RangeError);
  });

  test("NBT Keep-Alive packet encodes cleanly", () => {
    const ka = encodeNbtSessionPacket(NBT_SESSION_TYPE.KEEP_ALIVE);
    expect([...ka]).toEqual([0x85, 0x00, 0x00, 0x00]);
  });
});

describe("NBNS ([RFC1002] §4.2) and CIFS Browser ([MS-BRWS] §2.2)", () => {
  test("NBSTAT request parses as NBNS query and response decodes registered names", () => {
    const req = buildNbstatRequest(0x1337);
    const parsedReq = parseNbnsQuery(req);
    expect(parsedReq?.trnId).toBe(0x1337);
    expect(parsedReq?.questionType).toBe(NBNS_TYPE.NBSTAT);
    expect(parsedReq?.questionName.name).toBe("*");

    const resp = buildNbstatResponse({
      trnId: 0x1337,
      encodedName: req.subarray(12, 46),
      entries: [
        { name: "WINXP", suffix: NB_SUFFIX.WORKSTATION, group: false, active: true },
        { name: "WINXP", suffix: NB_SUFFIX.FILE_SERVER, group: false, active: true },
        { name: "WORKGROUP", suffix: NB_SUFFIX.WORKSTATION, group: true, active: true },
      ],
      mac: [0x52, 0x54, 0x00, 0xab, 0xcd, 0xef],
    });
    const parsedResp = parseNbstatResponse(resp);
    expect(parsedResp?.trnId).toBe(0x1337);
    expect(parsedResp?.unitId).toBe("52:54:00:ab:cd:ef");
    expect(parsedResp?.entries).toHaveLength(3);
    expect(parsedResp?.entries[1]).toEqual({
      name: "WINXP",
      suffix: NB_SUFFIX.FILE_SERVER,
      group: false,
      active: true,
    });
  });

  test("NBNS Positive Name Query Response encodes IPv4 and group flags", () => {
    const encoded = encodeNetBiosName("YORE", NB_SUFFIX.FILE_SERVER);
    const resp = buildNbnsPositiveResponse({
      trnId: 0x4242,
      encodedName: encoded,
      ip: "10.0.2.1",
      group: false,
    });
    const dv = new DataView(resp.buffer);
    expect(dv.getUint16(0, false)).toBe(0x4242);
    expect(dv.getUint16(2, false)).toBe(0x8500);
    expect([...resp.subarray(resp.length - 4)]).toEqual([10, 0, 2, 1]);
  });

  test("HostAnnouncement and GetBackupListResponse round-trip through NetBIOS Datagram", () => {
    const hostAnn = buildHostAnnouncementFrame({
      opcode: BROWSER_OPCODE.HOST_ANNOUNCEMENT,
      periodicityMs: 60_000,
      serverName: "YORE-PC",
      serverType: SV_TYPE.WORKSTATION | SV_TYPE.SERVER | SV_TYPE.NT | SV_TYPE.MASTER_BROWSER,
      comment: "Yore Desktop",
    });
    const dgm = buildBrowserDatagram({
      msgType: NBDGM_TYPE.DIRECT_GROUP,
      dgmId: 1,
      sourceIp: "10.0.2.1",
      sourceName: "YORE-PC",
      sourceSuffix: NB_SUFFIX.WORKSTATION,
      destName: "WORKGROUP",
      destSuffix: NB_SUFFIX.LOCAL_MASTER_BROWSER,
      browserFrame: hostAnn,
    });
    const parsed = parseBrowserDatagram(dgm);
    expect(parsed?.sourceIp).toBe("10.0.2.1");
    expect(parsed?.sourceName.name).toBe("YORE-PC");
    expect(parsed?.destName.name).toBe("WORKGROUP");
    expect(parsed?.frame.kind).toBe("host-announcement");
    if (parsed?.frame.kind !== "host-announcement") throw new Error("expected host-announcement");
    expect(parsed.frame.serverName).toBe("YORE-PC");
    expect(parsed.frame.comment).toBe("Yore Desktop");
    expect((parsed.frame.serverType & SV_TYPE.SERVER) !== 0).toBe(true);

    const backupResp = buildGetBackupListResponseFrame(0x12345678, ["YORE-PC"]);
    expect(backupResp[0]).toBe(BROWSER_OPCODE.GET_BACKUP_LIST_RESPONSE);
    expect(backupResp[1]).toBe(1);
    expect(new DataView(backupResp.buffer).getUint32(2, true)).toBe(0x12345678);
  });
});
