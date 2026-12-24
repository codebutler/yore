/** @import {ChirpEvent} from "../../apps/chirp/store.ts" */
import { chromium } from "playwright";
const exe = process.env.CHROMIUM_PATH;
const b = await chromium.launch({
  args: ["--no-sandbox"],
  ...(exe ? { executablePath: exe } : {}),
});
const p = await b.newPage();
/** @type {string[]} */
const errs = [];
p.on("pageerror", (e) => errs.push(e.message));
await p.goto(
  `http://localhost:${String(process.env.PORT || 8099)}/?user=Acts&mocknet=1&mocknostr=1`,
);
const ok = await p.evaluate(async () => {
  const net = await import("/apps/chirp/service/net.ts");
  const proto = await import("/apps/chirp/service/protocol.ts");
  /** @type {ChirpEvent[]} */
  const got = [];
  await net.start({ onEvent: (e) => got.push(e), onRoster: () => {}, onProfile: () => {} });
  const base = await net.post("parent #tag @nobody");
  const lk = await net.like(base.id, base.author);
  const rp = await net.repost(base.id, base.author, "quote!");
  const re = await net.reply("a reply", base.id, base.author);
  for (const ev of [base, lk, rp, re])
    if (!(await proto.verifyEvent(ev))) throw new Error("verify failed " + ev.kind);
  if (lk.kind !== "like" || lk.target !== base.id) throw new Error("bad like");
  if (rp.kind !== "repost" || rp.comment !== "quote!") throw new Error("bad repost");
  if (re.replyTo !== base.id) throw new Error("bad reply");
  if (!got.find((e) => e.id === lk.id)) throw new Error("like not looped back");
  return true;
});
if (errs.length) throw new Error("page errors: " + errs.join("; "));
console.log("interactions verify:", ok ? "PASS" : "FAIL");
await b.close();
if (!ok) process.exit(1);
