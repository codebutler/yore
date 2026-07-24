import { test, expect } from "bun:test";
import { noteToChirpEvent, buildTextNote, buildReaction, NIP, contactsFromNote } from "./nip.ts";
import type { NostrNote } from "../nostr/ensure.ts";

function note(over: Partial<NostrNote> & { kind: number }): NostrNote {
  return {
    id: "a".repeat(64),
    pubkey: "b".repeat(64),
    created_at: 1700000000,
    tags: [],
    content: "",
    sig: "c".repeat(64),
    ...over,
  };
}

test("noteToChirpEvent maps kind 1 text + reply tags", () => {
  const ev = noteToChirpEvent(
    note({
      kind: NIP.TEXT,
      content: "hello #nostr",
      tags: [
        ["e", "rootid", "", "root"],
        ["e", "parentid", "", "reply"],
        ["t", "nostr"],
      ],
    }),
  );
  expect(ev?.kind).toBe("post");
  expect(ev?.text).toBe("hello #nostr");
  expect(ev?.replyTo).toBe("parentid");
});

test("buildTextNote + reaction shapes", () => {
  const n = buildTextNote({
    text: "hi #pc @x",
    mediaUrl: "https://x/y",
    mediaHash: "d".repeat(64),
    mediaMime: "image/jpeg",
    mediaW: 10,
    mediaH: 10,
  });
  expect(n.kind).toBe(1);
  expect(n.tags.some((t) => t[0] === "t" && t[1] === "pc")).toBe(true);
  expect(n.tags.some((t) => t[0] === "imeta")).toBe(true);
  const r = buildReaction("eid", "author");
  expect(r.kind).toBe(7);
  expect(r.content).toBe("+");
});

test("contactsFromNote extracts p tags", () => {
  const pks = contactsFromNote(
    note({
      kind: NIP.CONTACTS,
      tags: [
        ["p", "aa".repeat(32)],
        ["p", "bb".repeat(32)],
      ],
    }),
  );
  expect(pks).toEqual(["aa".repeat(32), "bb".repeat(32)]);
});
