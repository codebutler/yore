// apps/chirp/service/lists.ts
// Chirp's private follow list. Stored as a JSON file under /Home (the
// only writable VFS root), NOT broadcast — who you follow is local.
// Emits TOPIC_FOLLOWS_CHANGED on the bus after a successful write so the
// app re-renders the Following filter.
//
// VFS adaptation note: vfs.write(path, record) expects a record object,
// not a raw Blob. For blob-backed files the shape is:
//   { type: "file", blob: Blob, mime, size, origName }
// readBlob(path) returns rec.blob when present, which we then call .text() on.

import { stat, readBlob, write, mkdir, appDataFolder } from "../../../sdk/system/files.ts";
import { emit as busEmit } from "../../../sdk/system/bus.ts";

// A single follow/block/mute list entry — a pubkey plus the screen name it
// was recorded under (so the UI has something to render before a roster
// lookup resolves). Shared shape for all three local lists below.
export interface ListMember {
  pubkey: string;
  screenName: string;
}

/** Chirp's data folder, where the lists below are kept. */
const dir = () => appDataFolder("chirp");
const FOLLOWS_PATH = () => `${dir()}/follows.json`;
export const TOPIC_FOLLOWS_CHANGED = "yore.chirp.follows-changed";

async function ensureDir() {
  const existing = await stat(dir());
  if (!existing) await mkdir(dir());
}

export async function getFollows(): Promise<ListMember[]> {
  try {
    const blob = await readBlob(FOLLOWS_PATH());
    const text = await blob.text();
    const arr: unknown = JSON.parse(text);
    return Array.isArray(arr) ? (arr as ListMember[]) : [];
  } catch {
    return [];
  }
}

async function save(list: ListMember[]) {
  await ensureDir();
  const blob = new Blob([JSON.stringify(list)], { type: "application/json" });
  await write(FOLLOWS_PATH(), {
    type: "file",
    blob,
    mime: "application/json",
    size: blob.size,
    origName: "follows.json",
  });
  busEmit(TOPIC_FOLLOWS_CHANGED, null);
}

export async function isFollowing(pubkey: string): Promise<boolean> {
  return (await getFollows()).some((f) => f.pubkey === pubkey);
}

export async function follow(pubkey: string, screenName: string) {
  const list = await getFollows();
  if (list.some((f) => f.pubkey === pubkey)) return;
  list.push({ pubkey, screenName: screenName || "" });
  await save(list);
  // Publish kind 3 (mute publish is on by default for mutes; follows always publish).
  try {
    const { publishFollows } = await import("./net.ts");
    await publishFollows(list.map((f) => f.pubkey));
  } catch (e) {
    console.warn("[chirp] publish follows failed:", e);
  }
}

export async function unfollow(pubkey: string) {
  const prev = await getFollows();
  const list = prev.filter((f) => f.pubkey !== pubkey);
  if (list.length === prev.length) return;
  await save(list);
  try {
    const { publishFollows } = await import("./net.ts");
    await publishFollows(list.map((f) => f.pubkey));
  } catch (e) {
    console.warn("[chirp] publish follows failed:", e);
  }
}

/** Replace the entire follow list (used when publishing/importing kind 3). */
export async function setFollows(members: { pubkey: string; screenName?: string }[]) {
  const list: ListMember[] = members.map((m) => ({
    pubkey: m.pubkey,
    screenName: m.screenName || "",
  }));
  await save(list);
}

const BLOCKS_PATH = () => `${dir()}/blocks.json`;
export const TOPIC_BLOCKS_CHANGED = "yore.chirp.blocks-changed";

export async function getBlocks(): Promise<ListMember[]> {
  try {
    const blob = await readBlob(BLOCKS_PATH());
    const arr: unknown = JSON.parse(await blob.text());
    return Array.isArray(arr) ? (arr as ListMember[]) : [];
  } catch {
    return [];
  }
}

async function saveBlocks(list: ListMember[]) {
  await ensureDir();
  const blob = new Blob([JSON.stringify(list)], { type: "application/json" });
  await write(BLOCKS_PATH(), {
    type: "file",
    blob,
    mime: "application/json",
    size: blob.size,
    origName: "blocks.json",
  });
  busEmit(TOPIC_BLOCKS_CHANGED, null);
}

