// A native connection is only as good as the certificate its other end shows.
// The other end here is a DTLS client of its own (openssl) behind the few STUN
// and SCTP answers a connection needs, so it can show a certificate or none.
// Needs scripts/native/build-rtc.mjs's library, YORE_RTC_LIBRARY, and openssl.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connectionPrints, watchedPeerConnection } from "../../sdk/platform/connection-prints.ts";
import { nativePeerConnectionClass } from "../../sdk/platform/native/rtc/peer-connection.ts";

const library = process.env.YORE_RTC_LIBRARY ?? "";
const native = library && Bun.which("openssl") ? test : test.skip;
const UFRAG = "yore";
const PASSWORD = "yoreyoreyoreyoreyoreyore";

let folder = "";
let fingerprint = "";
beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), "yore-rtc-certificate-"));
  if (!library) return;
  const run = (...args: string[]) =>
    Bun.spawnSync(["openssl", ...args], { cwd: folder, stderr: "ignore" }).stdout.toString();
  run("ecparam", "-name", "prime256v1", "-genkey", "-noout", "-out", "key.pem");
  run(..."req -new -x509 -key key.pem -subj /CN=yore -days 2 -out cert.pem".split(" "));
  const print = run(..."x509 -in cert.pem -noout -fingerprint -sha256".split(" "));
  fingerprint = (print.split("=")[1] ?? "").trim();
});
afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});

const bytes = (...parts: (readonly number[] | Uint8Array)[]) =>
  Uint8Array.from(parts.flatMap((part) => [...part]));
const u16 = (value: number) => [(value >> 8) & 255, value & 255];
const u32 = (value: number) => [...u16(value >>> 16), ...u16(value)];

function crc32(data: Uint8Array, polynomial: number): number {
  let crc = ~0;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? polynomial : 0);
  }
  return ~crc >>> 0;
}

/** Yes to a connectivity check (RFC 8489), from `port` on this computer. */
function stunAnswer(request: Uint8Array, port: number): Uint8Array {
  const address = [0, 1, ...u16(port ^ 0x2112), 127 ^ 0x21, 0x12, 0xa4, 1 ^ 0x42];
  const head = (length: number) => bytes(u16(0x0101), u16(length), request.subarray(4, 20));
  const mapped = bytes(u16(0x0020), u16(8), address);
  const mac = createHmac("sha1", PASSWORD).update(bytes(head(12 + 24), mapped));
  const signed = bytes(mapped, u16(0x0008), u16(20), new Uint8Array(mac.digest()));
  const whole = bytes(head(12 + 24 + 8), signed);
  return bytes(whole, u16(0x8028), u16(4), u32((crc32(whole, 0xedb88320) ^ 0x5354554e) >>> 0));
}

const OWN_TAG = 0x59_4f_52_45;
/** What a peer answers to begin an SCTP association (RFC 9260) and to open the
 *  data channel it is asked for (RFC 8832), or null. */
function sctpAnswer(packet: Uint8Array, tag: { theirs: number }): Uint8Array | null {
  const view = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
  const reply = (...chunks: Uint8Array[]) => {
    const out = bytes(u16(5000), u16(5000), u32(tag.theirs), u32(0), ...chunks);
    new DataView(out.buffer).setUint32(8, crc32(out, 0x82f63b78), true);
    return out;
  };
  for (let at = 12; at + 4 <= packet.length; at += (view.getUint16(at + 2) + 3) & ~3) {
    if (!view.getUint16(at + 2)) break;
    const kind = packet[at];
    if (kind === 1) {
      tag.theirs = view.getUint32(at + 4);
      const own = bytes(u32(OWN_TAG), u32(1 << 20), u16(16), u16(16), u32(1));
      return reply(bytes([2, 0], u16(28), own, u16(7), u16(8), u32(1)));
    }
    if (kind === 10) return reply(bytes([11, 0], u16(4)));
    if (kind === 0 && packet[at + 16] === 3) {
      const received = bytes([3, 0], u16(16), u32(view.getUint32(at + 4)), u32(1 << 20), u32(0));
      const stream = u16(view.getUint16(at + 8));
      return reply(received, bytes([0, 3], u16(17), u32(1), stream, u16(0), u32(50), [2, 0, 0, 0]));
    }
  }
  return null;
}

