import { describe, expect, test } from "bun:test";
import type { HostSocket } from "../../../platform/sockets.ts";
import { ACCESS, UAM } from "./afp.ts";
import { parseAfpTarget } from "./afp-client.ts";
import {
  AFP_CMD,
  DSI_CMD,
  DsiAfpSession,
  DsiFramer,
  dsiGetServerInfo,
  encodeDsiPacket,
  parseSrvrInfo,
} from "./dsi.ts";

function buildSrvrInfoBlock(
  name: string,
  machine: string,
  versions: string[],
  uams: string[],
): Uint8Array {
  const enc = new TextEncoder();
  const pstr = (s: string) => {
    const b = enc.encode(s);
    const out = new Uint8Array(1 + b.length);
    out[0] = b.length;
    out.set(b, 1);
    return out;
  };
  const nameP = pstr(name);
  const machineOff = 10 + nameP.length;
  const machineP = pstr(machine);
  const versOff = machineOff + machineP.length;
  const versParts = [Uint8Array.of(versions.length), ...versions.map(pstr)];
  const versLen = versParts.reduce((a, b) => a + b.length, 0);
  const uamsOff = versOff + versLen;
  const uamsParts = [Uint8Array.of(uams.length), ...uams.map(pstr)];
  const uamsLen = uamsParts.reduce((a, b) => a + b.length, 0);

  const out = new Uint8Array(uamsOff + uamsLen);
  const v = new DataView(out.buffer);
  v.setUint16(0, machineOff, false);
  v.setUint16(2, versOff, false);
  v.setUint16(4, uamsOff, false);
  out.set(nameP, 10);
  out.set(machineP, machineOff);
  let at = versOff;
  for (const p of versParts) {
    out.set(p, at);
    at += p.length;
  }
  for (const p of uamsParts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

function makeMockDsiSocket(
  handler: (
    cmd: number,
    reqId: number,
    payload: Uint8Array,
    errorOrOffset: number,
  ) => {
    error?: number;
    payload?: Uint8Array;
  },
): HostSocket {
  const framer = new DsiFramer();
  let closed = false;
  const socket: HostSocket = {
    onData: null,
    onClose: null,
    send(bytes) {
      if (closed) return;
      for (const pkt of framer.push(bytes)) {
        const res = handler(pkt.command, pkt.requestId, pkt.payload, pkt.errorCode);
        const reply = encodeDsiPacket(1, pkt.command, pkt.requestId, res.error ?? 0, res.payload);
        queueMicrotask(() => {
          if (!closed) socket.onData?.(reply);
        });
      }
    },
    close() {
      if (closed) return;
      closed = true;
      queueMicrotask(() => socket.onClose?.(false));
    },
  };
  return socket;
}

describe("parseAfpTarget", () => {
  test("parses AppleTalk names, AppleTalk addresses, and TCP/DSI targets", () => {
    expect(parseAfpTarget("Quadra 650")).toEqual({
      transport: "appletalk",
      kind: "name",
      name: "Quadra 650",
    });
    expect(parseAfpTarget("65280.129")).toEqual({
      transport: "appletalk",
      kind: "address",
      net: 65280,
      node: 129,
      socket: null,
    });
    expect(parseAfpTarget("65280.129:250")).toEqual({
      transport: "appletalk",
      kind: "address",
      net: 65280,
      node: 129,
      socket: 250,
    });
    expect(parseAfpTarget("10.0.2.15")).toEqual({
      transport: "dsi",
      host: "10.0.2.15",
      port: 548,
    });
    expect(parseAfpTarget("10.0.2.15:5480")).toEqual({
      transport: "dsi",
      host: "10.0.2.15",
      port: 5480,
    });
    expect(parseAfpTarget("afp://netatalk.local")).toEqual({
      transport: "dsi",
      host: "netatalk.local",
      port: 548,
    });
    expect(parseAfpTarget("tcp:files.lan:549")).toEqual({
      transport: "dsi",
      host: "files.lan",
      port: 549,
    });
  });
});

describe("DSI framing & AFP-over-TCP session", () => {
  test("DsiFramer reassembles split TCP chunks", () => {
    const framer = new DsiFramer();
    const pkt = encodeDsiPacket(1, DSI_CMD.getStatus, 7, 0, Uint8Array.of(1, 2, 3, 4));
    expect(framer.push(pkt.subarray(0, 5))).toEqual([]);
    expect(framer.push(pkt.subarray(5, 18))).toEqual([]);
    const out = framer.push(pkt.subarray(18));
    expect(out).toHaveLength(1);
    expect(out[0]?.requestId).toBe(7);
    expect(Array.from(out[0]?.payload ?? [])).toEqual([1, 2, 3, 4]);
  });

  test("parseSrvrInfo decodes server name, machine, versions, and UAMs", () => {
    const info = parseSrvrInfo(
      buildSrvrInfoBlock("Netatalk Box", "Netatalk 3.1", ["AFP2.2", "AFP3.1"], ["No User Authent"]),
    );
    expect(info).toEqual({
      name: "Netatalk Box",
      machine: "Netatalk 3.1",
      versions: ["AFP2.2", "AFP3.1"],
      uams: ["No User Authent"],
    });
  });

  test("dsiGetServerInfo and DsiAfpSession complete status, login, volumes, open, read, write", async () => {
    const srvrInfo = buildSrvrInfoBlock(
      "Classic TCP",
      "Macintosh",
      ["AFP2.2"],
      ["No User Authent"],
    );
    const written: Uint8Array[] = [];

    const makeSock = () =>
      makeMockDsiSocket((cmd, _reqId, payload, errorOrOffset) => {
        if (cmd === DSI_CMD.getStatus) return { payload: srvrInfo };
        if (cmd === DSI_CMD.openSession) return { payload: new Uint8Array(0) };
        if (cmd === DSI_CMD.closeSession) return { payload: new Uint8Array(0) };
        if (cmd === DSI_CMD.write) {
          written.push(payload.slice(errorOrOffset));
          const out = new Uint8Array(4);
          new DataView(out.buffer).setUint32(0, payload.length - errorOrOffset, false);
          return { payload: out };
        }
        const afpOp = payload[0] ?? 0;
        if (afpOp === AFP_CMD.login || afpOp === AFP_CMD.logout)
          return { payload: new Uint8Array(0) };
        if (afpOp === AFP_CMD.getSrvrParms) {
          const enc = new TextEncoder().encode("Shared");
          const out = new Uint8Array(5 + 2 + enc.length);
          new DataView(out.buffer).setInt32(0, 1000, false);
          out[4] = 1;
          out[5] = 0; // flags
          out[6] = enc.length;
          out.set(enc, 7);
          return { payload: out };
        }
        if (afpOp === AFP_CMD.openVol) {
          const out = new Uint8Array(28);
          const v = new DataView(out.buffer);
          v.setUint16(2, 0, false); // read-write
          v.setUint16(18, 1, false); // volId = 1
          v.setUint32(20, 4096, false);
          v.setUint32(24, 8192, false);
          return { payload: out };
        }
        if (afpOp === AFP_CMD.openFork) {
          const out = new Uint8Array(8);
          const v = new DataView(out.buffer);
          v.setUint16(2, 42, false);
          v.setUint32(4, 5, false);
          return { payload: out };
        }
        if (afpOp === AFP_CMD.read) return { payload: new TextEncoder().encode("hello") };
        return { payload: new Uint8Array(0) };
      });

    const probed = await dsiGetServerInfo(makeSock());
    expect(probed.name).toBe("Classic TCP");

    const session = await DsiAfpSession.open(makeSock());
    await session.login(UAM.guest, "", new Uint8Array(0));
    const vols = await session.volumes();
    expect(vols).toEqual([{ name: "Shared", hasPassword: false }]);
    const vol = await session.openVolume("Shared", null);
    expect(vol.id).toBe(1);
    expect(vol.readOnly).toBe(false);
    const { fork, length } = await session.forkOpen(vol.id, 2, "Note.txt", false, ACCESS.read);
    expect(fork).toBe(42);
    expect(length).toBe(5);
    const data = await session.forkRead(fork, 0, 5);
    expect(new TextDecoder().decode(data)).toBe("hello");
    const n = await session.forkWrite(fork, 0, new TextEncoder().encode("world"));
    expect(n).toBe(5);
    expect(new TextDecoder().decode(written[0])).toBe("world");
    await session.forkClose(fork);
    await session.closeVolume(vol.id);
    await session.disconnect();
    expect(session.closed).toBe(true);
  });
});
