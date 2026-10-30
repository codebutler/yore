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