/** The other end of `connection`, which shows its certificate or none. */
async function answerFor(kind: "offer" | "answer", shows: boolean) {
  let far: { port: number; address: string } | null = null;
  let client: { port: number; address: string } | null = null;
  const tag = { theirs: 0 };
  let dtls: Bun.Subprocess<"pipe", "pipe", "ignore"> | null = null;
  // openssl's own socket; what it says goes out where the checks came from.
  const inner = await Bun.udpSocket({
    hostname: "127.0.0.1",
    socket: {
      data(_, data, port, address) {
        client = { port, address };
        if (far) outer.send(data, far.port, far.address);
      },
    },
  });
  const outer = await Bun.udpSocket({
    hostname: "127.0.0.1",
    socket: {
      data(socket, data, port, address) {
        if (Number(data[0]) < 4) {
          if (data[0] === 0 && data[1] === 1) socket.send(stunAnswer(data, port), port, address);
          far = { port, address };
          dtls ??= talk();
        } else if (client) inner.send(data, client.port, client.address);
      },
    },
  });
  const talk = () => {
    const process = Bun.spawn(
      [
        "openssl",
        ..."s_client -dtls1_2 -quiet -connect".split(" "),
        `127.0.0.1:${String(inner.port)}`,
        ...(shows ? ["-cert", "cert.pem", "-key", "key.pem"] : []),
      ],
      { cwd: folder, stdin: "pipe", stdout: "pipe", stderr: "ignore" },
    );
    void (async () => {
      for await (const packet of process.stdout) {
        const said = sctpAnswer(packet, tag);
        if (!said) continue;
        void process.stdin.write(said);
        void process.stdin.flush();
      }
    })();
    return process;
  };
  const sdp = [
    "v=0",
    "o=- 1 1 IN IP4 127.0.0.1",
    "s=-",
    "t=0 0",
    "a=ice-lite",
    "a=group:BUNDLE 0",
    `m=application ${String(outer.port)} UDP/DTLS/SCTP webrtc-datachannel`,
    "c=IN IP4 127.0.0.1",
    "a=mid:0",
    "a=sendrecv",
    `a=ice-ufrag:${UFRAG}`,
    `a=ice-pwd:${PASSWORD}`,
    `a=fingerprint:sha-256 ${fingerprint}`,
    "a=setup:active",
    "a=sctp-port:5000",
    "a=max-message-size:262144",
    `a=candidate:1 1 UDP 2130706431 127.0.0.1 ${String(outer.port)} typ host`,
    "a=end-of-candidates",
    "",
  ].join("\r\n");
  return {
    description: { type: kind, sdp } as const,
    /** Whether anything came through the encryption, which is after the handshake. */
    finished: () => tag.theirs !== 0,
    stop() {
      dtls?.kill();
      inner.close();
      outer.close();
    },
  };
}

/** Connects to such an end, and says how the connection fares. */
async function meet(kind: "offer" | "answer", shows: boolean) {
  const PeerConnection = watchedPeerConnection(nativePeerConnectionClass(library));
  const connection = new PeerConnection();
  const states: string[] = [];
  const channelOpen = { seen: false };
  connection.onconnectionstatechange = () => states.push(connection.connectionState);
  const other = await answerFor(kind, shows);
  try {
    const channel = connection.createDataChannel("data");
    channel.onopen = () => (channelOpen.seen = true);
    if (kind === "answer") await connection.setLocalDescription();
    await connection.setRemoteDescription(other.description);
    if (kind === "offer") await connection.setLocalDescription();
    const end = performance.now() + 20_000;
    while (!channelOpen.seen && connection.connectionState !== "failed" && performance.now() < end)
      await Bun.sleep(10);
    await Bun.sleep(200);
    return {
      finished: other.finished(),
      opened: channelOpen.seen,
      states,
      channel: channel.readyState,
      prints: await connectionPrints(connection),
    };
  } finally {
    connection.close();
    other.stop();
  }
}

for (const kind of ["offer", "answer"] as const) {
  native(
    `the certificate an ${kind} names, shown, connects`,
    async () => {
      const met = await meet(kind, true);
      expect(met).toMatchObject({ finished: true, opened: true, channel: "open" });
      expect(met.states.at(-1)).toBe("connected");
      const [hash, value] = ["sha-256", fingerprint.replaceAll(":", "").toLowerCase()];
      expect(met.prints?.theirs).toEqual([`${hash} ${value}`]);
    },
    40_000,
  );

  native(
    `an end that shows none of what its ${kind} names gets no connection`,
    async () => {
      const met = await meet(kind, false);
      expect(met).toMatchObject({ finished: true, opened: false, prints: null });
      expect(met.channel).not.toBe("open");
      expect(met.states).not.toContain("connected");
      expect(met.states.at(-1)).toBe("failed");
    },
    40_000,
  );
}
