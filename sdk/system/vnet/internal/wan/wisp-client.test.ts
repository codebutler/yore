import { required as requireFixture } from "../../../../std/testing/required.ts";
import { test, expect } from "bun:test";
import {
  encodeConnect,
  encodeData,
  encodeClose,
  encodeInfo,
  parseInfo,
  encodePasswordAuth,
  parseWispFrame,
  WispClient,
  WISP_TYPE,
  WISP_STREAM_TYPE,
  WISP_CLOSE,
  WISP_EXT,
  type WispExtension,
  type WispSocket,
  type WispTimers,
} from "./wisp-client.ts";

// A server-only CONTINUE frame (the client never encodes these).
function encodeContinue(streamId: number, bufferRemaining: number): Uint8Array {
  const frame = new Uint8Array(9);
  const view = new DataView(frame.buffer);
  view.setUint8(0, WISP_TYPE.CONTINUE);
  view.setUint32(1, streamId, true);
  view.setUint32(5, bufferRemaining, true);
  return frame;
}

/** Find the last INFO (PROTOEXT) frame the client sent and decode it. */
function lastInfo(sent: Uint8Array[]): ReturnType<typeof parseInfo> | null {
  const frame = sent.filter((f) => f[0] === WISP_TYPE.PROTOEXT).at(-1);
  return frame ? parseInfo(frame) : null;
}

class FakeSocket implements WispSocket {
  binaryType = "blob";
  sent: Uint8Array[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: ArrayBuffer }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;

  send(data: Uint8Array): void {
    this.sent.push(new Uint8Array(data));
  }
  close(): void {
    this.closed = true;
  }

  // --- test drivers ---
  open(): void {
    this.onopen?.();
  }
  deliver(frame: Uint8Array): void {
    const copy = frame.slice();
    this.onmessage?.({ data: copy.buffer });
  }
  drop(): void {
    this.onclose?.();
  }
}

function makeTimers() {
  let pending: (() => void) | null = null;
  const timers: WispTimers = {
    set: (fn) => {
      pending = fn;
      return 1 as unknown as ReturnType<typeof setTimeout>;
    },
    clear: () => {
      pending = null;
    },
  };
  return {
    timers,
    fire: () => pending?.(),
    get pending() {
      return pending;
    },
  };
}

test("encodeConnect is byte-exact for TCP and UDP", () => {
  const tcp = encodeConnect(5, WISP_STREAM_TYPE.TCP, "example.com", 80);
  const host = [...new TextEncoder().encode("example.com")];
  expect([...tcp]).toEqual([
    WISP_TYPE.CONNECT,
    5,
    0,
    0,
    0, // stream id, little-endian
    WISP_STREAM_TYPE.TCP,
    80,
    0, // port 80, little-endian
    ...host,
  ]);

  const udp = encodeConnect(258, WISP_STREAM_TYPE.UDP, "a.b", 53);
  expect([...udp.subarray(0, 8)]).toEqual([
    WISP_TYPE.CONNECT,
    2,
    1,
    0,
    0, // 258 = 0x0102 little-endian
    WISP_STREAM_TYPE.UDP,
    53,
    0,
  ]);
});

test("encodeData / encodeClose are byte-exact and parse back", () => {
  const data = encodeData(7, new Uint8Array([1, 2, 3]));
  expect([...data]).toEqual([WISP_TYPE.DATA, 7, 0, 0, 0, 1, 2, 3]);
  const pd = parseWispFrame(data);
  expect(pd.type).toBe(WISP_TYPE.DATA);
  expect(pd.streamId).toBe(7);
  expect([...(pd.data ?? [])]).toEqual([1, 2, 3]);

  const close = encodeClose(9, WISP_CLOSE.VOLUNTARY);
  expect([...close]).toEqual([WISP_TYPE.CLOSE, 9, 0, 0, 0, WISP_CLOSE.VOLUNTARY]);
  const pc = parseWispFrame(close);
  expect(pc.reason).toBe(WISP_CLOSE.VOLUNTARY);

  const pk = parseWispFrame(encodeContinue(3, 128));
  expect(pk.type).toBe(WISP_TYPE.CONTINUE);
  expect(pk.streamId).toBe(3);
  expect(pk.bufferRemaining).toBe(128);
});

