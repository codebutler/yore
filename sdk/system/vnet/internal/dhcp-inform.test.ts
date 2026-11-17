import { loadTcpipTestModule, type TcpipTestModule } from "./tcpip-test.ts";
import { fixturePromise } from "../../../std/testing/promise.ts";
// Regression: @tcpip/dhcp must handle DHCPINFORM (and DHCPDECLINE) instead of
// throwing "unsupported dhcp client message type: INFORM". Windows guests send
// INFORM after they already have an IP to refresh DNS/router options
// (RFC 2131 §4.3.5). Fix is a source-level patch — see vendor/tcpip/JS-PATCH.md.

import { test, expect, beforeAll } from "bun:test";
import { dhcpServeOptions, DEFAULT_CONFIG } from "./config.ts";
import { promiseFrom } from "../../../std/promise.ts";

const DHCP_SERVER_PORT = 67;
const DHCP_CLIENT_PORT = 68;
const MSG = {
  DISCOVER: 1,
  OFFER: 2,
  REQUEST: 3,
  DECLINE: 4,
  ACK: 5,
  NAK: 6,
  RELEASE: 7,
  INFORM: 8,
};
const OPT = { MESSAGE_TYPE: 53, SERVER_IDENTIFIER: 54, END: 255 };

type Datagram = { host: string; port: number; data: Uint8Array };

class AsyncQueue<T> implements AsyncIterable<T> {
  #values: T[] = [];
  #waiters: Array<(value: IteratorResult<T>) => void> = [];
  #closed = false;

  push(value: T) {
    const waiter = this.#waiters.shift();
    if (waiter) {
      waiter({ value, done: false });
      return;
    }
    this.#values.push(value);
  }

  close() {
    this.#closed = true;
    for (const waiter of this.#waiters.splice(0)) {
      waiter({ value: undefined as T, done: true });
    }
  }

  async next(): Promise<IteratorResult<T>> {
    const value = this.#values.shift();
    if (value) return { value, done: false };
    if (this.#closed) return { value: undefined as T, done: true };
    return await new Promise((resolve) => {
      this.#waiters.push(resolve);
    });
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return this;
  }
}

class TestUdpSocket {
  #outgoing = new AsyncQueue<Datagram>();
  #readableController?: ReadableStreamDefaultController<Datagram>;

  readable = new ReadableStream<Datagram>({
    start: (controller) => {
      this.#readableController = controller;
    },
  });
  writable = new WritableStream<Datagram>({
    write: (datagram) => {
      return fixturePromise(() => {
        this.#outgoing.push(datagram);
      });
    },
  });

  receive(data: Uint8Array) {
    this.#readableController?.enqueue({ host: "0.0.0.0", port: DHCP_CLIENT_PORT, data });
  }

  async nextReply(timeoutMs = 500): Promise<Datagram> {
    const result = await Promise.race([
      this.#outgoing.next(),
      new Promise<undefined>((resolve) =>
        setTimeout(() => {
          resolve(undefined);
        }, timeoutMs),
      ),
    ]);
    if (!result || result.done) {
      throw new Error("expected dhcp udp reply");
    }
    return result.value;
  }

  async maybeNextReply(timeoutMs = 80): Promise<Datagram | undefined> {
    const result = await Promise.race([
      this.#outgoing.next(),
      new Promise<undefined>((resolve) =>
        setTimeout(() => {
          resolve(undefined);
        }, timeoutMs),
      ),
    ]);
    if (!result || result.done) return undefined;
    return result.value;
  }
}

class TestDatagramTransport {
  socket = new TestUdpSocket();
  open(options: { port?: number } = {}) {
    return promiseFrom(() => {
      expect(options).toEqual({ port: DHCP_SERVER_PORT });
      return this.socket;
    });
  }
}

function createClientMessage({
  mac,
  type,
  xid = 0x12345678,
  ciaddr = "0.0.0.0",
}: {
  mac: string;
  type: number;
  xid?: number;
  ciaddr?: string;
}) {
  const data = new Uint8Array(260);
  const view = new DataView(data.buffer);
  view.setUint8(0, 1); // BOOTREQUEST
  view.setUint8(1, 1); // Ethernet
  view.setUint8(2, 6); // hlen
  view.setUint32(4, xid);
  data.set(ciaddr.split(".").map(Number), 12);
  data.set(
    mac.split(":").map((part) => Number.parseInt(part, 16)),
    28,
  );
  view.setUint32(236, 0x63825363); // magic cookie

  let offset = 240;
  data[offset++] = OPT.MESSAGE_TYPE;
  data[offset++] = 1;
  data[offset++] = type;
  data[offset++] = OPT.END;
  return data.slice(0, offset);
}

function parseMessageType(data: Uint8Array): number | undefined {
  let t = 240;
  while (t < data.length) {
    const code = data[t];
    if (code === OPT.END) break;
    if (code === 0) {
      t += 1;
      continue;
    }
    const len = data[t + 1];
    if (len === undefined) return undefined;
    if (code === OPT.MESSAGE_TYPE && len === 1) return data[t + 2];
    t += 2 + len;
  }
  return undefined;
}

let createDhcp: TcpipTestModule["createDhcp"];

beforeAll(async () => {
  ({ createDhcp } = await loadTcpipTestModule());
});

test("DHCP INFORM replies with ACK (no throw) and unicasts to ciaddr", async () => {
  const transport = new TestDatagramTransport();
  // createDhcp(udp).serve(options) — our fake transport is the udp surface (open → socket).
  const dhcp = await createDhcp(transport);
  await dhcp.serve(dhcpServeOptions(DEFAULT_CONFIG));

  const errors: unknown[] = [];
  const orig = console.error;
  console.error = (...args: unknown[]) => {
    errors.push(args);
  };
  try {
    const ciaddr = "10.0.2.100";
    transport.socket.receive(
      createClientMessage({
        mac: "52:54:00:cb:02:01",
        type: MSG.INFORM,
        ciaddr,
      }),
    );
    const reply = await transport.socket.nextReply();
    expect(reply.host).toBe(ciaddr);
    expect(reply.port).toBe(DHCP_CLIENT_PORT);
    expect(parseMessageType(reply.data)).toBe(MSG.ACK);
    // yiaddr (offset 16) must be 0.0.0.0 — INFORM assigns no address
    expect([...reply.data.subarray(16, 20)]).toEqual([0, 0, 0, 0]);
    expect(errors).toEqual([]);
  } finally {
    console.error = orig;
  }
});

test("DHCP DECLINE does not throw or reply", async () => {
  const transport = new TestDatagramTransport();
  const dhcp = await createDhcp(transport);
  await dhcp.serve(dhcpServeOptions(DEFAULT_CONFIG));

  const errors: unknown[] = [];
  const orig = console.error;
  console.error = (...args: unknown[]) => {
    errors.push(args);
  };
  try {
    transport.socket.receive(
      createClientMessage({
        mac: "52:54:00:cb:02:02",
        type: MSG.DECLINE,
      }),
    );
    const reply = await transport.socket.maybeNextReply();
    expect(reply).toBeUndefined();
    expect(errors).toEqual([]);
  } finally {
    console.error = orig;
  }
});
