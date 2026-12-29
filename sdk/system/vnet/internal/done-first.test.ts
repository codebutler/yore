// A client that is done first ends only its own direction. Whoever serves it has
// to close the other one, or the stack keeps the connection for good: it has
// room for a limited number, for all programs together.
import { afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { handleIrcConnection } from "../../chat-proxy/internal/irc/session.ts";
import { handleOscarConnection } from "../../chat-proxy/internal/oscar/session.ts";
import type { MailProxyFacade } from "../../mail/internal/proxy-format.ts";
import { handleImapConnection } from "../../mail/internal/proxy-imap.ts";
import { handleSmtpConnection } from "../../mail/internal/proxy-smtp.ts";
import { handleConnection as handleWebConnection } from "../../web/internal/proxy.ts";
import { handleCtlConnection } from "./guest-ctl/protocol.ts";
import { adaptByteStream } from "./host-socket.ts";
import { serveNinePTcp } from "./ninep-tcp.ts";
import { heldAddress } from "./own-side.ts";
import { dispatchProxyConnection } from "./proxy/dispatch.ts";
import type { ProxyConn } from "./proxy/types.ts";
import {
  attachAll,
  connSurface,
  detachAll,
  registerService,
  trackOpener,
  type TcpConn,
} from "./services.ts";
import { handleSocks5Connection } from "./socks5.ts";
import { loadTcpipTestModule, type NetworkStack, type TcpipTestModule } from "./tcpip-test.ts";

const HOST = "127.0.0.1";
const PORT = 7830;

let createStack: TcpipTestModule["createStack"];
let stack: NetworkStack;
let service: { unregister(): void } | null;

beforeAll(async () => {
  ({ createStack } = await loadTcpipTestModule());
});

beforeEach(async () => {
  stack = await createStack();
  service = null;
  await attachAll(
    stack,
    heldAddress(() => []),
  );
});

afterEach(async () => {
  detachAll();
  service?.unregister();
  await stack.dispose();
});

const mail: MailProxyFacade = {
  ownIdentity: () => null,
  peers: () => [],
  list: () => Promise.resolve([]),
  markRead: () => Promise.resolve(),
  saveDraft: () => Promise.resolve("draft"),
  send: () => Promise.resolve({ id: "sent", msgId: "message" }),
};

const proxied = (socket: TcpConn, protocol: string): ProxyConn => ({
  peerKey: "",
  port: PORT,
  protocol,
  destAddr: HOST,
  ownSide: true,
  socket,
});

const nothing = () => null;

/** Who serves a connection. SSH, Telnet, SMB and the Neighbors server are behind
 *  the same surface as "a service". */
const SERVERS: Record<string, (conn: TcpConn) => unknown> = {
  "a service": (conn) => connSurface(conn),
  "a program's socket": (conn) => adaptByteStream(conn),
  "the desktop's control port": (conn) => {
    handleCtlConnection(connSurface(conn), {
      openApp: nothing,
      openPath: nothing,
      isAppId: () => false,
      getClipboard: nothing,
      setClipboard: nothing,
      notify: nothing,
    });
  },
  SMTP: (conn) => handleSmtpConnection(proxied(conn, "smtp"), mail),
  IMAP: (conn) => handleImapConnection(proxied(conn, "imap"), mail),
  IRC: (conn) => handleIrcConnection(conn),
  OSCAR: (conn) => handleOscarConnection(conn),
  "the web server": (conn) => handleWebConnection(proxied(conn, "http")),
  "the web server over TLS": (conn) => {
    dispatchProxyConnection(
      conn,
      { owner: "nobody", identity: "nobody", port: PORT, protocol: "https" },
      "guest",
    );
  },
  "the SOCKS proxy": (conn) =>
    handleSocks5Connection(conn, () => Promise.reject(new Error("nobody asked for a host"))),
};

/** Connects, ends its own direction, and answers whether the other end follows. */
async function endsAfterClient() {
  const connecting = stack.tcp.connect({ host: HOST, port: PORT });
  trackOpener(stack, "guest", connecting);
  const client: TcpConn = await connecting;
  await client.writable.close();
  const reader = client.readable.getReader();
  const ended = (async () => {
    // A greeting may come first
    for (;;) if ((await reader.read()).done) return true;
  })();
  const late = new Promise<boolean>((resolve) => {
    setTimeout(resolve, 3000, false);
  });
  return Promise.race([ended, late]);
}

for (const [name, serve] of Object.entries(SERVERS)) {
  test(`${name} keeps no connection whose client was done first`, async () => {
    let served = 0;
    service = registerService({
      port: PORT,
      label: name,
      service: "ctl",
      onConnection: (conn) => {
        served++;
        void serve(conn);
      },
    });
    expect(await endsAfterClient()).toBe(true);
    expect(served).toBe(1);
  });
}

test("9P keeps no connection whose client was done first", async () => {
  let asked = false;
  service = serveNinePTcp(
    {
      handle: (frame) => {
        asked = true;
        return frame;
      },
    },
    { port: PORT },
  );
  expect(await endsAfterClient()).toBe(true);
  expect(asked).toBe(false);
});
