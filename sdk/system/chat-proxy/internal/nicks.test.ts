import { describe, expect, test } from "bun:test";
import { buildNickMap, resolveNick, sanitizeNick, channelForSlug } from "./nicks.ts";

describe("nicks", () => {
  test("sanitize strips junk", () => {
    expect(sanitizeNick("Alice Smith!")).toBe("AliceSmith");
  });

  test("collision gets suffix", () => {
    const map = buildNickMap([
      {
        peerId: "p1",
        pubkey: "aa".repeat(32),
        ecdhPubkey: "",
        screenName: "alice",
        status: "available",
        awayMsg: "",
        profile: "",
        rooms: [],
        nowPlaying: "",
        playingGame: "",
        ts: 1,
      },
      {
        peerId: "p2",
        pubkey: "bb".repeat(32),
        ecdhPubkey: "",
        screenName: "alice",
        status: "available",
        awayMsg: "",
        profile: "",
        rooms: [],
        nowPlaying: "",
        playingGame: "",
        ts: 1,
      },
    ]);
    expect(map.size).toBe(2);
    const nicks = [...map.values()].map((e) => e.nick).sort();
    expect(nicks[0]!.includes("#")).toBe(true);
  });

  test("resolveNick case-insensitive", () => {
    const map = buildNickMap([
      {
        peerId: "p1",
        pubkey: "cc".repeat(32),
        ecdhPubkey: "",
        screenName: "Bob",
        status: "available",
        awayMsg: "",
        profile: "",
        rooms: [],
        nowPlaying: "",
        playingGame: "",
        ts: 1,
      },
    ]);
    expect(resolveNick(map, "bob")?.screenName).toBe("Bob");
  });

  test("channelForSlug", () => {
    expect(channelForSlug("Lobby")).toBe("#lobby");
    expect(channelForSlug("#x")).toBe("#x");
  });
});
