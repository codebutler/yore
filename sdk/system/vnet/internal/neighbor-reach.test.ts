// What another computer on YoreNet can reach on this one. The real network is
// up with everything that listens on it; the neighbor is a second TCP/IP stack
// of its own, joined to it by the overlay transport as two desktops are.

import { afterAll, afterEach, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { APP_TABLE } from "../../../../shell/app-table.ts";
import { bindAppRuntime } from "../../apps.ts";
import * as dialog from "../../dialog.ts";
import { hostnameProp, sharedPathsProp } from "../../neighbors/identity.ts";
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

type Duplex = Awaited<ReturnType<NetworkStack["tcp"]["connect"]>>;

let neighbor: NetworkStack;
let guest: NetworkStack;
let createStack: Awaited<ReturnType<typeof loadTcpipTestModule>>["createStack"];
let guestPort: ReturnType<typeof vnet.addPort>;
let smb: Awaited<ReturnType<typeof wireSmb>>;
let question: { mockRestore(): void };
let releaseApps = () => {};
/** Whether the overlay's packet gate stands before the listeners. */
let gate = true;
const asked: string[] = [];
const programHeard: string[] = [];

/** Connects, sends, and answers with what came back; null when nothing let it in. */
async function ask(
  from: NetworkStack,
  host: string,
  port: number,
  send: Uint8Array,
): Promise<string | null> {
  const dial = from.tcp.connect({ host, port });
  dial.catch(() => {});
  const conn = await Promise.race<Duplex | null>([dial, sleep(300).then(() => null)]);
  if (!conn) return null;
  const writer = conn.writable.getWriter();
  writer.write(send).catch(() => {});
  let out = "";
  const reader = conn.readable.getReader();
  const read = (async () => {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      out += text(value);
    }
  })().catch(() => {});
  await Promise.race([read, sleep(400)]);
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
  ({ createStack } = await loadTcpipTestModule());
  // The shipped manifests: their ports are what a desktop listens on.
  releaseApps = bindAppRuntime({ APPS: APP_TABLE } as never);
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
  hostnameProp.set("MyPC");
  sharedPathsProp.set(["/Shared"]);
  smb = await wireSmb(() => {});
  for (let i = 0; i < 100 && services.listServices().length < 19; i++) await sleep(20);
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
  releaseApps();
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

/** What each port that is not open to neighbors answers one, by port. */
async function askClosedPorts(address: string): Promise<(string | null)[]> {
  const closed = services.listServices().filter((s) => s.protocol === "tcp" && !OPEN.has(s.port));
  expect(closed.length).toBe(14);
  return Promise.all(closed.map(({ port }) => ask(neighbor, address, port, bytes("OPEN 0\n"))));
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
  const ended = conn.readable
    .getReader()
    .read()
    .then(
      ({ done }) => done,
      () => true,
    );
  expect(await Promise.race([ended, sleep(500).then(() => "still open")])).toBe(true);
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
    await sleep(150);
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
    expect(await Promise.race([back, sleep(1000)])).toBe("a datagram");
    datagrams.close();

    expect(await vnet.pingEcho(at, { timeoutMs: 1000 })).not.toBeNull();
  }
});

test("answers to a guest's own connections arrive", async () => {
  await neighborEchoes();
  for (const at of [NEIGHBOR_NODE, NEIGHBOR_GATEWAY]) {
    expect(await ask(guest, at, 7, bytes("over and back"))).toBe("over and back");

    const socket = await guest.udp.open();
    const writer = socket.writable.getWriter();
    await writer.write({ host: at, port: 9, data: bytes("a datagram") });
    const answer = await Promise.race([
      socket.readable
        .getReader()
        .read()
        .then(({ value }) => value && `${value.host} ${text(value.data)}`),
      sleep(1000),
    ]);
    // Whichever address it asks, the neighbor's stack answers from this one.
    expect(answer).toBe(`${NEIGHBOR_NODE} a datagram`);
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
    expect(await ask(guest, address, 564, version)).toContain("9P2000.L");
    expect(await ask(guest, address, 1024, bytes("OPEN 0\n"))).toBe("OK 0\n");
    expect(await ask(guest, address, 1080, Uint8Array.of(5, 1, 0))).toBe("\x05\x00");
    expect(await ask(guest, address, 17001, bytes("x"))).toBe("hello from a program");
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
  "fe80::5054:ff:fecb:1",
  "fe80::5054:ff:fecb:1%1",
  "::ffff:a00:201",
];

/** What the gateway and the ports of the LAN made of their MACs. */
const LINK_ADDRESSES = ["fe80::5054:ff:fecb:1", "fe80::5054:ff:fecb:201", "fe80::5054:ff:fecb:208"];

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

test("a connection of this computer's own reaches a listener by who opened it", async () => {
  // Each listener says it was reached instead of serving.
  const reached = new Set<number>();
  const ports = services
    .listServices()
    .filter((s) => s.protocol === "tcp")
    .map((s) => s.port);
  expect(ports.sort((a, b) => a - b)).toEqual(Object.keys(ANSWERED).map(Number));
  for (const port of ports)
    services.setServiceHandler(port, (conn) => {
      reached.add(port);
      conn.writable.close().catch(() => {});
    });

  const reachedBy = async (
    host: string,
    opener: (typeof ALL)[number],
    which: number[],
    scope?: number,
  ) => {
    reached.clear();
    // A few at a time: the stack drops connections made to itself in a burst.
    for (let i = 0; i < which.length; i += 4) {
      const conns = await Promise.all(
        which
          .slice(i, i + 4)
          .map((port) =>
            Promise.race([
              vnet.hostConnect(host, port, opener, scope).catch(() => null),
              sleep(500).then(() => null),
            ]),
          ),
      );
      await sleep(10);
      for (const conn of conns) conn?.close();
    }
    return [...reached].sort((a, b) => a - b);
  };
  for (const host of OWN_ADDRESSES)
    for (const opener of ALL)
      expect([host, opener, await reachedBy(host, opener, ports)]).toEqual([
        host,
        opener,
        ports.filter((port) => ANSWERED[port]?.includes(opener)),
      ]);
  for (const host of DARK_ADDRESSES)
    expect([host, await reachedBy(host, "program", [564, 1024])]).toEqual([host, []]);
  // The addresses its interfaces gave themselves, on every interface.
  let led = 0;
  for (const { index } of vnet.getHostScopes())
    for (const host of LINK_ADDRESSES) {
      const at = [index, host];
      expect([...at, await reachedBy(host, "program", [564, 1024], index)]).toEqual([...at, []]);
      led += (await reachedBy(host, "terminal", [80], index)).length;
    }
  // They do lead here: the gateway's does.
  expect(led).toBeGreaterThan(0);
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
  await sleep(50);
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
        const sender = await vnet.hostUdpConnect(host, port, opener).catch(() => null);
        sender?.send(bytes(`${opener} at ${host}`));
        await sleep(5);
        sender?.close();
      }
  // A program's own listener is no way round it either.
  await socket.send("10.0.2.1", 17004, bytes("from a listener")).catch(() => {});
  const from = await guest.udp.open();
  await from.writable.getWriter().write({ host: "10.0.2.1", port: 17004, data: bytes("a guest") });
  await sleep(100);
  expect(smbHeard).toEqual(["a guest"]);
  for (const opener of ALL) expect(heard).toContain(`${opener} at 127.0.0.1`);
  await from.close();
  probe.unregister();
  socket.close();
});
