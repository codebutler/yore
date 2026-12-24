// Which names Yore answers itself, whoever else says something about them: a
// neighbor that calls its computer so, or the Internet's DNS. The real network
// is up with its uplink; the relay behind it is a stand-in that answers DNS
// questions from a table.

import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import * as storage from "../../../platform/storage.ts";
import { APP_TABLE } from "../../../../shell/app-table.ts";
import { bindAppRuntime } from "../../apps.ts";
import * as lobby from "../../neighbors/internal/lobby.ts";
import { ComputerNames } from "../../neighbors/internal/peer-names.ts";
import * as vnet from "../../vnet.ts";
import { resetGuestServicesForTests } from "./guest-services.ts";
import { resetServicesForTests } from "./services.ts";
import { loadTcpipTestModule, type NetworkStack } from "./tcpip-test.ts";
import { ip6Bytes, ipBytes } from "../wan/config.ts";
import { DNS_TYPE_A, DNS_TYPE_AAAA, encodeQuery, parseFirstAddress } from "./wan/dns.ts";
import { encodeData, WISP_TYPE } from "./wan/wisp-client.ts";
import { hostLanAddress, IDENTITY_YORE, splitPubkeyDnsLabels, toIpv6 } from "./yore6-addr.ts";

const ME = "a1b2c3d4e5f6789012345678abcdef01a1b2c3d4e5f6789012345678abcdef01";
const NEIGHBOR = "ffeeddccbbaa99887766554433221100ffeeddccbbaa99887766554433221100";
const MY_GATEWAY = hostLanAddress(IDENTITY_YORE, ME);
const site = (() => {
  const { a, b } = splitPubkeyDnsLabels(ME);
  return `mypc-${a}.${b}.yore.internal`;
})();

/** What the Internet's DNS says. */
const internet = new Map<string, string>();
const asked: string[] = [];

