// js/chirp/lists.js
// Chirp's private follow list. Stored as a JSON file under /Home (the
// only writable VFS root), NOT broadcast — who you follow is local.
// Emits TOPIC_FOLLOWS_CHANGED on the bus after a successful write so the
// app re-renders the Following filter.
//
// VFS adaptation note: vfs.write(path, record) expects a record object,
// not a raw Blob. For blob-backed files the shape is:
//   { type: "file", blob: Blob, mime, size, origName }
// readBlob(path) returns rec.blob when present, which we then call .text() on.

import { stat, readBlob, write, mkdir } from "../vfs/index.js";
import { emit as busEmit } from "../bus.js";

export const FOLLOWS_PATH = "/Home/Library/Chirp/follows.json";
const DIR = "/Home/Library/Chirp";
export const TOPIC_FOLLOWS_CHANGED = "cb.chirp.follows-changed";

async function ensureDir() {
  const existing = await stat(DIR);
  if (!existing) await mkdir(DIR);
}

export async function getFollows() {
  try {
    const blob = await readBlob(FOLLOWS_PATH);
    const text = await blob.text();
    const arr = JSON.parse(text);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

async function save(list: any[]) {
  await ensureDir();
  const blob = new Blob([JSON.stringify(list)], { type: "application/json" });
  await write(FOLLOWS_PATH, {
    type: "file",
    blob,
    mime: "application/json",
    size: blob.size,
    origName: "follows.json",
  });
  busEmit(TOPIC_FOLLOWS_CHANGED, null);
}

export async function isFollowing(pubkey: any) {
  return (await getFollows()).some((f) => f.pubkey === pubkey);
}

export async function follow(pubkey: string, screenName: string) {
  const list = await getFollows();
  if (list.some((f) => f.pubkey === pubkey)) return;
  list.push({ pubkey, screenName: screenName || "" });
  await save(list);
}

export async function unfollow(pubkey: string) {
  const prev = await getFollows();
  const list = prev.filter((f) => f.pubkey !== pubkey);
  if (list.length === prev.length) return;
  await save(list);
}

export const BLOCKS_PATH = "/Home/Library/Chirp/blocks.json";
export const TOPIC_BLOCKS_CHANGED = "cb.chirp.blocks-changed";

export async function getBlocks() {
  try {
    const blob = await readBlob(BLOCKS_PATH);
    const arr = JSON.parse(await blob.text());
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

async function saveBlocks(list: any[]) {
  await ensureDir();
  const blob = new Blob([JSON.stringify(list)], { type: "application/json" });
  await write(BLOCKS_PATH, {
    type: "file",
    blob,
    mime: "application/json",
    size: blob.size,
    origName: "blocks.json",
  });
  busEmit(TOPIC_BLOCKS_CHANGED, null);
}

export async function isBlocked(pubkey: any) {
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
export const MUTES_PATH = "/Home/Library/Chirp/mutes.json";
export const TOPIC_MUTES_CHANGED = "cb.chirp.mutes-changed";

export async function getMutes() {
  try {
    const blob = await readBlob(MUTES_PATH);
    const arr = JSON.parse(await blob.text());
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

async function saveMutes(list: any[]) {
  await ensureDir();
  const blob = new Blob([JSON.stringify(list)], { type: "application/json" });
  await write(MUTES_PATH, {
    type: "file",
    blob,
    mime: "application/json",
    size: blob.size,
    origName: "mutes.json",
  });
  busEmit(TOPIC_MUTES_CHANGED, null);
}

export async function isMuted(pubkey: any) {
  return (await getMutes()).some((m) => m.pubkey === pubkey);
}

export async function mute(pubkey: string, screenName: string) {
  const list = await getMutes();
  if (list.some((m) => m.pubkey === pubkey)) return;
  list.push({ pubkey, screenName: screenName || "" });
  await saveMutes(list);
}

export async function unmute(pubkey: string) {
  const prev = await getMutes();
  const list = prev.filter((m) => m.pubkey !== pubkey);
  if (list.length === prev.length) return;
  await saveMutes(list);
}

// Named author lists: curated groups of authors you can read as a filtered
// timeline. Stored locally like the other lists (never broadcast — your
// curation is private). Shape: [{ id, name, members: [{ pubkey, screenName }] }].
export const LISTS_PATH = "/Home/Library/Chirp/lists.json";
export const TOPIC_LISTS_CHANGED = "cb.chirp.lists-changed";
const NAME_MAX = 60;

export async function getLists() {
  try {
    const blob = await readBlob(LISTS_PATH);
    const arr = JSON.parse(await blob.text());
    if (!Array.isArray(arr)) return [];
    // Defend against hand-edited / partial files: every list needs an id and a
    // members array so the UI can render without guards.
    return arr
      .filter((l) => l && typeof l.id === "string")
      .map((l) => ({
        id: l.id,
        name: typeof l.name === "string" ? l.name : "Untitled",
        members: Array.isArray(l.members) ? l.members : [],
      }));
  } catch {
    return [];
  }
}

async function saveLists(list: { id: any; name: any; members: any; }[]) {
  await ensureDir();
  const blob = new Blob([JSON.stringify(list)], { type: "application/json" });
  await write(LISTS_PATH, {
    type: "file",
    blob,
    mime: "application/json",
    size: blob.size,
    origName: "lists.json",
  });
  busEmit(TOPIC_LISTS_CHANGED, null);
}

function cleanName(name: any) {
  return String(name || "")
    .trim()
    .slice(0, NAME_MAX);
}

function newListId(lists: any[]) {
  let id: string;
  do {
    id = "l" + Math.random().toString(36).slice(2, 10);
  } while (lists.some((l: { id: any; }) => l.id === id));
  return id;
}

export async function createList(name: string) {
  const lists = await getLists();
  const rec = { id: newListId(lists), name: cleanName(name) || "Untitled", members: [] };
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
  if (!target || target.members.some((m: { pubkey: any; }) => m.pubkey === pubkey)) return;
  target.members.push({ pubkey, screenName: screenName || "" });
  await saveLists(lists);
}

export async function removeFromList(id: any, pubkey: string) {
  const lists = await getLists();
  const target = lists.find((l) => l.id === id);
  if (!target) return;
  const before = target.members.length;
  target.members = target.members.filter((m: { pubkey: any; }) => m.pubkey !== pubkey);
  if (target.members.length === before) return;
  await saveLists(lists);
}