export async function isBlocked(pubkey: string): Promise<boolean> {
  return (await getBlocks()).some((b) => b.pubkey === pubkey);
}

export async function block(pubkey: string, screenName: string) {
  const list = await getBlocks();
  if (list.some((b) => b.pubkey === pubkey)) return;
  list.push({ pubkey, screenName: screenName || "" });
  await saveBlocks(list);
}

export async function unblock(pubkey: string) {
  const prev = await getBlocks();
  const list = prev.filter((b) => b.pubkey !== pubkey);
  if (list.length === prev.length) return;
  await saveBlocks(list);
}

// Mutes are the soft counterpart to blocks: a muted author is hidden from
// your aggregated feeds (Firehose / Following / Notifications / hashtag) but
// their events are STILL accepted, cached, and — if you run a relay —
// re-served. (A block additionally refuses their pushes; a mute does not.)
// Like follows/blocks, the mute list is local and never broadcast.
const MUTES_PATH = () => `${dir()}/mutes.json`;
export const TOPIC_MUTES_CHANGED = "yore.chirp.mutes-changed";

export async function getMutes(): Promise<ListMember[]> {
  try {
    const blob = await readBlob(MUTES_PATH());
    const arr: unknown = JSON.parse(await blob.text());
    return Array.isArray(arr) ? (arr as ListMember[]) : [];
  } catch {
    return [];
  }
}

async function saveMutes(list: ListMember[]) {
  await ensureDir();
  const blob = new Blob([JSON.stringify(list)], { type: "application/json" });
  await write(MUTES_PATH(), {
    type: "file",
    blob,
    mime: "application/json",
    size: blob.size,
    origName: "mutes.json",
  });
  busEmit(TOPIC_MUTES_CHANGED, null);
}

export async function isMuted(pubkey: string): Promise<boolean> {
  return (await getMutes()).some((m) => m.pubkey === pubkey);
}

export async function mute(pubkey: string, screenName: string) {
  const list = await getMutes();
  if (list.some((m) => m.pubkey === pubkey)) return;
  list.push({ pubkey, screenName: screenName || "" });
  await saveMutes(list);
  // Mute publish on by default (NIP-51 kind 10000).
  try {
    const { publishMutes } = await import("./net.ts");
    await publishMutes(list.map((m) => m.pubkey));
  } catch (e) {
    console.warn("[chirp] publish mutes failed:", e);
  }
}

export async function unmute(pubkey: string) {
  const prev = await getMutes();
  const list = prev.filter((m) => m.pubkey !== pubkey);
  if (list.length === prev.length) return;
  await saveMutes(list);
  try {
    const { publishMutes } = await import("./net.ts");
    await publishMutes(list.map((m) => m.pubkey));
  } catch (e) {
    console.warn("[chirp] publish mutes failed:", e);
  }
}

// Named author lists: curated groups of authors you can read as a filtered
// timeline. Stored locally like the other lists (never broadcast — your
// curation is private). Shape: [{ id, name, members: [{ pubkey, screenName }] }].
export interface AuthorList {
  id: string;
  name: string;
  members: ListMember[];
}

const LISTS_PATH = () => `${dir()}/lists.json`;
export const TOPIC_LISTS_CHANGED = "yore.chirp.lists-changed";
const NAME_MAX = 60;

export async function getLists(): Promise<AuthorList[]> {
  try {
    const blob = await readBlob(LISTS_PATH());
    const arr: unknown = JSON.parse(await blob.text());
    if (!Array.isArray(arr)) return [];
    // Defend against hand-edited / partial files: every list needs an id and a
    // members array so the UI can render without guards.
    return (arr as unknown[])
      .filter(
        (l): l is Record<string, unknown> =>
          !!l && typeof (l as Record<string, unknown>).id === "string",
      )
      .map((l) => ({
        id: l.id as string,
        name: typeof l.name === "string" ? l.name : "Untitled",
        members: Array.isArray(l.members) ? (l.members as ListMember[]) : [],
      }));
  } catch {
    return [];
  }
}

