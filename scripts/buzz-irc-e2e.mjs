#!/usr/bin/env bun
// E2E: Buzz host + in-page fake IRC TCP into the proxy handler.
// Verifies guest identity ≠ host, room chat attribution, host→guest IM text.

import { chromium } from "playwright";
import { spawn } from "node:child_process";

const PORT = 8765;

/** @param {number} ms */
function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function ensureServer() {
  try {
    const r = await fetch(`http://127.0.0.1:${String(PORT)}/`);
    if (r.ok) return null;
  } catch {
    /* */
  }
  const child = spawn("python3", ["dev-server.py", String(PORT)], {
    cwd: "/workspace",
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (let i = 0; i < 40; i++) {
    await sleep(100);
    try {
      const r = await fetch(`http://127.0.0.1:${String(PORT)}/`);
      if (r.ok) return child;
    } catch {
      /* */
    }
  }
  throw new Error("dev-server failed to start");
}

async function main() {
  const server = await ensureServer();

  const browser = await chromium.launch({
    executablePath: chromium.executablePath(),
    args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage();
  page.on("console", (msg) => {
    const t = msg.text();
    if (t.includes("[buzz") || t.includes("FAIL") || msg.type() === "error") {
      console.log("PAGE", msg.type(), t.slice(0, 200));
    }
  });

  await page.goto(`http://127.0.0.1:${String(PORT)}/?user=XtremeHost&mocknet=1`, {
    waitUntil: "domcontentloaded",
    timeout: 60000,
  });
  await page.waitForFunction(() => !!navigator.serviceWorker.controller, { timeout: 45000 });
  await sleep(2500);

  const result = await page.evaluate(async () => {
    const enc = new TextEncoder();
    const dec = new TextDecoder();
    /** @param {number} ms */
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

    // ── fake TcpConn ──────────────────────────────────────────────────
    function makeFakeConn() {
      /** @type {ReadableStreamDefaultController<Uint8Array> | null} */
      let readerCtrl = null;
      /** @type {string[]} */
      const written = [];
      const readable = new ReadableStream({
        start(c) {
          readerCtrl = c;
        },
      });
      /** @type {WritableStream<Uint8Array|ArrayBuffer>} */
      const writable = new WritableStream({
        write(chunk) {
          written.push(dec.decode(chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk)));
        },
      });
      return {
        conn: { readable, writable },
        written,
        /** @param {string} s */ push(s) {
          readerCtrl?.enqueue(enc.encode(s.endsWith("\r\n") ? s : s + "\r\n"));
        },
        close() {
          try {
            readerCtrl?.close();
          } catch {
            /* */
          }
        },
        lines() {
          return written.join("").split(/\r?\n/).filter(Boolean);
        },
        /** @param {(line:string)=>boolean} pred @param {number} [ms] */
        async waitFor(pred, ms = 8000) {
          const start = Date.now();
          while (Date.now() - start < ms) {
            const hit = this.lines().find(pred);
            if (hit) return hit;
            await sleep(40);
          }
          throw new Error(
            "timeout: " + String(pred) + " in " + JSON.stringify(this.lines().slice(-20)),
          );
        },
      };
    }

    const id = await import("/sdk/system/identity/internal/keys.ts");
    const pub = await import("/sdk/system/identity.ts");
    await id.loadOrCreate();
    if (!id.current()?.screenName) await pub.setScreenName("XtremeHost");
    const identity = id.current();
    if (!identity?.screenName) throw new Error("IRC host identity has no screen name");
    const hostPk = identity.signingPubkey;
    const hostName = identity.screenName;

    const svc = await import("/sdk/system/chat-proxy.ts");
    await svc.ensureBuzzService("app");
    await sleep(500);

    const chat = await import("/sdk/net/chat.ts");
    const room = await chat.join("cyberpals");
    await sleep(300);

    const { handleIrcConnection } = await import("/sdk/system/chat-proxy/internal/irc/session.ts");
    const fake = makeFakeConn();
    const handled = handleIrcConnection(fake.conn);

    fake.push("NICK mac");
    fake.push("USER mac 0 * :Mac Guest");
    const notice = await fake.waitFor((l) => l.includes("Signed on as mac"));
    if (notice.includes(hostPk.slice(0, 8))) {
      throw new Error("Guest notice used HOST pubkey: " + notice);
    }
    const m = /Signed on as mac \(([0-9a-f]{8})/i.exec(notice);
    if (!m) throw new Error("No guest pubkey in notice: " + notice);
    const guestPkPrefix = m[1];

    await sleep(800);
    const presence = await import("/sdk/system/presence.ts");
    const roster = presence.getRoster();
    const mac = roster.find((r) => r.screenName === "mac");
    if (!mac)
      throw new Error(
        "mac missing from roster: " + JSON.stringify(roster.map((r) => r.screenName)),
      );
    if (mac.pubkey === hostPk) throw new Error("mac pubkey === host");
    if (!mac.pubkey.startsWith(guestPkPrefix)) throw new Error("roster pk mismatch notice");
    if (!mac.peerId.startsWith("yore-proxy:")) {
      throw new Error("expected yore-proxy peerId, got " + mac.peerId);
    }

    fake.push("JOIN #cyberpals");
    await fake.waitFor((l) => l.includes("JOIN") && l.includes("#cyberpals"));
    await sleep(400);

    fake.push("PRIVMSG #cyberpals :hello-from-mac");
    await sleep(1200);

    const members = room.members().map((m) => m.screenName);
    const storage = await import("/sdk/net/chat/store.ts");
    const msgs = await storage.messagesFor("room:cyberpals", { limit: 50 });
    /** @param {unknown} body */
    const messageText = (body) =>
      body !== null && typeof body === "object" && "text" in body ? body.text : undefined;
    const hello = msgs.find((x) => messageText(x.body) === "hello-from-mac");
    if (!hello) {
      throw new Error(
        "hello-from-mac missing; msgs=" +
          JSON.stringify(msgs.map((x) => ({ n: x.screenName, t: messageText(x.body) }))),
      );
    }
    if (hello.screenName !== "mac") {
      throw new Error("hello attributed to " + String(hello.screenName) + " not mac");
    }
    if (hello.fromPubkey === hostPk) {
      throw new Error("hello fromPubkey is HOST");
    }
    if (!members.includes("mac")) {
      throw new Error("mac not in members: " + JSON.stringify(members));
    }

    // Host → guest IM via store deliver path
    const storeMod = await import("/apps/buzz/store.ts");
    // createBuzzStore isn't the live one — use deliverLocalImToGuest + also
    // the isProxyPeerId path through a minimal deliverNow clone.
    const bridge = await import("/sdk/system/chat-proxy/internal/chat-bridge.ts");
    bridge.deliverLocalImToGuest(mac.pubkey, hostPk, hostName, "hi-from-host", false);
    const imLine = await fake.waitFor((l) => l.includes("hi-from-host"));
    if (!imLine.includes("PRIVMSG mac")) throw new Error("IM not PRIVMSG to mac: " + imLine);
    if (!imLine.includes(":" + "hi-from-host") && !imLine.endsWith("hi-from-host")) {
      // forced trailing form
      if (!imLine.includes("hi-from-host")) throw new Error("IM body missing: " + imLine);
    }

    // store.sendIm path (findPeerByPubkey → proxy peer → deliverLocalImToGuest)
    const { findPeerByPubkey, isProxyPeerId } = presence;
    const peerId = findPeerByPubkey(mac.pubkey);
    if (!peerId || !isProxyPeerId(peerId)) throw new Error("bad peerId for sendIm path");

    // Exercise store factory sendIm if we can build one
    const store = storeMod.createBuzzStore();
    await store.sendIm(mac.pubkey, "store-im-ping", undefined);
    await fake.waitFor((l) => l.includes("store-im-ping"));

    fake.push("QUIT :bye");
    fake.close();
    await Promise.race([handled, sleep(500)]);
    // Disconnect must drop the guest from the lobby roster (not leave them Online).
    await sleep(1200);
    const rosterAfterQuit = presence.getRoster().map((r) => r.screenName);
    if (rosterAfterQuit.includes("mac")) {
      throw new Error("mac still online after IRC close: " + JSON.stringify(rosterAfterQuit));
    }
    const membersAfterQuit = room.members().map((m) => m.screenName);
    if (membersAfterQuit.includes("mac")) {
      throw new Error("mac still in room after IRC close: " + JSON.stringify(membersAfterQuit));
    }

    return {
      ok: true,
      hostPk: hostPk.slice(0, 12),
      guestPk: mac.pubkey.slice(0, 12),
      notice: notice.slice(0, 120),
      members,
      helloFrom: hello.screenName,
      imLine: imLine.slice(0, 160),
      rosterAfterQuit,
    };
  });

  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) throw new Error("evaluate returned not ok");
  console.log("\n✅ ALL CHECKS PASSED");
  await browser.close();
  server?.kill("SIGTERM");
  process.exit(0);
}

main().catch((/** @type {unknown} */ e) => {
  console.error("\n❌ FAIL", e);
  process.exit(1);
});
