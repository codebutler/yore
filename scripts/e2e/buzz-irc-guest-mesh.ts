// In-page probe: three raw IRC clients on the Buzz proxy (10.0.2.1:6667) join one
// room and trade room lines and DMs. Every local guest shares the desktop's one
// Trystero peer, so room lines between them must be delivered in-process
// (chat-bridge.ts sendBridgeChat). Run on a booted desktop:
//
//   bunx agent-browser --session S eval "(async () => JSON.stringify(await (await import('/scripts/e2e/buzz-irc-guest-mesh.ts')).probeGuestMesh()))()"
//
// `ok` is true when every guest heard the other two guests' room lines and Buzz's
// room view heard all three.
import * as vnet from "../../sdk/system/vnet.ts";
import { on } from "../../sdk/system/bus.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function probeGuestMesh(room = "meshprobe") {
  if (!vnet.isEnabled()) await vnet.enable({ persist: false });
  const buzzSeen: string[] = [];
  const off = on(
    "yore.buzz.proxy.room-chat",
    (p: { screenName?: string; body?: { text?: string } }) =>
      buzzSeen.push(`${p.screenName}:${p.body?.text}`),
  );
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const nicks = ["meshA", "meshB", "meshC"];
  const clients = await Promise.all(
    nicks.map(async (nick) => {
      const s = await vnet.hostConnect("10.0.2.1", 6667);
      const lines: string[] = [];
      let buf = "";
      s.onData = (b) => {
        buf += dec.decode(b);
        for (let i; (i = buf.indexOf("\r\n")) >= 0; buf = buf.slice(i + 2))
          lines.push(buf.slice(0, i));
      };
      const send = (l: string) => s.send(enc.encode(l + "\r\n"));
      send(`NICK ${nick}`);
      send(`USER ${nick} 0 * :${nick}`);
      return { nick, lines, send, close: () => s.close() };
    }),
  );
  try {
    for (const c of clients) {
      for (let i = 0; i < 100 && !c.lines.some((l) => / 001 /.test(l)); i++) await sleep(100);
    }
    for (const c of clients) c.send(`JOIN #${room}`);
    await sleep(2500);
    for (const c of clients) c.send(`PRIVMSG #${room} :room line from ${c.nick}`);
    await sleep(1500);
    const heard = Object.fromEntries(
      clients.map((c) => [c.nick, c.lines.filter((l) => l.includes(`PRIVMSG #${room}`))]),
    );
    const ok =
      clients.every((c) =>
        clients.every(
          (o) => o === c || heard[c.nick].some((l) => l.includes(`room line from ${o.nick}`)),
        ),
      ) && nicks.every((n) => buzzSeen.includes(`${n}:room line from ${n}`));
    return { ok, heard, buzzSeen };
  } finally {
    off();
    for (const c of clients) c.close();
  }
}
