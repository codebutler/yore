// Surf's page engine visiting a neighbor's site: the real network with its web
// gateway, and what the gateway is asked for.

import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { APP_TABLE } from "../../../shell/app-table.ts";
import { bindAppRuntime } from "../../system/apps.ts";
import * as vnet from "../../system/vnet.ts";
import { loadTcpipTestModule } from "../../system/vnet/internal/tcpip-test.ts";
import { resetGuestServicesForTests } from "../../system/vnet/internal/guest-services.ts";
import { listProxyDnsZones } from "../../system/vnet/internal/proxy/registry.ts";
import { resetServicesForTests } from "../../system/vnet/internal/services.ts";
import { splitPubkeyDnsLabels } from "../../system/vnet/internal/yore6-addr.ts";
import {
  setAppLinkHandlerForTests,
  setDocumentRendererForTests,
  setNetWebForTests,
  setSelfKeyForTests,
} from "../../system/web/internal/proxy.ts";
import { setYoreNetOutbound } from "../../system/vnet/internal/yorenet-tun.ts";
import { createGeckoController } from "./controller.ts";
import { isYoreSite } from "./url.ts";

const ME = "a1b2c3d4e5f6789012345678abcdef01a1b2c3d4e5f6789012345678abcdef01";
const NEIGHBOR = "ffeeddccbbaa99887766554433221100ffeeddccbbaa99887766554433221100";
const site = (name: string, key: string) => {
  const { a, b } = splitPubkeyDnsLabels(key);
  return `${name}-${a}.${b}.yore.internal`;
};
const FRIEND = site("friend", NEIGHBOR);

const asked: string[] = [];
/** Packets that left for YoreNet: a dial of the neighbor's own computer. */
let dialed = 0;
let releaseApps = () => {};

beforeAll(async () => {
  await loadTcpipTestModule();
  releaseApps = bindAppRuntime({ APPS: APP_TABLE } as never);
  vnet.setVnetTestIdentity(ME);
  setSelfKeyForTests(ME);
  setDocumentRendererForTests((html) => html);
  setAppLinkHandlerForTests((url) => Promise.resolve(void asked.push(`app link ${url}`)));
  setNetWebForTests({
    ensureNetworkForBrowse() {},
    fetchPage: (key, path) => {
      asked.push(`page ${key} ${path}`);
      return Promise.resolve({ body: "<h1>their page</h1>" });
    },
    fetchPost: (key, path, fields) => {
      asked.push(`post ${key} ${path} ${JSON.stringify(fields)}`);
      return Promise.resolve({ body: "thanks" });
    },
    fetchHead: () => Promise.resolve({ body: "" }),
    getServers: () => [{ hostname: "friend", pubkey: NEIGHBOR }],
  });
  await vnet.enable({ persist: false });
  setYoreNetOutbound(() => void dialed++);
});

beforeEach(() => {
  asked.length = 0;
  dialed = 0;
});

afterAll(async () => {
  setYoreNetOutbound(null);
  await vnet.disable({ persist: false });
  setNetWebForTests(null);
  setAppLinkHandlerForTests(null);
  setDocumentRendererForTests(null);
  setSelfKeyForTests(null);
  await resetGuestServicesForTests();
  resetServicesForTests();
  releaseApps();
});

/** One request as the engine makes it: a connection to the host's name. */
async function request(method: string, path: string, more = "", body = ""): Promise<string> {
  const socket = await createGeckoController(() => null).connect(FRIEND, 80);
  return new Promise((resolve) => {
    let out = "";
    socket.onData = (bytes) => {
      out += new TextDecoder().decode(bytes);
    };
    socket.onClose = () => {
      resolve(out);
    };
    socket.send(
      new TextEncoder().encode(
        `${method} ${path} HTTP/1.1\r\nHost: ${FRIEND}\r\n${more}Content-Length: ${String(
          body.length,
        )}\r\n\r\n${body}`,
      ),
    );
  });
}

test("a neighbor's page, its form and its links go through this computer's gateway", async () => {
  expect(await request("GET", "/notes")).toContain("their page");
  const own = `Origin: http://${FRIEND}\r\n`;
  expect(await request("POST", "/book", own, "name=me")).toContain("thanks");
  const link = encodeURIComponent(`yore://${NEIGHBOR}/other`);
  const location = /location: (.*)\r/.exec(await request("GET", `/.yore/open/${link}`))?.[1] ?? "";
  // The engine follows it here again.
  expect(new URL(location).pathname).toBe("/other");
  expect(isYoreSite(new URL(location).hostname, 80, listProxyDnsZones())).toBe(true);
  const going = "Upgrade-Insecure-Requests: 1\r\nPriority: u=0, i\r\n";
  await request("GET", `/.yore/open/${encodeURIComponent("mail:compose")}`, going);
  expect(asked).toEqual([
    `page ${NEIGHBOR} /notes`,
    `post ${NEIGHBOR} /book {"name":"me"}`,
    "app link mail:compose",
  ]);
  expect(dialed).toBe(0);
});

test("the visitor signs a form of a Yore page, never one from the Internet", async () => {
  const other = `Origin: http://${site("other", "3".repeat(64))}\r\n`;
  expect(await request("POST", "/book", other, "name=me")).toContain("thanks");
  expect(asked).toHaveLength(1);
  const { a, b } = splitPubkeyDnsLabels(NEIGHBOR);
  expect(await request("POST", "/book", "", "name=me")).toStartWith("HTTP/1.1 403");
  for (const origin of [
    "https://example.com",
    "null",
    `http://friend-${a}.${b}.yore.internal.example.com`,
    "http://notyore.internal",
  ])
    expect(await request("POST", "/book", `Origin: ${origin}\r\n`, "name=me")).toStartWith(
      "HTTP/1.1 403",
    );
  expect(asked).toHaveLength(1);
});
