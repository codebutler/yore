import { test, expect } from "bun:test";
import {
  noteToChirpEvent,
  noteToProfile,
  buildTextNote,
  buildReaction,
  buildBookmarkList,
  buildRelayList,
  NIP,
  contactsFromNote,
} from "./nip.ts";
import type { NostrNote } from "../../../sdk/system/nostr.ts";

function note(over: Partial<NostrNote> & { kind: number }): NostrNote {
  return {
    id: "a".repeat(64),
    pubkey: "b".repeat(64),
    createdAt: 1700000000,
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

test("emoji reactions map to kind reaction; + stays like", () => {
  const like = noteToChirpEvent(
    note({
      kind: NIP.REACTION,
      content: "+",
      tags: [
        ["e", "eid"],
        ["p", "pk"],
      ],
    }),
  );
  expect(like?.kind).toBe("like");
  const emoji = noteToChirpEvent(
    note({
      kind: NIP.REACTION,
      content: "🔥",
      tags: [
        ["e", "eid"],
        ["p", "pk"],
      ],
    }),
  );
  expect(emoji?.kind).toBe("reaction");
  expect(emoji?.content).toBe("🔥");
});

test("buildBookmarkList + buildRelayList shapes", () => {
  const b = buildBookmarkList(["aa".repeat(32)]);
  expect(b.kind).toBe(NIP.BOOKMARK_LIST);
  expect(b.tags[0]).toEqual(["e", "aa".repeat(32)]);
  const r = buildRelayList(["wss://relay.example"]);
  expect(r.kind).toBe(NIP.RELAY_LIST);
  expect(r.tags[0]).toEqual(["r", "wss://relay.example"]);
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

test("metadata rejects primitive and null JSON while retaining object fields", () => {
  for (const content of ["null", "1", "false", JSON.stringify("name")]) {
    expect(noteToProfile(note({ kind: NIP.METADATA, content }))).toBeNull();
  }
  const raw = { name: "Alice", about: "About", custom: { untouched: true } };
  const profile = noteToProfile(note({ kind: NIP.METADATA, content: JSON.stringify(raw) }));
  expect(profile?.name).toBe("Alice");
  expect(profile?.raw).toEqual(raw);
  expect(noteToProfile(note({ kind: NIP.METADATA, content: "[]" }))?.raw).toEqual([]);
});
