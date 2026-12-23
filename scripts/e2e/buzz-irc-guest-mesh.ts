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
import { parseIrcLine } from "../../sdk/system/chat-proxy/internal/irc/framing.ts";
import { joinRoom, leaveRoom, roomMembers } from "../../sdk/net/chat/internal/rooms.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function probeGuestMesh(room = "meshprobe") {
  if (!vnet.isEnabled()) await vnet.enable({ persist: false });
  const buzzSeen: string[] = [];
  const off = on(
    "yore.buzz.proxy.room-chat",
    (p: { screenName?: string; body?: { text?: string } }) =>
      buzzSeen.push(`${String(p.screenName)}:${String(p.body?.text)}`),
  );
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const nicks = ["meshA", "meshB", "meshC"];
  const clients = await Promise.all(
    nicks.map(async (nick) => {
      const s = await vnet.hostConnect("10.0.2.1", 6667, "emulated");
      const lines: string[] = [];
      let buf = "";
      s.onData = (b) => {
        buf += dec.decode(b);
        for (let i; (i = buf.indexOf("\r\n")) >= 0; buf = buf.slice(i + 2))
          lines.push(buf.slice(0, i));
      };
      const send = (l: string) => {
        s.send(enc.encode(l + "\r\n"));
      };
      send(`NICK ${nick}`);
      send(`USER ${nick} 0 * :${nick}`);
      return {
        nick,
        lines,
        send,
        close: () => {
          s.close();
        },
      };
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

/** Check live JOIN/PART fanout and channel-specific NAMES on real IRC sockets. */
export async function probeRoomMembership(room = "membershipprobe") {
  if (!vnet.isEnabled()) await vnet.enable({ persist: false });
  await joinRoom(room);
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const nicks = ["memberA", "memberB", "memberC"];
  const clients = await Promise.all(
    nicks.map(async (nick) => {
      const socket = await vnet.hostConnect("10.0.2.1", 6667, "emulated");
      const lines: string[] = [];
      let buffer = "";
      socket.onData = (data) => {
        buffer += dec.decode(data);
        for (let end; (end = buffer.indexOf("\r\n")) >= 0; buffer = buffer.slice(end + 2)) {
          lines.push(buffer.slice(0, end));
        }
      };
      const send = (line: string) => {
        socket.send(enc.encode(line + "\r\n"));
      };
      send(`NICK ${nick}`);
      send(`USER ${nick} 0 * :${nick}`);
      return {
        nick,
        lines,
        send,
        close: () => {
          socket.close();
        },
      };
    }),
  );
  const waitFor = async (client: (typeof clients)[number], match: (line: string) => boolean) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (client.lines.some(match)) return true;
      await sleep(100);
    }
    return false;
  };
  const names = async (client: (typeof clients)[number], channel: string) => {
    const start = client.lines.length;
    client.send(`NAMES ${channel}`);
    for (let attempt = 0; attempt < 100; attempt++) {
      const replies = client.lines.slice(start).map(parseIrcLine);
      if (replies.some((reply) => reply.command === "366" && reply.params[1] === channel)) {
        return replies
          .filter((reply) => reply.command === "353" && reply.params[2] === channel)
          .flatMap((reply) => reply.params.at(3)?.split(" ") || [])
          .filter((name) => nicks.includes(name));
      }
      await sleep(100);
    }
    return [];
  };
  try {
    for (const client of clients) {
      if (!(await waitFor(client, (line) => parseIrcLine(line).command === "001"))) {
        return { ok: false, reason: `${client.nick} did not register` };
      }
    }
    const [a, b, c] = clients;
    a.send(`JOIN #${room}`);
    await waitFor(a, (line) => line.includes(` 366 ${a.nick} #${room} `));
    const first = await names(a, `#${room}`);

    b.send(`JOIN #${room}`);
    const sawBJoin = await waitFor(a, (line) =>
      line.includes(`memberB!memberB@buzz.internal JOIN #${room}`),
    );
    const second = await names(b, `#${room}`);

    c.send(`JOIN #${room}`);
    const sawCJoin = await Promise.all(
      [a, b].map((client) =>
        waitFor(client, (line) => line.includes(`memberC!memberC@buzz.internal JOIN #${room}`)),
      ),
    );
    const third = await Promise.all(clients.map((client) => names(client, `#${room}`)));

    b.send("NICK memberTux");
    const sawBNick = await Promise.all(
      clients.map((client) =>
        waitFor(client, (line) => line.includes("memberB!memberB@buzz.internal NICK :memberTux")),
      ),
    );
    b.nick = "memberTux";
    nicks[1] = "memberTux";
    const afterNick = await Promise.all(clients.map((client) => names(client, `#${room}`)));
    const buzzAfterNick = roomMembers(room).map((member) => member.screenName);

    c.send(`JOIN #${room}-other`);
    await waitFor(c, (line) => line.includes(` 366 ${c.nick} #${room}-other `));
    const other = await names(a, `#${room}-other`);

    b.send(`PART #${room}`);
    const sawBPart = await Promise.all(
      [a, c].map((client) =>
        waitFor(client, (line) => line.includes(`memberTux!memberTux@buzz.internal PART #${room}`)),
      ),
    );
    const afterPart = await Promise.all([a, c].map((client) => names(client, `#${room}`)));
    const same = (actual: string[], expected: string[]) =>
      actual.length === expected.length && expected.every((nick) => actual.includes(nick));
    return {
      ok:
        same(first, ["memberA"]) &&
        sawBJoin &&
        same(second, ["memberA", "memberB"]) &&
        sawCJoin.every(Boolean) &&
        third.every((list) => same(list, ["memberA", "memberB", "memberC"])) &&
        sawBNick.every(Boolean) &&
        afterNick.every((list) => same(list, nicks)) &&
        buzzAfterNick.includes("memberTux") &&
        !buzzAfterNick.includes("memberB") &&
        same(other, ["memberC"]) &&
        sawBPart.every(Boolean) &&
        afterPart.every((list) => same(list, ["memberA", "memberC"])),
      first,
      sawBJoin,
      second,
      sawCJoin,
      third,
      sawBNick,
      afterNick,
      buzzAfterNick,
      other,
      sawBPart,
      afterPart,
    };
  } finally {
    for (const client of clients) client.close();
    await leaveRoom(room);
  }
}
