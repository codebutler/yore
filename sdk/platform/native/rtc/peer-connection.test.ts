import { required as requireFixture } from "../../../std/testing/required.ts";
// The native RTCPeerConnection over libdatachannel, in one process: two
// connections on loopback, first through the plain W3C calls, then with
// Trystero's own peer (the code YoreNet runs) on both ends. Needs the library
// scripts/native/build-rtc.mjs builds: YORE_RTC_LIBRARY=<cache>/lib/libyore-rtc.dylib.
import { expect, test } from "bun:test";
import type { PeerHandle, BaseRoomConfig } from "@trystero-p2p/core";
import { iceServerUrls, nativePeerConnectionClass } from "./peer-connection.ts";

const library = process.env.YORE_RTC_LIBRARY;
const native = library ? test : test.skip;

const until = async (what: string, ready: () => boolean, ms = 10_000) => {
  const end = performance.now() + ms;
  while (!ready()) {
    if (performance.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await Bun.sleep(5);
  }
};

test("ICE servers become libdatachannel's URLs, credentials encoded", () => {
  expect(
    iceServerUrls([
      { urls: "stun:stun.l.google.com:19302" },
      {
        urls: ["turn:relay.example:443?transport=tcp", "turns:relay.example:443"],
        username: "a b",
        credential: "p@ss",
      },
      { urls: "https:not-ice" },
    ]),
  ).toEqual([
    "stun:stun.l.google.com:19302",
    "turn:a%20b:p%40ss@relay.example:443?transport=tcp",
    "turns:a%20b:p%40ss@relay.example:443",
  ]);
});

native("two native connections negotiate and exchange data on loopback", async () => {
  const PeerConnection = nativePeerConnectionClass(
    requireFixture(library, "peer-connection.test.ts:38: expected library"),
  );
  const a = new PeerConnection();
  const b = new PeerConnection();
  try {
    a.onicecandidate = (e) => void b.addIceCandidate(e.candidate);
    b.onicecandidate = (e) => void a.addIceCandidate(e.candidate);
    const channel = a.createDataChannel("data");
    channel.binaryType = "arraybuffer";
    const receivedChannel: { current: RTCDataChannel | null } = { current: null };
    const received: unknown[] = [];
    b.ondatachannel = ({ channel: remote }) => {
      receivedChannel.current = remote;
      remote.binaryType = "arraybuffer";
      remote.onmessage = (e) => received.push(e.data);
    };
    await a.setLocalDescription();
    expect(a.signalingState).toBe("have-local-offer");
    expect(a.localDescription?.type).toBe("offer");
    await b.setRemoteDescription(
      requireFixture(a.localDescription, "peer-connection.test.ts:56: expected a.localDescription"),
    );
    expect(b.signalingState).toBe("have-remote-offer");
    await b.setLocalDescription();
    expect(b.localDescription?.type).toBe("answer");
    await a.setRemoteDescription(
      requireFixture(b.localDescription, "peer-connection.test.ts:60: expected b.localDescription"),
    );
    expect(a.signalingState).toBe("stable");
    await until(
      "the channel to open",
      () => channel.readyState === "open" && receivedChannel.current !== null,
    );
    expect(a.connectionState).toBe("connected");
    channel.send(new Uint8Array([1, 2, 3]));
    channel.send("text");
    await until("both messages", () => received.length === 2);
    expect(new Uint8Array(received[0] as ArrayBuffer)).toEqual(new Uint8Array([1, 2, 3]));
    expect(received[1]).toBe("text");
    const answered: unknown[] = [];
    channel.onmessage = (e) => answered.push(e.data);
    requireFixture(receivedChannel.current, "peer-connection.test.ts:71: expected incoming").send(
      new Uint8Array(20_000).fill(7),
    );
    await until("the reply", () => answered.length === 1);
    expect((answered[0] as ArrayBuffer).byteLength).toBe(20_000);
    let closed = false;
    requireFixture(
      receivedChannel.current,
      "peer-connection.test.ts:75: expected incoming",
    ).onclose = () => (closed = true);
    a.close();
    expect(a.connectionState).toBe("closed");
    expect(channel.readyState).not.toBe("open");
    await until("the far side to see the close", () => closed);
  } finally {
    a.close();
    b.close();
  }
});

native("Trystero's own peer connects over the native class", async () => {
  // The exact peer logic YoreNet runs (perfect negotiation, trickled
  // candidates, rollback on glare), with the native class as its polyfill.
  const { default: makePeer } =
    // This internal entry has no declaration file; its returned handle and options
    // are the same published types used by the pinned package's room implementation.
    (await import("../../../../node_modules/@trystero-p2p/core/dist/peer.mjs")) as {
      default: (
        initiator: boolean,
        options: Pick<BaseRoomConfig, "rtcPolyfill" | "rtcConfig">,
      ) => PeerHandle;
    };
  const rtcPolyfill = nativePeerConnectionClass(
    requireFixture(library, "peer-connection.test.ts:91: expected library"),
  );
  const options = { rtcPolyfill, rtcConfig: { iceServers: [] } };
  const host = makePeer(true, options);
  const guest = makePeer(false, options);
  const opened: string[] = [];
  const data: Uint8Array[] = [];
  try {
    host.setHandlers({
      signal: (signal) => void guest.signal(signal),
      connect: () => opened.push("host"),
      data: (bytes: ArrayBuffer) => data.push(new Uint8Array(bytes)),
    });
    guest.setHandlers({
      signal: (signal) => void host.signal(signal),
      connect: () => opened.push("guest"),
    });
    const offer = await host.getOffer();
    expect(offer?.type).toBe("offer");
    await until("both ends to connect", () => opened.length === 2);
    guest.sendData(new Uint8Array([9, 8, 7]));
    await until("data from the guest", () => data.length === 1);
    expect(data[0]).toEqual(new Uint8Array([9, 8, 7]));
  } finally {
    host.destroy();
    guest.destroy();
  }
});