async function saveLists(list: AuthorList[]) {
  await ensureDir();
  const blob = new Blob([JSON.stringify(list)], { type: "application/json" });
  await write(LISTS_PATH(), {
    type: "file",
    blob,
    mime: "application/json",
    size: blob.size,
    origName: "lists.json",
  });
  busEmit(TOPIC_LISTS_CHANGED, null);
}

function cleanName(name: string): string {
  return (name || "").trim().slice(0, NAME_MAX);
}

function newListId(lists: AuthorList[]): string {
  let id: string;
  do {
    id = "l" + Math.random().toString(36).slice(2, 10);
  } while (lists.some((l) => l.id === id));
  return id;
}

export async function createList(name: string): Promise<AuthorList> {
  const lists = await getLists();
  const rec: AuthorList = {
    id: newListId(lists),
    name: cleanName(name) || "Untitled",
    members: [],
  };
  lists.push(rec);
  await saveLists(lists);
  return rec;
}

export async function renameList(id: string, name: string) {
  const lists = await getLists();
  const target = lists.find((l) => l.id === id);
  if (!target) return;
  target.name = cleanName(name) || target.name;
  await saveLists(lists);
}

export async function deleteList(id: string) {
  const lists = await getLists();
  const next = lists.filter((l) => l.id !== id);
  if (next.length === lists.length) return;
  await saveLists(next);
}

export async function addToList(id: string, pubkey: string, screenName: string) {
  const lists = await getLists();
  const target = lists.find((l) => l.id === id);
  if (!target || target.members.some((m) => m.pubkey === pubkey)) return;
  target.members.push({ pubkey, screenName: screenName || "" });
  await saveLists(lists);
}

export async function removeFromList(id: string, pubkey: string) {
  const lists = await getLists();
  const target = lists.find((l) => l.id === id);
  if (!target) return;
  const before = target.members.length;
  target.members = target.members.filter((m) => m.pubkey !== pubkey);
  if (target.members.length === before) return;
  await saveLists(lists);
}

// Bookmarks — NIP-51 kind 10003 public bookmark set (event ids). Local
// VFS mirror + publish on change so other Nostr clients see the same set.
const BOOKMARKS_PATH = () => `${dir()}/bookmarks.json`;
export const TOPIC_BOOKMARKS_CHANGED = "yore.chirp.bookmarks-changed";

export async function getBookmarks(): Promise<string[]> {
  try {
    const blob = await readBlob(BOOKMARKS_PATH());
    const arr: unknown = JSON.parse(await blob.text());
    return Array.isArray(arr) ? (arr as string[]).filter((id) => typeof id === "string") : [];
  } catch {
    return [];
  }
}

async function saveBookmarks(ids: string[]) {
  await ensureDir();
  const blob = new Blob([JSON.stringify(ids)], { type: "application/json" });
  await write(BOOKMARKS_PATH(), {
    type: "file",
    blob,
    mime: "application/json",
    size: blob.size,
    origName: "bookmarks.json",
  });
  busEmit(TOPIC_BOOKMARKS_CHANGED, null);
}

export async function isBookmarked(eventId: string): Promise<boolean> {
  return (await getBookmarks()).includes(eventId);
}

export async function bookmark(eventId: string) {
  const list = await getBookmarks();
  if (list.includes(eventId)) return;
  list.push(eventId);
  await saveBookmarks(list);
  try {
    const { publishBookmarks } = await import("./net.ts");
    await publishBookmarks(list);
  } catch (e) {
    console.warn("[chirp] publish bookmarks failed:", e);
  }
}

export async function unbookmark(eventId: string) {
  const prev = await getBookmarks();
  const list = prev.filter((id) => id !== eventId);
  if (list.length === prev.length) return;
  await saveBookmarks(list);
  try {
    const { publishBookmarks } = await import("./net.ts");
    await publishBookmarks(list);
  } catch (e) {
    console.warn("[chirp] publish bookmarks failed:", e);
  }
}

export async function setBookmarks(ids: string[]) {
  await saveBookmarks([...new Set(ids.filter(Boolean))]);
}
