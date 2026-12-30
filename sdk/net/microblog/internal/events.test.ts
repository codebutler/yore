import { test, expect } from "bun:test";
import {
  noteToBlogEvent,
  noteToProfile,
  buildTextNote,
  buildReaction,
  buildMetadata,
  buildRelayList,
  NIP,
  contactsFromNote,
} from "./events.ts";
import type { NostrNote } from "../../../system/nostr.ts";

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

test("noteToBlogEvent maps kind 1 text + reply tags", () => {
  const ev = noteToBlogEvent(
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

test("a note that only mentions another is not a reply to it", () => {
  const quote = noteToBlogEvent(
    note({ kind: NIP.TEXT, content: "Worth a read", tags: [["e", "quoted", "", "mention"]] }),
  );
  expect(quote?.kind).toBe("post");
  expect(quote?.replyTo).toBeUndefined();
  expect(quote?.rootId).toBeUndefined();
});

test("buildTextNote + reaction shapes", () => {
  const n = buildTextNote({
    text: "hi #pc @x",
    media: { url: "https://x/y", hash: "d".repeat(64), mime: "image/jpeg", w: 10, h: 10 },
  });
  expect(n.kind).toBe(1);
  expect(n.tags.some((t) => t[0] === "t" && t[1] === "pc")).toBe(true);
  expect(n.tags.some((t) => t[0] === "imeta")).toBe(true);
  const r = buildReaction("eid", "author");
  expect(r.kind).toBe(7);
  expect(r.content).toBe("+");
});

test("emoji reactions map to kind reaction; + stays like", () => {
  const like = noteToBlogEvent(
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
  const emoji = noteToBlogEvent(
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

test("buildRelayList names each relay", () => {
  const r = buildRelayList(["wss://relay.example"]);
  expect(r.kind).toBe(NIP.RELAY_LIST);
  expect(r.tags[0]).toEqual(["r", "wss://relay.example"]);
});

test("a new card keeps what the old one said that this desktop has no field for", () => {
  const card = buildMetadata(
    { name: "Ada", bio: "", picture: "https://x/a.png", nip05: "", website: "" },
    { name: "A", display_name: "A", about: "old", lud16: "ada@pay", banner: "https://x/b.png" },
  );
  expect(JSON.parse(card.content)).toEqual({
    name: "Ada",
    display_name: "Ada",
    picture: "https://x/a.png",
    lud16: "ada@pay",
    banner: "https://x/b.png",
  });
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

test("a reply names its root and parent and tags the people it is for", () => {
  const reply = buildTextNote({
    text: "yes",
    replyTo: "parent",
    rootId: "root",
    mentions: ["pk1", "pk2", "pk1"],
  });
  expect(reply.tags).toEqual([
    ["e", "root", "", "root"],
    ["e", "parent", "", "reply"],
    ["p", "pk1"],
    ["p", "pk2"],
  ]);
});

test("a repost's content is its comment, but not another client's copy of the original", () => {
  const repost = (content: string) =>
    noteToBlogEvent(note({ kind: NIP.REPOST, content, tags: [["e", "eid"]] }))?.comment;
  expect(repost("so true")).toBe("so true");
  expect(repost("")).toBeUndefined();
  expect(repost(JSON.stringify({ id: "eid", content: "hi", sig: "c" }))).toBeUndefined();
});
