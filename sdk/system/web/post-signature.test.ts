import { expect, test } from "bun:test";
import { bytesToHex } from "../../std/hex.ts";
import { generateKeypair, signBytes } from "../identity/internal/keys.ts";
import { postMessage, verifyPost } from "./post-signature.ts";
import { renderPage } from "./render.ts";

test("POST identity proof binds site, path, query, fields, name, and time", async () => {
  const { nostrPrivKey, nostrPubkey } = generateKeypair();
  const site = "a".repeat(64);
  const query = { ref: "home" };
  const body = { entry: "Hello" };
  const base = { pubkey: nostrPubkey, screenName: "Alice", time: new Date().toISOString() };
  const auth = {
    ...base,
    signature: bytesToHex(await signBytes(nostrPrivKey, postMessage(site, "/", query, body, base))),
  };
  expect(await verifyPost(site, "/", query, body, auth)).toEqual(auth);
  expect(await verifyPost("b".repeat(64), "/", query, body, auth)).toBeNull();
  expect(await verifyPost(site, "/other", query, body, auth)).toBeNull();
  expect(await verifyPost(site, "/", { ref: "other" }, body, auth)).toBeNull();
  expect(await verifyPost(site, "/", query, { entry: "Changed" }, auth)).toBeNull();
  expect(await verifyPost(site, "/", query, body, { ...auth, screenName: "Mallory" })).toBeNull();
  expect(await verifyPost(site, "/", query, body, { ...auth, time: "2000-01-01" })).toBeNull();
  expect(
    await verifyPost(site, "/", query, body, {
      ...auth,
      time: `${auth.time}" data-extra="unsafe`,
    }),
  ).toBeNull();
});

test("a page sees verified identity separate from its form fields", async () => {
  const page =
    '<?wren System.print(Req.signed) ?><?= Req.screenName ?> <?= Req.signer ?> <?= Req.markdown(Req.post("entry")) ?>';
  const post = { entry: "<b>Alice</b>", screenName: "Mallory" };
  const unsigned = await renderPage(page, { method: "POST", post, preview: true });
  expect(unsigned).toContain("false");
  expect(unsigned).not.toContain("Mallory");
  const signed = await renderPage(page, {
    method: "POST",
    post,
    preview: true,
    signer: {
      pubkey: "c".repeat(64),
      screenName: "Alice",
      time: new Date().toISOString(),
      signature: "d".repeat(128),
    },
  });
  expect(signed).toContain("true");
  expect(signed).toContain("Alice");
  expect(signed).toContain("c".repeat(64));
  expect(signed).toContain("\\<b\\>Alice\\</b\\>");
});