test("a CONTINUE releases DATA buffered while the window was exhausted", () => {
  const sock = new FakeSocket();
  const client = new WispClient({ url: "wss://x", connect: () => sock, initialBuffer: 1 });
  sock.open();

  const s = client.open("tcp", "host", 80);
  const idBytes = [s.streamId, 0, 0, 0];
  s.send(new Uint8Array([0xa]));
  s.send(new Uint8Array([0xb]));
  s.send(new Uint8Array([0xc]));

  // CONNECT + exactly one DATA (window was 1); the other two are queued.
  expect(sock.sent.map((f) => f[0])).toEqual([WISP_TYPE.CONNECT, WISP_TYPE.DATA]);
  expect([...sock.sent[1]]).toEqual([WISP_TYPE.DATA, ...idBytes, 0xa]);

  sock.deliver(encodeContinue(s.streamId, 2)); // replenish by 2
  expect(sock.sent.map((f) => f[0])).toEqual([
    WISP_TYPE.CONNECT,
    WISP_TYPE.DATA,
    WISP_TYPE.DATA,
    WISP_TYPE.DATA,
  ]);
  expect([...sock.sent[2]]).toEqual([WISP_TYPE.DATA, ...idBytes, 0xb]);
  expect([...sock.sent[3]]).toEqual([WISP_TYPE.DATA, ...idBytes, 0xc]);
});

test("incoming DATA reaches the stream; CLOSE frees it", () => {
  const sock = new FakeSocket();
  const client = new WispClient({ url: "wss://x", connect: () => sock });
  sock.open();

  const s = client.open("tcp", "host", 80);
  const got: number[][] = [];
  let closedReason: number | null = null;
  s.onData = (d) => got.push([...d]);
  s.onClose = (r) => (closedReason = r);

  sock.deliver(encodeData(s.streamId, new Uint8Array([9, 9])));
  expect(got).toEqual([[9, 9]]);

  sock.deliver(encodeClose(s.streamId, WISP_CLOSE.VOLUNTARY));
  expect(closedReason).toBe(WISP_CLOSE.VOLUNTARY);

  // After CLOSE the stream is gone: further DATA is dropped, sends are no-ops.
  sock.deliver(encodeData(s.streamId, new Uint8Array([7])));
  expect(got).toEqual([[9, 9]]);
  const before = sock.sent.length;
  s.send(new Uint8Array([1]));
  expect(sock.sent.length).toBe(before);
});

test("frames sent before the socket opens are flushed on open", () => {
  const sock = new FakeSocket();
  const client = new WispClient({ url: "wss://x", connect: () => sock });
  // Not opened yet.
  client.open("tcp", "host", 80);
  expect(sock.sent.length).toBe(0);
  expect(client.connected).toBe(false);

  sock.open();
  expect(client.connected).toBe(true);
  expect(sock.sent.map((f) => f[0])).toEqual([WISP_TYPE.CONNECT]);
});

test("a socket drop fails live streams and schedules a reconnect", () => {
  const sockets: FakeSocket[] = [];
  const connect = () => {
    const s = new FakeSocket();
    sockets.push(s);
    return s;
  };
  const { timers, fire } = makeTimers();
  const client = new WispClient({ url: "wss://x", connect, timers });
  sockets[0].open();

  const s = client.open("tcp", "host", 80);
  let reason: number | null = null;
  s.onClose = (r) => (reason = r);

  sockets[0].drop();
  expect(reason).toBe(WISP_CLOSE.NETWORK_ERROR);
  expect(client.connected).toBe(false);

  fire(); // the reconnect timer
  expect(sockets.length).toBe(2); // a fresh socket was created
});

test("onReady fires true on open and false on an unexpected drop", () => {
  const sock = new FakeSocket();
  const { timers } = makeTimers();
  const events: boolean[] = [];
  const client = new WispClient({
    url: "wss://x",
    connect: () => sock,
    timers,
    onReady: (r) => events.push(r),
  });
  expect(events).toEqual([]); // not yet open
  sock.open();
  expect(events).toEqual([true]);
  expect(client.connected).toBe(true);
  sock.drop();
  expect(events).toEqual([true, false]);
});

