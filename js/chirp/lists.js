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

async function save(list) {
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

export async function isFollowing(pubkey) {
  return (await getFollows()).some((f) => f.pubkey === pubkey);
}

export async function follow(pubkey, screenName) {
  const list = await getFollows();
  if (list.some((f) => f.pubkey === pubkey)) return;
  list.push({ pubkey, screenName: screenName || "" });
  await save(list);
}

export async function unfollow(pubkey) {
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

async function saveBlocks(list) {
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

export async function isBlocked(pubkey) {
  return (await getBlocks()).some((b) => b.pubkey === pubkey);
}

export async function block(pubkey, screenName) {
  const list = await getBlocks();
  if (list.some((b) => b.pubkey === pubkey)) return;
  list.push({ pubkey, screenName: screenName || "" });
  await saveBlocks(list);
}

export async function unblock(pubkey) {
  const prev = await getBlocks();
  const list = prev.filter((b) => b.pubkey !== pubkey);
  if (list.length === prev.length) return;
  await saveBlocks(list);
}
