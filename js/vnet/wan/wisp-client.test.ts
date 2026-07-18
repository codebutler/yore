import { test, expect } from "bun:test";
import {
  encodeConnect,
  encodeData,
  encodeClose,
  parseWispFrame,
  WispClient,
  WISP_TYPE,
  WISP_STREAM_TYPE,
  WISP_CLOSE,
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