test("destroy() cancels reconnect and closes the socket", () => {
  const sock = new FakeSocket();
  const { timers, pending } = makeTimers();
  const client = new WispClient({ url: "wss://x", connect: () => sock, timers });
  sock.open();
  client.destroy();
  expect(sock.closed).toBe(true);
  expect(pending).toBe(null);
});

test("a lazy client dials on the first stream, not at construction", () => {
  const sockets: FakeSocket[] = [];
  const connect = () => {
    const s = new FakeSocket();
    sockets.push(s);
    return s;
  };
  const client = new WispClient({ url: "wss://x", connect, lazy: true });
  expect(sockets.length).toBe(0);
  expect(client.idle).toBe(true);

  client.open("tcp", "host", 80);
  expect(sockets.length).toBe(1);
  expect(client.idle).toBe(false);
  sockets[0].open();
  expect(sockets[0].sent.map((f) => f[0])).toEqual([WISP_TYPE.CONNECT]);

  // A second stream reuses the socket.
  client.open("udp", "host", 53);
  expect(sockets.length).toBe(1);
});

test("a lazy client redials at most once per reconnectMs, and only on demand", () => {
  const sockets: FakeSocket[] = [];
  const connect = () => {
    const s = new FakeSocket();
    sockets.push(s);
    return s;
  };
  const t = makeTimers();
  const client = new WispClient({ url: "wss://x", connect, timers: t.timers, lazy: true });
  client.open("tcp", "host", 80);
  sockets[0].drop(); // the relay was unreachable

  // A guest retrying during the gate does not dial again.
  client.open("tcp", "host", 80);
  client.open("tcp", "host", 80);
  expect(sockets.length).toBe(1);

  t.fire(); // the gate expires with streams waiting: one redial
  expect(sockets.length).toBe(2);
  sockets[1].open();
  expect(sockets[1].sent.filter((f) => f[0] === WISP_TYPE.CONNECT).length).toBe(2);

  // A drop with nothing waiting goes idle once the gate expires.
  sockets[1].drop();
  t.fire();
  expect(sockets.length).toBe(2);
  expect(client.idle).toBe(true);
});

// ── Wisp v2 ────────────────────────────────────────────────────────────────

// Build a server INFO frame from a version + extension list (same wire format
// as the client's, so encodeInfo is the honest fixture).
const serverInfo = (exts: WispExtension[] = []) => encodeInfo(2, 0, exts);

test("encodeInfo / parseInfo round-trip; encodePasswordAuth is byte-exact", () => {
  const exts: WispExtension[] = [
    { id: WISP_EXT.UDP, payload: new Uint8Array(0) },
    { id: WISP_EXT.MOTD, payload: new TextEncoder().encode("hi") },
  ];
  const frame = encodeInfo(2, 1, exts);
  // [type][stream 0][major 2][minor 1] then the two entries.
  expect([...frame.subarray(0, 7)]).toEqual([WISP_TYPE.PROTOEXT, 0, 0, 0, 0, 2, 1]);
  const info = parseInfo(frame);
  expect(info.major).toBe(2);
  expect(info.minor).toBe(1);
  expect(info.extensions.map((e) => e.id)).toEqual([WISP_EXT.UDP, WISP_EXT.MOTD]);
  expect([...info.extensions[0].payload]).toEqual([]);
  expect(new TextDecoder().decode(info.extensions[1].payload)).toBe("hi");

  // password-auth client payload: [userLen][user][pass].
  const auth = encodePasswordAuth("bob", "s3cret");
  expect([...auth]).toEqual([
    3,
    ...new TextEncoder().encode("bob"),
    ...new TextEncoder().encode("s3cret"),
  ]);
});

