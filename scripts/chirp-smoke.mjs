// Chirp mocknostr smoke — compose, like, delete, the Msgs tab and Bookmarks view,
// Cards Chat vs Message help, NIP-21 openUrl. Run from repo root:
//   python3 dev-server.py 8078 &
//   node scripts/chirp-smoke.mjs [port]
import { chromium } from "playwright";

const port = process.argv[2] || "8078";
const url = `http://localhost:${port}/?user=chirpsmoke&mocknet=1&mocknostr=1`;
const browser = await chromium.launch({
  headless: true,
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
await page.addInitScript(() => {
  localStorage["yore.boot.mobileWarningDismissed"] = "1";
});
await page.goto(url, { waitUntil: "networkidle" });
await page.waitForTimeout(2000);

await page.evaluate(async () => {
  const reg = await import("/sdk/system/apps.ts");
  await reg.openApp("chirp");
  await new Promise((r) => setTimeout(r, 1200));
});
await page.waitForSelector('.yore-window[app="chirp"]', { timeout: 15000 });

function chirpBodyText() {
  return page.evaluate(() => {
    const w = document.querySelector('.yore-window[app="chirp"]');
    /** @type {unknown} */ const root = w ? Reflect.get(w, "$root") : undefined;
    if (root != null && !(root instanceof Element) && !(root instanceof DocumentFragment))
      throw new TypeError("Chirp probe requires a DOM window root");
    return root?.textContent || "";
  });
}

// Compose + publish a note under mocknostr
const composed = await page.evaluate(async () => {
  const net = await import("/apps/chirp/service/net.ts");
  const ev = await net.post("smoke note from chirp-smoke #" + String(Date.now()));
  return { id: ev.id, kind: ev.kind, text: ev.text };
});
if (!composed.id || composed.kind !== "post") {
  throw new Error("FAIL: compose/publish did not return a post: " + JSON.stringify(composed));
}
console.log("PASS: compose/publish via mocknostr");

// Like + reaction
const liked = await page.evaluate(async (id) => {
  const net = await import("/apps/chirp/service/net.ts");
  const me = (await import("/sdk/system/identity/internal/keys.ts")).current();
  if (!me) throw new Error("Chirp smoke identity missing");
  const like = await net.like(id, me.signingPubkey);
  const react = await net.react(id, me.signingPubkey, "🔥");
  return { likeKind: like.kind, reactKind: react.kind, reactContent: react.content };
}, composed.id);
if (liked.likeKind !== "like" || liked.reactKind !== "reaction") {
  throw new Error("FAIL: like/react shapes: " + JSON.stringify(liked));
}
console.log("PASS: like + emoji reaction");

await page.evaluate(async (id) => {
  const net = await import("/apps/chirp/service/net.ts");
  await net.deleteNote([id], "smoke delete");
}, composed.id);
console.log("PASS: delete note request");

const body = await chirpBodyText();
if (!/Msgs/i.test(body)) throw new Error("FAIL: Msgs tab missing from Chirp UI");
console.log("PASS: Msgs tab present");
// Bookmarks moved to the titlebar menu; its view is still in the window.
if (!/No bookmarks yet/i.test(body)) throw new Error("FAIL: Bookmarks view missing");
console.log("PASS: Bookmarks view present");
if (!/Home/i.test(body) || !/Network/i.test(body) || !/Mentions/i.test(body)) {
  throw new Error("FAIL: Home/Network/Mentions tabs missing");
}
console.log("PASS: Home + Network + Mentions tabs present");

const cardsHelp = await page.evaluate(async () => {
  const res = await fetch(new URL("apps/cards/help.md", location.href).href);
  return await res.text();
});
if (!/Chat \(live\)/.test(cardsHelp) || !/\*\*Message\*\*/.test(cardsHelp)) {
  throw new Error("FAIL: Cards help missing Chat (live) vs Message distinction");
}
console.log("PASS: Cards Chat (live) vs Message documented");

await page.evaluate(async () => {
  const reg = await import("/sdk/system/apps.ts");
  const chirp = await reg.loadAppModule("chirp");
  const id = await import("/sdk/system/identity/internal/keys.ts");
  const me = id.current() || (await id.loadOrCreate());
  const { encodeNpub } = await import("/sdk/system/nostr/internal/ensure.ts");
  if (!chirp.openUrl) throw new Error("Chirp has no openUrl handler");
  await chirp.openUrl("nostr:" + encodeNpub(me.signingPubkey));
});
console.log("PASS: nostr: npub openUrl");

// Screenshot for visual check
await page.screenshot({ path: "/tmp/chirp-smoke-after.png", fullPage: false });
console.log("PASS: screenshot /tmp/chirp-smoke-after.png");

await browser.close();
console.log("ALL PASS");
