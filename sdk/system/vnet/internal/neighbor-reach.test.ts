// What another computer on YoreNet can reach on this one. The real network is
// up with everything that listens on it; the neighbor is a second TCP/IP stack
// of its own, joined to it by the overlay transport as two desktops are.

import { afterAll, afterEach, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { APP_TABLE } from "../../../../shell/app-table.ts";
import { bindLifecycleHost } from "../../../platform/lifecycle.ts";
import { bindAppRuntime } from "../../apps.ts";
import * as dialog from "../../dialog.ts";
import { bindIdentityPersistence } from "../../identity/internal/identity-persistence.ts";
import * as vnet from "../../vnet.ts";
import * as Socket from "../../../net/socket.ts";
import { bindFileSystem } from "../../files/internal/files-binding.ts";
import { startSshTcp, stopSshTcp } from "../../shell-server/internal/ssh.ts";
import { startTelnetTcp } from "../../shell-server/internal/tcp.ts";
import { wireSmb } from "../../smb/internal/wiring.ts";
import {
  setDocumentRendererForTests,
  setNetWebForTests,
  setSelfKeyForTests,
} from "../../web/internal/proxy.ts";
import { resetGuestServicesForTests } from "./guest-services.ts";
import { createOverlayTransport } from "./overlay/transport.ts";
import * as services from "./services.ts";
import { loadTcpipTestModule, type NetworkStack } from "./tcpip-test.ts";
import { formatIp } from "./wan/codecs.ts";
import { injectYoreNetPacket, setYoreNetOutbound } from "./yorenet-tun.ts";
import { hostLanAddress, IDENTITY_YORE, splitPubkeyDnsLabels, toIpv6 } from "./yore6-addr.ts";

const ME = "a1b2c3d4e5f6789012345678abcdef01a1b2c3d4e5f6789012345678abcdef01";
const NEIGHBOR = "ffeeddccbbaa99887766554433221100ffeeddccbbaa99887766554433221100";
const NEIGHBOR_NODE = toIpv6(IDENTITY_YORE, NEIGHBOR);
const NEIGHBOR_GATEWAY = hostLanAddress(IDENTITY_YORE, NEIGHBOR);
const MY_NODE = toIpv6(IDENTITY_YORE, ME);
const MY_GATEWAY = hostLanAddress(IDENTITY_YORE, ME);
const labels = splitPubkeyDnsLabels(ME);
const MY_SITE = `mypc-${labels.a}.${labels.b}.yore.internal`;
/** What a browser says of a form in the site's own page. */
const FROM_MY_SITE = `Origin: http://${MY_SITE}\r\n`;
/** What it says of a link pressed there. */
const GOING = `Referer: http://${MY_SITE}/\r\nUpgrade-Insecure-Requests: 1\r\nPriority: u=0, i\r\n`;

/** The published site. */
const OPEN = new Set([80, 443]);

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const bytes = (s: string) => new TextEncoder().encode(s);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Waits until it is so; the test's own time limit ends it. */
async function until(so: () => boolean): Promise<void> {
  while (!so()) await sleep(1);
}

/** What `step` comes to. One that takes too long fails, and says which it was,
 *  before the test's own time limit ends it without a word. */
async function named<T>(what: string, step: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`still waiting for ${what}`));
    }, 4_000);
  });
  try {
    return await Promise.race([step, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** The relay to the Internet, as one that nobody reaches: no test here needs
 *  it, and none may depend on what it says. */
class SilentRelay {
  binaryType = "";
  onopen = null;
  onmessage = null;
  onclose = null;
  onerror = null;
  close() {}
  send() {}
}
const RealWebSocket = globalThis.WebSocket;

let neighbor: NetworkStack;
let guest: NetworkStack;
let createStack: Awaited<ReturnType<typeof loadTcpipTestModule>>["createStack"];
let guestPort: ReturnType<typeof vnet.addPort>;
let smb: Awaited<ReturnType<typeof wireSmb>>;
let question: { mockRestore(): void };
let releaseApps = () => {};
let releaseLifecycle = () => {};
let releaseIdentity = () => {};
/** Whether the overlay's packet gate stands before the listeners. */
let gate = true;
const asked: string[] = [];
const programHeard: string[] = [];

/** Connects, sends, and answers with what came back until `wanted` was in it, or
 *  the other end closed. */
async function ask(
  from: NetworkStack,
  host: string,
  port: number,
  send: Uint8Array,
  wanted?: string,
): Promise<string> {
  const conn = await from.tcp.connect({ host, port });
  const writer = conn.writable.getWriter();
  writer.write(send).catch(() => {});
  let out = "";
  const reader = conn.readable.getReader();
  try {
    while (wanted === undefined || !out.includes(wanted)) {
      const { value, done } = await reader.read();
      if (done) break;
      out += text(value);
    }
  } catch {
    // It was cut off: that is all there is.
  }
  reader.cancel().catch(() => {});
  writer.close().catch(() => {});
  return out;
}

const http = (method: string, host: string, path: string, more = "", body = "") =>
  bytes(
    `${method} ${path} HTTP/1.1\r\nHost: ${host}\r\n${more}${
      body ? `Content-Length: ${String(body.length)}\r\n` : ""
    }\r\n${body}`,
  );

beforeAll(async () => {
  globalThis.WebSocket = SilentRelay as never;
  ({ createStack } = await loadTcpipTestModule());
  // The shipped manifests: their ports are what a desktop listens on.
  releaseApps = bindAppRuntime({ APPS: APP_TABLE } as never);
  // The SMB server stores what guests wrote before the page goes.
  releaseLifecycle = bindLifecycleHost({
    isPageHidden: () => false,
    onPageHide: () => () => {},
    onVisibilityChange: () => () => {},
    onUnhandledRejection: () => () => {},
  });
  // Who this computer is, and that it shares a folder: the SMB server reads it.
  releaseIdentity = bindIdentityPersistence({
    getIdentity: () =>
      Promise.resolve({
        nostrPrivKey: new Uint8Array(32).fill(1),
        nostrPubkey: ME,
        screenName: null,
      }),
    setIdentity: () => Promise.resolve(),
    readNeighborIdentity: () =>
      Promise.resolve({
        pubkey: ME,
        hostname: "MyPC",
        sharedPaths: ["/Shared"],
        sharingEnabled: true,
      }),
    writeNeighborIdentity: () => Promise.resolve(),
  });
  vnet.setVnetTestIdentity(ME);
  setSelfKeyForTests(ME);
  setDocumentRendererForTests((html) => html);
  question = spyOn(dialog, "messageDialog").mockImplementation((message) => {
    asked.push(`question ${message}`);
    return Promise.resolve(null);
  });
  setNetWebForTests({
    ensureNetworkForBrowse() {},
    fetchPage: (key, path) => {
      asked.push(`page ${key} ${path}`);
      return Promise.resolve({ body: "<h1>published</h1>" });
    },
    fetchPost: (key, path) => {
      asked.push(`signed post ${key} ${path}`);
      return Promise.resolve({ body: "posted" });
    },
    fetchHead: () => Promise.resolve({ body: "" }),
    getServers: () => [{ hostname: "third", pubkey: "3".repeat(64) }],
  });
  bindFileSystem({
    folder: (name: string) => `/Home/${name}`,
    appDataFolder: (id: string) => `/Home/Library/${id}`,
    isWritablePath: () => true,
    resolveAlias: () => Promise.resolve(null),
    stat: (path: string) => Promise.resolve({ type: "file", path, name: "diary.txt" }),
    readBlob: () => Promise.resolve(new Blob(["my diary"])),
  } as never);

  startTelnetTcp();
  startSshTcp();
  Socket.listen(17001, { label: "a program's" }).onConnection(({ connection }) => {
    programHeard.push("tcp");
    connection.send(bytes("hello from a program"));
  });
  const udp = Socket.listenUdp(17002);
  udp.onDatagram((d) => {
    programHeard.push("udp");
    void udp.send(d.host, d.port, bytes("pong"));
  });
  await vnet.enable({ persist: false });

  // A guest of this computer on the LAN.
  guest = await createStack();
  const tap = await guest.interfaces.createTap({ mac: "52:54:00:cb:77:01", ip: "10.0.2.50/24" });
  await tap.setMtu(1500);
  await tap.addAddress(`${MY_GATEWAY.replace(/::1$/, "::50")}/64`);
  guest.routes.add({ destination: "::/0", via: tap, gateway: "fe80::5054:ff:fecb:1" });
  guestPort = vnet.addPort(tap, { mac: "52:54:00:cb:77:01" });

  // The SMB server listens once a guest is there and a folder is shared.
  smb = await wireSmb(() => {});
  await until(() => services.listServices().filter((s) => s.listening).length >= 19);
});

/** The neighbor: its own stack, with the two YoreNet routes. */
beforeEach(async () => {
  gate = true;
  asked.length = 0;
  programHeard.length = 0;
  neighbor = await createStack();
  const tun = await neighbor.interfaces.createTun({});
  await tun.addAddress(`${NEIGHBOR_NODE}/128`);
  // Its own network, with its other address.
  const lan = await neighbor.interfaces.createTap({ mac: "52:54:00:cb:88:01" });
  await lan.setMtu(1500);
  await lan.addAddress(`${NEIGHBOR_GATEWAY}/64`);
  neighbor.routes.add({ destination: "fdcb:0:9::/48", via: tun });
  neighbor.routes.add({ destination: "fdcb:a000::/20", via: tun });
  const toNeighbor = tun.writable.getWriter();
  const transport = createOverlayTransport({
    ownPubkey: () => ME,
    peers: () => [{ peerId: "n", pubkey: NEIGHBOR }],
    send: (packet) => toNeighbor.write(packet),
    inject: injectYoreNetPacket,
    findGuest: (address) => vnet.findGuestPortByIp6(formatIp(address)),
    policy: () => null,
    openPort: (protocol, port) => services.neighborsMayReach(protocol, port),
  });
  setYoreNetOutbound((packet) => (gate ? transport.outbound(packet) : toNeighbor.write(packet)));
  void tun.readable.pipeTo(
    new WritableStream({
      write(packet) {
        if (gate) transport.inbound(packet, "n");
        else void injectYoreNetPacket(packet);
      },
    }),
  );
});

afterEach(async () => {
  setYoreNetOutbound(null);
  await neighbor.dispose();
});

afterAll(async () => {
  await smb.dispose();
  guestPort.detach();
  await vnet.disable({ persist: false });
  stopSshTcp();
  setNetWebForTests(null);
  question.mockRestore();
  setDocumentRendererForTests(null);
  setSelfKeyForTests(null);
  await resetGuestServicesForTests();
  services.resetServicesForTests();
  await guest.dispose();
  releaseIdentity();
  releaseLifecycle();
  releaseApps();
  globalThis.WebSocket = RealWebSocket;
});

test("only the published site's ports are open to neighbors", () => {
  const listening = services.listServices();
  const ports = (protocol: string) =>
    listening.filter((s) => s.protocol === protocol).map((s) => s.port);
  // Everything that registers a listener is here, so the rest means something.
  expect(ports("tcp").sort((a, b) => a - b)).toEqual([
    22, 23, 25, 80, 139, 143, 443, 445, 564, 587, 1024, 1080, 5190, 5640, 6667, 17001,
  ]);
  expect(ports("udp").sort((a, b) => a - b)).toEqual([137, 138, 17002]);
  expect(listening.every((s) => s.listening)).toBe(true);
  expect(
    listening.filter((s) => s.neighbors).map((s) => `${s.protocol} ${String(s.port)}`),
  ).toEqual(["tcp 80", "tcp 443"]);
});

/** Has the neighbor read the published site, so that whatever it sent before has
 *  come where it goes: all its packets take one way, in turn. */
async function neighborReads(): Promise<void> {
  expect(await ask(neighbor, MY_NODE, 80, http("GET", MY_SITE, "/notes"))).toContain("published");
}

/** What each port that is not open to neighbors answers one; null: nothing let
 *  it in. */
async function askClosedPorts(address: string): Promise<(string | null)[]> {
  const closed = services.listServices().filter((s) => s.protocol === "tcp" && !OPEN.has(s.port));
  expect(closed.length).toBe(14);
  const answers = closed.map((): string | null => null);
  for (const [i, { port }] of closed.entries())
    void (async () => {
      const conn = await neighbor.tcp.connect({ host: address, port });
      let said = "";
      answers[i] = said;
      conn.writable
        .getWriter()
        .write(bytes("OPEN 0\n"))
        .catch(() => {});
      const reader = conn.readable.getReader();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        said += text(value);
        answers[i] = said;
      }
    })().catch(() => {});
  // Once for the connections, and once for what they were sent.
  await neighborReads();
  await neighborReads();
  return answers;
}

for (const [name, address] of [
  ["identity", MY_NODE],
  ["gateway", MY_GATEWAY],
] as const) {
  test(`a neighbor's connection to any other port of the ${name} address is not answered`, async () => {
    expect(new Set(await askClosedPorts(address))).toEqual(new Set([null]));
    expect(programHeard).toEqual([]);
  });
}

test("a listener that is not for neighbors refuses one by itself", async () => {
  gate = false;
  expect(new Set(await askClosedPorts(MY_NODE))).toEqual(new Set([""]));
  expect(programHeard).toEqual([]);

  // It ends the connection too, though the neighbor sends nothing.
  const conn = await neighbor.tcp.connect({ host: MY_NODE, port: 17001 });
  const ended = await conn.readable
    .getReader()
    .read()
    .then(
      ({ done }) => done,
      () => true,
    );
  expect(ended).toBe(true);
});

test("a neighbor's datagram reaches no service", async () => {
  const socket = await neighbor.udp.open();
  const heard: string[] = [];
  void (async () => {
    const reader = socket.readable.getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      heard.push(text(value.data));
    }
  })().catch(() => {});
  const writer = socket.writable.getWriter();
  for (const on of [true, false]) {
    gate = on;
    for (const host of [MY_NODE, MY_GATEWAY])
      for (const port of [137, 138, 17002]) await writer.write({ host, port, data: bytes("ping") });
    // Once for the datagrams, and once for what they would be answered.
    await neighborReads();
    await neighborReads();
  }
  expect(programHeard).toEqual([]);
  expect(heard).toEqual([]);
  await socket.close();
});

test("a neighbor reads the published site, and only that", async () => {
  for (const host of [MY_SITE, `[${MY_NODE}]`]) {
    const page = await ask(neighbor, MY_NODE, 80, http("GET", host, "/notes"));
    expect(page).toContain("200 OK");
    expect(page).toContain("published");
  }
  expect(asked).toEqual([`page ${ME} /notes`, `page ${ME} /notes`]);
  asked.length = 0;

  const forged = "Origin: http://local.yore.internal\r\nReferer: http://local.yore.internal/\r\n";
  for (const address of [MY_NODE, MY_GATEWAY]) {
    for (const [method, host, path, more, body] of [
      ["GET", "local.yore.internal", "/Home/Documents/diary.txt", "", ""],
      ["GET", "local.yore.internal", "/Home/Documents/diary.txt", forged, ""],
      ["GET", "site.yore.internal", "/Home/Site/book.md", "", ""],
      ["GET", "site.yore.internal", "/Home/Documents/diary.txt", forged, ""],
      ["POST", "local.yore.internal", "/Home/Site/book.md", forged, "name=me"],
      ["GET", "local.yore.internal", "/.yore/open/buzz%3Ahello", forged, ""],
      ["GET", MY_SITE, "/.yore/open/buzz%3Ahello", GOING, ""],
      ["GET", "yore.internal", "/.yore/ca.pem", "", ""],
      ["GET", MY_SITE, "/.yore/open/yore%3A%2F%2Fthird%2F", "", ""],
      ["POST", MY_SITE, "/book", FROM_MY_SITE, "name=me"],
      ["GET", "third", "/", "", ""],
      ["GET", "yore.internal", "/", "", ""],
    ] as const) {
      const answer = await ask(neighbor, address, 80, http(method, host, path, more, body));
      expect(answer).toMatch(/^HTTP\/1\.1 4\d\d /);
      expect(answer).not.toContain("diary");
    }
  }
  expect(asked).toEqual([]);
}, 30_000);

/** The neighbor sends back what it hears, on TCP 7 and UDP 9. */
async function neighborEchoes(): Promise<void> {
  const listener = await neighbor.tcp.listen({ port: 7 });
  void (async () => {
    for await (const conn of listener) void conn.readable.pipeTo(conn.writable).catch(() => {});
  })();
  const udp = await neighbor.udp.open({ port: 9 });
  void udp.readable.pipeTo(udp.writable).catch(() => {});
}

test("answers to this computer's own connections arrive", async () => {
  await neighborEchoes();
  for (const at of [NEIGHBOR_NODE, NEIGHBOR_GATEWAY]) {
    const conn = await vnet.hostConnect(at, 7, "program");
    const echoed = new Promise<string>((resolve) => {
      conn.onData = (data) => {
        resolve(text(data));
      };
    });
    conn.send(bytes("over and back"));
    expect(await echoed).toBe("over and back");
    conn.close();

    const datagrams = await vnet.hostUdpConnect(at, 9, "program");
    const back = new Promise<string>((resolve) => {
      datagrams.onData = (data) => {
        resolve(text(data));
      };
    });
    datagrams.send(bytes("a datagram"));
    expect(await back).toBe("a datagram");
    datagrams.close();

    expect(await vnet.pingEcho(at, { timeoutMs: 10_000 })).not.toBeNull();
  }
});

test("answers to a guest's own connections arrive", async () => {
  await neighborEchoes();
  for (const at of [NEIGHBOR_NODE, NEIGHBOR_GATEWAY]) {
    const said = "over and back";
    expect(await ask(guest, at, 7, bytes(said), said)).toBe(said);

    const socket = await guest.udp.open();
    const writer = socket.writable.getWriter();
    await writer.write({ host: at, port: 9, data: bytes("a datagram") });
    const { value } = await socket.readable.getReader().read();
    // Whichever address it asks, the neighbor's stack answers from this one.
    expect(value && `${value.host} ${text(value.data)}`).toBe(`${NEIGHBOR_NODE} a datagram`);
    await socket.close();
  }
});

// Over IPv6 a guest takes the way through the gateway to the identity address.
// The gateway's own IPv6 address does not answer a guest: lwIP has room for
// four multicast groups, which the LAN's ports take before that address joins
// the one a guest looks it up through.
for (const address of ["10.0.2.1", MY_NODE])
  test(`a guest still reaches everything at ${address}`, async () => {
    const header = [21, 0, 0, 0, 100, 255, 255, 0, 0, 1, 0, 8, 0];
    const version = Uint8Array.of(...header, ...bytes("9P2000.L"));
    for (const [port, sent, answer] of [
      [564, version, "9P2000.L"],
      [1024, bytes("OPEN 0\n"), "OK 0\n"],
      [1080, Uint8Array.of(5, 1, 0), "\x05\x00"],
      [17001, bytes("x"), "hello from a program"],
    ] as const)
      expect(await ask(guest, address, port, sent, answer)).toEndWith(answer);
    const file = await ask(
      guest,
      address,
      80,
      http("GET", "local.yore.internal", "/Home/Documents/diary.txt"),
    );
    expect(file).toContain("my diary");
    const form = http("POST", MY_SITE, "/book", FROM_MY_SITE, "name=me");
    expect(await ask(guest, address, 80, form)).toContain("posted");
    expect(asked).toEqual([`signed post ${ME} /book`]);
  }, 30_000);

test("this computer reaches its own services", async () => {
  for (const host of ["127.0.0.1", "10.0.2.1", MY_NODE, MY_GATEWAY]) {
    const conn = await vnet.hostConnect(host, 17001, "program");
    const hello = await new Promise<string>((resolve) => {
      conn.onData = (data) => {
        resolve(text(data));
      };
      conn.onClose = () => {
        resolve("closed");
      };
    });
    expect([host, hello]).toEqual([host, "hello from a program"]);
    conn.close();
  }
});

/** This computer's own addresses and names, all of which lead to its listeners. */
const OWN_ADDRESSES = [
  "10.0.2.1",
  "127.0.0.1",
  "::1",
  "[::1]",
  MY_NODE,
  MY_GATEWAY,
  "localhost",
  "localhost.",
  "gateway.internal",
  "mail.internal",
];
/** What the gateway made of its MAC: its address on the LAN itself. */
const LINK_GATEWAY = "fe80::5054:ff:fecb:1";
/** Forms that lead nowhere today; were one to, the listener would still ask. */
const DARK_ADDRESSES = [
  "127.0.0.2",
  "0.0.0.0",
  "::",
  "::ffff:10.0.2.1",
  "::ffff:127.0.0.1",
  "10.0.2.255",
  "255.255.255.255",
  "224.0.0.1",
  "ff02::1",
  LINK_GATEWAY,
  `${LINK_GATEWAY}%1`,
  "::ffff:a00:201",
];
/** The gateway's, and what the ports of the LAN made of their MACs. */
const LINK_ADDRESSES = [LINK_GATEWAY, "fe80::5054:ff:fecb:201", "fe80::5054:ff:fecb:208"];

/** Who may reach each port, when this computer opens the connection itself. */
const SITE = ["terminal", "browser"];
const CHAT = ["terminal", "emulated"];
const SHELL = ["terminal", "shipped"];
const ALL = ["terminal", "desktop", "browser", "emulated", "shipped", "program"] as const;
const ANSWERED: Record<number, readonly string[]> = {
  22: SHELL,
  23: SHELL,
  25: [],
  80: SITE,
  139: [],
  143: [],
  443: SITE,
  445: [],
  564: [],
  587: [],
  1024: [],
  1080: [],
  5190: CHAT,
  5640: [],
  6667: CHAT,
  17001: ALL,
};

/** From here on each listener notes that it was reached, instead of serving. */
function noteReached(): { ports: number[]; reached: Set<number> } {
  const reached = new Set<number>();
  const ports = services
    .listServices()
    .filter((s) => s.protocol === "tcp")
    .map((s) => s.port)
    .sort((a, b) => a - b);
  for (const port of ports)
    services.setServiceHandler(port, (conn) => {
      reached.add(port);
      conn.writable.close().catch(() => {});
    });
  return { ports, reached };
}

/** Connects, and waits until the listener has ended it: it does, whether it
 *  answers this opener or not. Says what became of it. */
async function connected(...to: Parameters<typeof vnet.hostConnect>): Promise<string> {
  let conn: Awaited<ReturnType<typeof vnet.hostConnect>>;
  try {
    conn = await vnet.hostConnect(...to);
  } catch (error) {
    const { code, message } = error as Error & { code?: string };
    return code === "ECONNREFUSED" ? "refused" : message;
  }
  const said = await new Promise<string>((resolve) => {
    const timer = setTimeout(() => {
      resolve("connected, and never ended");
    }, 10_000);
    conn.onClose = () => {
      clearTimeout(timer);
      resolve("ended");
    };
  });
  conn.close();
  return said;
}

test("a connection of this computer's own reaches a listener by who opened it", async () => {
  const { ports, reached } = noteReached();
  expect(ports).toEqual(Object.keys(ANSWERED).map(Number));
  const lan = vnet.getHostScopes().find(({ name }) => name === "lan");
  if (!lan) throw new Error("no LAN");
  for (const [host, scope] of [
    ...OWN_ADDRESSES.map((host) => [host, undefined] as const),
    [LINK_GATEWAY, lan.index] as const,
  ])
    for (const opener of ALL) {
      reached.clear();
      // A few at a time: the stack drops connections made to itself in a burst.
      for (let i = 0; i < ports.length; i += 4) {
        const failed: string[] = [];
        await Promise.all(
          ports.slice(i, i + 4).map(async (port) => {
            const said = await connected(host, port, opener, scope);
            if (said !== "ended" && said !== "refused") failed.push(`${String(port)}: ${said}`);
          }),
        );
        expect({ host, opener, failed }).toEqual({ host, opener, failed: [] });
      }
      expect({ host, opener, reached: ports.filter((port) => reached.has(port)) }).toEqual({
        host,
        opener,
        reached: ports.filter((port) => ANSWERED[port]?.includes(opener)),
      });
    }
}, 60_000);

test("a datagram of this computer's own reaches a listener by who sent it", async () => {
  const heard: string[] = [];
  const socket = Socket.listenUdp(17003);
  socket.onDatagram((d) => {
    heard.push(text(d.bytes));
  });
  const smbHeard: string[] = [];
  const probe = services.registerUdpService({
    port: 17004,
    label: "for guests",
    service: "smb",
    onDatagram: (d) => {
      smbHeard.push(text(d.data));
    },
  });
  await named(
    "every service to listen",
    until(() => services.listServices().every((s) => s.listening)),
  );
  // One at a time, each followed by one that does arrive: nothing on the way
  // to a listener of this computer's own loses a datagram.
  const after = await vnet.hostUdpConnect("127.0.0.1", 17003, "desktop");
  let sent = 0;
  const passed = async (at: string) => {
    const said = `after ${String(++sent)}`;
    after.send(bytes(said));
    await named(
      `the datagram after ${at}`,
      until(() => heard.includes(said)),
    );
  };
  for (const host of [
    "10.0.2.1",
    "127.0.0.1",
    "::1",
    "0.0.0.0",
    "10.0.2.255",
    "255.255.255.255",
    "224.0.0.1",
    "ff02::1",
    "fe80::5054:ff:fecb:1",
    "::ffff:10.0.2.1",
    MY_GATEWAY,
    MY_NODE,
  ])
    for (const opener of ALL)
      for (const port of [17003, 17004]) {
        const at = `${opener} at ${host} port ${String(port)}`;
        const sender = await named(
          `a socket for ${at}`,
          vnet.hostUdpConnect(host, port, opener).catch(() => null),
        );
        sender?.send(bytes(`${opener} at ${host}`));
        await passed(at);
        sender?.close();
      }
  // A program's own listener is no way round it either.
  await socket.send("10.0.2.1", 17004, bytes("from a listener")).catch(() => {});
  await passed("a listener's own at 10.0.2.1 port 17004");
  const from = await guest.udp.open();
  await from.writable.getWriter().write({ host: "10.0.2.1", port: 17004, data: bytes("a guest") });
  await named(
    "a guest's datagram at 10.0.2.1 port 17004",
    until(() => smbHeard.length > 0),
  );
  expect(smbHeard).toEqual(["a guest"]);
  for (const opener of ALL) expect(heard).toContain(`${opener} at 127.0.0.1`);
  await from.close();
  after.close();
  probe.unregister();
  socket.close();
});

test("a datagram sent right before its socket closes still goes out", async () => {
  const heard: string[] = [];
  const listener = Socket.listenUdp(17005);
  listener.onDatagram((d) => {
    heard.push(text(d.bytes));
  });
  await until(() => services.listServices().every((s) => s.listening));
  const sender = await vnet.hostUdpConnect("127.0.0.1", 17005, "desktop");
  sender.send(bytes("first"));
  sender.send(bytes("last"));
  sender.close();
  sender.send(bytes("too late"));
  await until(() => heard.includes("last"));
  expect(heard).toEqual(["first", "last"]);
  listener.close();
});

test("a datagram that is too large does not stop the ones after it", async () => {
  const heard: string[] = [];
  const listener = Socket.listenUdp(17006);
  listener.onDatagram((d) => {
    heard.push(text(d.bytes));
  });
  await until(() => services.listServices().every((s) => s.listening));
  const sender = await vnet.hostUdpConnect("127.0.0.1", 17006, "desktop");
  sender.send(bytes("first"));
  sender.send(new Uint8Array(70_000));
  sender.send(bytes("last"));
  await until(() => heard.includes("last"));
  expect(heard).toEqual(["first", "last"]);
  sender.close();
  listener.close();
});

// The last one here: it starts the network again, without the shared folders.
test("no other form of this computer's address is a way round that", async () => {
  await smb.dispose();
  const { reached } = noteReached();
  const tries: { host: string; on?: string }[] = [
    ...DARK_ADDRESSES.map((host) => ({ host })),
    ...vnet
      .getHostScopes()
      .flatMap(({ name }) => LINK_ADDRESSES.map((host) => ({ host, on: name }))),
  ];
  for (const [i, { host, on }] of tries.entries()) {
    // An address that leads nowhere never says so, and each connection waiting
    // there holds one of the stack's 16 places for what is not acknowledged.
    // Without a free one it sends nothing, and nothing would be proven.
    if (i % 5 === 0) {
      await vnet.disable({ persist: false });
      await vnet.enable({ persist: false });
    }
    const scope = vnet.getHostScopes().find(({ name }) => name === on)?.index;
    expect([on, typeof scope]).toEqual([on, on === undefined ? "undefined" : "number"]);
    for (const port of [564, 1024]) void connected(host, port, "program", scope);
    // What was sent there before these, one after another, has come where it
    // goes. That they are answered shows that there was a place for it.
    for (const own of ["127.0.0.1", "10.0.2.1", MY_GATEWAY]) {
      reached.delete(17001);
      const said = await connected(own, 17001, "program");
      expect({ host, on, own, said, reached: [...reached] }).toEqual({
        host,
        on,
        own,
        said: "ended",
        reached: [17001],
      });
    }
  }
}, 60_000);
