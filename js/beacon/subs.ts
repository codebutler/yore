// js/beacon/subs.js
// Beacon's subscription list — the feeds (author pubkeys) you follow.
// Stored as a JSON file under /Home (the only writable VFS root), NOT
// broadcast: who you subscribe to is local/private. Emits
// TOPIC_SUBS_CHANGED on the bus after a successful write so the reader
// re-renders its sidebar.

import { stat, readBlob, write, mkdir } from "../vfs/index.ts";
import { emit as busEmit } from "../bus.ts";

export const SUBS_PATH = "/Home/Library/Beacon/subscriptions.json";
const DIR = "/Home/Library/Beacon";
export const TOPIC_SUBS_CHANGED = "yore.beacon.subs-changed";

export type Subscription = { pubkey: string; title: string; addedAt: number };

function isSubscription(v: unknown): v is Subscription {
  return !!v && typeof v === "object" && typeof (v as Record<string, unknown>).pubkey === "string";
}

async function ensureDir() {
  const existing = await stat(DIR);
  if (!existing) await mkdir(DIR);
}

export async function getSubs(): Promise<Subscription[]> {
  try {
    const blob = await readBlob(SUBS_PATH);
    const arr: unknown = JSON.parse(await blob.text());
    return Array.isArray(arr) ? arr.filter(isSubscription) : [];
  } catch {
    return [];
  }
}

async function save(list: Subscription[]) {
  await ensureDir();
  const blob = new Blob([JSON.stringify(list)], { type: "application/json" });
  await write(SUBS_PATH, {
    type: "file",
    blob,
    mime: "application/json",
    size: blob.size,
    origName: "subscriptions.json",
  });
  busEmit(TOPIC_SUBS_CHANGED, null);
}

export async function isSubscribed(pubkey: string) {
  return (await getSubs()).some((s) => s.pubkey === pubkey);
}

export async function subscribe(pubkey: string, title: string) {
  const list = await getSubs();
  const existing = list.find((s) => s.pubkey === pubkey);
  if (existing) {
    // Refresh a stale title if we now know a better one.
    if (title && existing.title !== title) {
      existing.title = title;
      await save(list);
    }
    return;
  }
  list.push({ pubkey, title: title || "", addedAt: Date.now() });
  await save(list);
}

export async function unsubscribe(pubkey: string) {
  const prev = await getSubs();
  const list = prev.filter((s) => s.pubkey !== pubkey);
  if (list.length === prev.length) return;
  await save(list);
}