test("v2: server INFO → client INFO(UDP) → accept CONTINUE marks ready and flushes", () => {
  let offered: string[] | undefined;
  const sock = new FakeSocket();
  const client = new WispClient({
    url: "wss://x",
    wispVersion: 2,
    connect: (_url, subprotocols) => {
      offered = subprotocols;
      return sock;
    },
  });
  expect(offered).toEqual(["wisp-v2"]); // v2 is opted into via the subprotocol

  // A CONNECT issued before the handshake completes is queued, not sent.
  client.open("tcp", "host", 80);
  sock.open();
  expect(client.connected).toBe(false);
  expect(sock.sent.length).toBe(0);

  // Server INFO (no auth) → the client replies with its own INFO advertising UDP.
  sock.deliver(serverInfo([{ id: WISP_EXT.UDP, payload: new Uint8Array(0) }]));
  const reply = lastInfo(sock.sent);
  expect(reply?.major).toBe(2);
  expect(reply?.extensions.map((e) => e.id)).toEqual([WISP_EXT.UDP]);
  expect(client.connected).toBe(false); // still awaiting the accept

  // Accept → ready, and the queued CONNECT flushes.
  sock.deliver(encodeContinue(0, 64));
  expect(client.connected).toBe(true);
  expect(sock.sent.some((f) => f[0] === WISP_TYPE.CONNECT)).toBe(true);
});

test("v2: server requires password auth → client INFO carries the credentials", () => {
  const sock = new FakeSocket();
  const client = new WispClient({
    url: "wss://x",
    wispVersion: 2,
    auth: { username: "alice", password: "hunter2" },
    connect: () => sock,
  });
  sock.open();
  // Server INFO with password-auth required (payload [1]).
  sock.deliver(serverInfo([{ id: WISP_EXT.PASSWORD, payload: new Uint8Array([1]) }]));

  const reply = lastInfo(sock.sent);
  const passExt = reply?.extensions.find((e) => e.id === WISP_EXT.PASSWORD);
  expect(passExt).toBeTruthy();
  expect([...requireFixture(passExt, "wisp-client.test.ts:375: expected passExt").payload]).toEqual(
    [...encodePasswordAuth("alice", "hunter2")],
  );

  sock.deliver(encodeContinue(0, 32));
  expect(client.connected).toBe(true);
});

test("v2: server requires auth but no credentials → the socket is closed", () => {
  const sock = new FakeSocket();
  const client = new WispClient({ url: "wss://x", wispVersion: 2, connect: () => sock });
  sock.open();
  sock.deliver(serverInfo([{ id: WISP_EXT.PASSWORD, payload: new Uint8Array([1]) }]));
  expect(sock.closed).toBe(true);
  expect(client.connected).toBe(false);
  expect(lastInfo(sock.sent)).toBe(null); // never sent an INFO reply
});

test("v2 requested but the server sends CONTINUE first → falls back to v1", () => {
  const sock = new FakeSocket();
  const client = new WispClient({ url: "wss://x", wispVersion: 2, connect: () => sock });
  client.open("tcp", "host", 80);
  sock.open();
  expect(client.connected).toBe(false); // v2 waits for the first frame

  sock.deliver(encodeContinue(0, 128)); // v1 opening frame
  expect(client.connected).toBe(true);
  expect(lastInfo(sock.sent)).toBe(null); // no INFO reply in the v1 fallback
  expect(sock.sent.some((f) => f[0] === WISP_TYPE.CONNECT)).toBe(true);
});

test("a stream-0 CLOSE (connection rejected) tears down the socket", () => {
  const sock = new FakeSocket();
  const client = new WispClient({ url: "wss://x", wispVersion: 2, connect: () => sock });
  sock.open();
  sock.deliver(serverInfo([{ id: WISP_EXT.PASSWORD, payload: new Uint8Array([0]) }]));
  // Server rejects post-handshake (e.g. policy) with a stream-0 CLOSE.
  sock.deliver(encodeClose(0, 0x2b));
  expect(sock.closed).toBe(true);
  expect(client.connected).toBe(false);
});

test("v2 server MOTD is exposed via serverMotd", () => {
  const sock = new FakeSocket();
  const client = new WispClient({ url: "wss://x", wispVersion: 2, connect: () => sock });
  sock.open();
  sock.deliver(serverInfo([{ id: WISP_EXT.MOTD, payload: new TextEncoder().encode("Welcome") }]));
  expect(client.serverMotd).toBe("Welcome");
});
