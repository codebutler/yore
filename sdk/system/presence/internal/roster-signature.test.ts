import { expect, test } from "bun:test";
import { generateKeypair } from "../../identity/internal/keys.ts";
import { sign, checkLobbyPresence } from "../../../net/chat/internal/protocol.ts";
import { putRoster, getByPubkey, resetPresenceForTests } from "./roster.ts";

test("replayed lobby presence cannot bind Alice to another transport peer", async () => {
  const alice = generateKeypair();
  const now = Date.now();
  const inner = {
    pubkey: alice.nostrPubkey,
    ecdhPubkey: alice.nostrPubkey,
    screenName: "Alice",
    status: "available",
    awayMsg: "",
    profile: "",
    rooms: [],
    nowPlaying: "",
    playingGame: "",
    ts: now,
    peerId: "alice-peer",
    presenceVersion: 2 as const,
  };
  const payload = { ...inner, sig: await sign(inner, alice.nostrPrivKey) };
  expect((await checkLobbyPresence(payload, "alice-peer", now)).ok).toBe(true);
  expect((await checkLobbyPresence(payload, "mallory-peer", now)).reject).toBe("wrong-peer");
  const stale = { ...inner, ts: now - 60_001 };
  expect(
    (
      await checkLobbyPresence(
        { ...stale, sig: await sign(stale, alice.nostrPrivKey) },
        "alice-peer",
        now,
      )
    ).reject,
  ).toBe("stale-presence");
  const future = { ...inner, ts: now + 300_001 };
  expect(
    (
      await checkLobbyPresence(
        { ...future, sig: await sign(future, alice.nostrPrivKey) },
        "alice-peer",
        now,
      )
    ).reject,
  ).toBe("future-ts");
  expect(
    (await checkLobbyPresence({ ...payload, presenceVersion: undefined }, "alice-peer", now))
      .reject,
  ).toBe("legacy");

  resetPresenceForTests();
  expect(putRoster("alice-peer", inner).applied).toBe(true);
  expect(putRoster("mallory-peer", inner).applied).toBe(false);
  expect(getByPubkey(alice.nostrPubkey)?.peerId).toBe("alice-peer");
  resetPresenceForTests();
});

test("a signed hello carries the sender's My Card, and a malformed card is refused", async () => {
  const ada = generateKeypair();
  const now = Date.now();
  const card = {
    name: "Ada Lovelace",
    phone: "+44 20 7946 0958",
    email: "ada@example.com",
    address: "",
    website: "",
    note: "",
  };
  const inner = {
    pubkey: ada.nostrPubkey,
    ecdhPubkey: ada.nostrPubkey,
    screenName: "ada",
    status: "available",
    awayMsg: "",
    profile: "",
    rooms: [],
    nowPlaying: "",
    playingGame: "",
    card,
    ts: now,
    peerId: "ada-peer",
    presenceVersion: 2 as const,
  };
  const payload = { ...inner, sig: await sign(inner, ada.nostrPrivKey) };
  expect((await checkLobbyPresence(payload, "ada-peer", now)).ok).toBe(true);
  // A card edited in flight no longer matches its signature.
  const edited = { ...payload, card: { ...card, phone: "555" } };
  expect((await checkLobbyPresence(edited, "ada-peer", now)).reject).toBe("bad-sig");
  // A card that is not a contact card is refused, signed or not.
  const odd = { ...inner, card: { ...card, script: "x" } };
  const oddPayload = { ...odd, sig: await sign(odd, ada.nostrPrivKey) };
  expect((await checkLobbyPresence(oddPayload, "ada-peer", now)).reject).toBe("shape");

  resetPresenceForTests();
  putRoster("ada-peer", inner);
  expect(getByPubkey(ada.nostrPubkey)?.card).toEqual(card);
  const bare = { ...inner, ts: now + 1 } as Partial<typeof inner>;
  delete bare.card;
  putRoster("ada-peer", bare as typeof inner);
  expect(getByPubkey(ada.nostrPubkey)?.card).toBeNull();
  resetPresenceForTests();
});
