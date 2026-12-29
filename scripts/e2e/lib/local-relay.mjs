// A YoreNet relay on this computer, for a script whose desktops must meet each
// other and nobody else. `mocknet=1` alone joins no relay, so its desktops
// meet no one (sdk/system/yorenet/internal/relays.ts).
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import path from "node:path";

async function freePort() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  server.close();
  if (!address || typeof address === "string") throw new Error("no free port");
  return address.port;
}

/** Starts a relay that ends with the script. Every page takes `flags` in its address, from its first
 *  load on; `browserArgs` lets two browsers here find each other by address. */
export async function startLocalRelay() {
  const port = await freePort();
  const relay = spawn(
    "bun",
    [path.join(import.meta.dirname, "..", "local-nostr-relay.ts"), String(port)],
    { stdio: ["ignore", "ignore", "inherit"] },
  );
  relay.unref();
  process.on("exit", () => relay.kill());
  return {
    flags: `mocknet=1&netrelay=${encodeURIComponent(`ws://127.0.0.1:${String(port)}/`)}`,
    browserArgs: "--disable-features=WebRtcHideLocalIpsWithMdns",
  };
}