/** A Wisp relay whose one stream is DNS over TCP. */
class Relay {
  binaryType = "";
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: ArrayBuffer }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  #heard = new Uint8Array();
  constructor() {
    setTimeout(() => this.onopen?.(), 0);
  }
  close() {}
  send(frame: Uint8Array) {
    if (frame[0] === WISP_TYPE.CONNECT) this.#heard = new Uint8Array();
    if (frame[0] !== WISP_TYPE.DATA) return;
    this.#heard = new Uint8Array([...this.#heard, ...frame.subarray(5)]);
    const query = this.#heard.subarray(2);
    if (
      this.#heard.length < 2 ||
      query.length < ((this.#heard[0] ?? 0) << 8) + (this.#heard[1] ?? 0)
    )
      return;
    const labels: string[] = [];
    let at = 12;
    for (let n = query[at] ?? 0; n; n = query[at] ?? 0) {
      labels.push(new TextDecoder().decode(query.subarray(at + 1, at + 1 + n)));
      at += n + 1;
    }
    const type = query[at + 2] ?? 0;
    const name = labels.join(".");
    asked.push(name);
    const ip = internet.get(name);
    const data = ip ? (ip.includes(":") ? ip6Bytes(ip) : ipBytes(ip)) : new Uint8Array();
    const found = data.length === (type === DNS_TYPE_A ? 4 : 16);
    const reply = [...query];
    reply[2] = 0x81;
    reply[7] = found ? 1 : 0;
    if (found) reply.push(0xc0, 12, 0, type, 0, 1, 0, 0, 0, 60, 0, data.length, ...data);
    const stream = new DataView(frame.buffer, frame.byteOffset).getUint32(1, true);
    const answer = encodeData(stream, new Uint8Array([0, reply.length, ...reply]));
    this.onmessage?.({ data: answer.slice().buffer });
  }
}

const restore: { mockRestore(): void }[] = [];
const RealWebSocket = globalThis.WebSocket;
let guest: NetworkStack;
let guestPort: ReturnType<typeof vnet.addPort>;
let releaseApps = () => {};

beforeAll(async () => {
  globalThis.WebSocket = Relay as never;
  const read = storage.readLocalStorage;
  restore.push(
    spyOn(storage, "readLocalStorage").mockImplementation((key: string) =>
      key === "yore.vnet.wan"
        ? '{"enabled":true,"provider":"custom","custom":{"url":"ws://relay.test/","wispVersion":1}}'
        : read(key),
    ),
    spyOn(lobby, "isStarted").mockReturnValue(true),
  );
  releaseApps = bindAppRuntime({ APPS: APP_TABLE } as never);
  vnet.setVnetTestIdentity(ME);
  await vnet.enable({ persist: false });
  const { createStack } = await loadTcpipTestModule();
  guest = await createStack();
  const tap = await guest.interfaces.createTap({ mac: "52:54:00:cb:77:02", ip: "10.0.2.51/24" });
  await tap.setMtu(1500);
  guestPort = vnet.addPort(tap, { mac: "52:54:00:cb:77:02" });
});

afterAll(async () => {
  guestPort.detach();
  await vnet.disable({ persist: false });
  for (const spy of restore) spy.mockRestore();
  globalThis.WebSocket = RealWebSocket;
  await resetGuestServicesForTests();
  resetServicesForTests();
  await guest.dispose();
  releaseApps();
});

/** A guest's question to the DNS server at the gateway; null when it has no answer. */
async function guestResolve(name: string, type = DNS_TYPE_A): Promise<string | null> {
  const socket = await guest.udp.open();
  const reader = socket.readable.getReader();
  const writer = socket.writable.getWriter();
  await writer.write({ host: "10.0.2.1", port: 53, data: encodeQuery(name, 7, type) });
  const { value } = await reader.read();
  await socket.close();
  return (value && parseFirstAddress(value.data, type)?.ip) ?? null;
}

/** With a neighbor that announces `hostname`, as it announced it. */
async function called<T>(hostname: string, run: () => Promise<T>): Promise<T> {
  const spy = spyOn(lobby, "getRoster").mockReturnValue([
    { peerId: "n", hostname, pubkey: NEIGHBOR, ts: 1 },
  ]);
  try {
    return await run();
  } finally {
    spy.mockRestore();
  }
}

test("a neighbor cannot answer for an address or a name of Yore's", async () => {
  for (const [name, address] of [
    ["10.0.2.1", "10.0.2.1"],
    ["127.0.0.1", "127.0.0.1"],
    ["::1", "::1"],
    [MY_GATEWAY, MY_GATEWAY],
    ["localhost", "127.0.0.1"],
    ["localhost.", "127.0.0.1"],
    ["yore.internal", MY_GATEWAY],
    ["local.yore.internal", MY_GATEWAY],
    ["site.yore.internal", MY_GATEWAY],
    ["LOCAL.yore.internal.", MY_GATEWAY],
    ["local.mail.internal", MY_GATEWAY],
    ["gateway.internal", "10.0.2.1"],
    ["login.oscar.aol.com", "10.0.2.1"],
    [site, toIpv6(IDENTITY_YORE, ME)],
    ["nobody.yore.internal", null],
  ] as const)
    expect([name, await called(name, () => vnet.hostResolve(name))]).toEqual([name, address]);
});

test("a neighbor's dotted name is not looked up among the neighbors", async () => {
  internet.set("www.example.com", "93.184.215.14");
  await called("www.example.com", async () => {
    expect(await vnet.hostResolve("www.example.com")).toBe("93.184.215.14");
  });
});

test("an address that cannot be read is not looked up as a name", async () => {
  asked.length = 0;
  for (const address of ["::ffff:10.0.2", "[::ffff:10.0.2.1", "fe80::1%1", "1:2:3", ":"]) {
    internet.set(address, "93.184.215.14");
    expect([address, await vnet.hostResolve(address)]).toEqual([address, null]);
    expect([address, await guestResolve(address)]).toEqual([address, null]);
    expect(await vnet.hostUdpConnect(address, 9, "desktop").catch(String)).toContain(
      `cannot resolve ${address}`,
    );
  }
  expect(asked).toEqual([]);
});

test("an IPv4 address written as an IPv6 one is that address", async () => {
  for (const [written, address] of [
    ["::ffff:10.0.2.1", "10.0.2.1"],
    ["::FFFF:a00:201", "10.0.2.1"],
    ["[::ffff:10.0.2.51]", "10.0.2.51"],
    ["0:0:0:0:0:ffff:5db8:d70e", "93.184.215.14"],
  ] as const)
    expect([written, await vnet.hostResolve(written)]).toEqual([written, address]);
});

test("a neighbor is found by the name it is shown under", async () => {
  const node = toIpv6(IDENTITY_YORE, NEIGHBOR);
  for (const [announced, name] of [
    ["Eric's Laptop", "eric's laptop"],
    ["my.mac", "my-mac"],
    ["localhost", "localhost·ffee"],
  ] as const) {
    // As the lobby keeps it.
    const shown = new ComputerNames().label(announced, NEIGHBOR);
    expect([name, await called(shown, () => vnet.hostResolve(name))]).toEqual([name, node]);
  }
});

test("an Internet name that leads into Yore's own networks has no address", async () => {
  for (const inside of [
    "10.0.2.1",
    "10.0.2.2",
    "10.0.2.51",
    "127.0.0.1",
    "0.0.0.0",
    "::1",
    "::",
    "fe80::1",
    "::ffff:a00:201",
    MY_GATEWAY,
    "fdcb:0:0:2::1",
    toIpv6(IDENTITY_YORE, ME),
    toIpv6(IDENTITY_YORE, NEIGHBOR),
  ]) {
    internet.set("inside.example.com", inside);
    const type = inside.includes(":") ? DNS_TYPE_AAAA : DNS_TYPE_A;
    if (type === DNS_TYPE_A) expect(await vnet.hostResolve("inside.example.com")).toBeNull();
    expect([inside, await guestResolve("inside.example.com", type)]).toEqual([inside, null]);
  }
  // The table does answer, for an address that is outside.
  internet.set("inside.example.com", "93.184.215.14");
  expect(await vnet.hostResolve("inside.example.com")).toBe("93.184.215.14");
  expect(await guestResolve("inside.example.com")).toBe("93.184.215.14");
  internet.set("inside.example.com", "2606:2800:21f:cb07:6820:80da:af6b:8b2c");
  expect(await guestResolve("inside.example.com", DNS_TYPE_AAAA)).toBe(
    "2606:2800:21f:cb07:6820:80da:af6b:8b2c",
  );
});

test("a guest gets Yore's names from Yore, and they never leave", async () => {
  asked.length = 0;
  for (const name of ["local.yore.internal", "gateway.internal", "login.oscar.aol.com"]) {
    internet.set(name, "93.184.215.14");
    expect([name, await guestResolve(name)]).toEqual([name, "10.0.2.1"]);
  }
  internet.set("gateway.internal", "2606:2800::1");
  expect(await guestResolve("gateway.internal", DNS_TYPE_AAAA)).toBeNull();
  expect(await guestResolve("nobody.yore.internal")).toBeNull();
  expect(asked).toEqual([]);
});
