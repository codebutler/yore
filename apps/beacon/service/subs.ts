// apps/beacon/service/subs.ts
// Beacon's subscription list — the feeds you follow. A feed is identified
// by its id: a peer's 64-hex pubkey (kind "peer", the P2P backend) or a
// feed URL (kind "rss", the RSS backend). Stored as a JSON file in
// Beacon's data folder, NOT broadcast: who you subscribe to
// is local/private. Emits TOPIC_SUBS_CHANGED on the bus after a successful
// write so the reader re-renders its sidebar.

import { stat, readBlob, write, mkdir, appDataFolder } from "../../../sdk/system/files.ts";
import { emit as busEmit } from "../../../sdk/system/bus.ts";

/** Beacon's data folder, and the subscription list in it. */
const dir = () => appDataFolder("beacon");
const subsPath = () => `${dir()}/subscriptions.json`;
export const TOPIC_SUBS_CHANGED = "yore.beacon.subs-changed";

export type SubscriptionKind = "peer" | "rss";
export type Subscription = { id: string; kind: SubscriptionKind; title: string; addedAt: number };

// Legacy rows (pre-RSS) stored the peer pubkey under `pubkey` with no kind.
type StoredSub = Partial<Subscription> & { pubkey?: string };

function normalizeSub(v: unknown): Subscription | null {
  if (!v || typeof v !== "object") return null;
  const s = v as StoredSub;
  const id = typeof s.id === "string" && s.id ? s.id : typeof s.pubkey === "string" ? s.pubkey : "";
  if (!id) return null;
  return {
    id,
    kind: s.kind === "rss" ? "rss" : "peer",
    title: typeof s.title === "string" ? s.title : "",
    addedAt: typeof s.addedAt === "number" ? s.addedAt : 0,
  };
}

async function ensureDir() {
  const existing = await stat(dir());
  if (!existing) await mkdir(dir());
}

export async function getSubs(): Promise<Subscription[]> {
  try {
    const blob = await readBlob(subsPath());
    const arr: unknown = JSON.parse(await blob.text());
    return Array.isArray(arr) ? arr.map(normalizeSub).filter((s): s is Subscription => !!s) : [];
  } catch {
    return [];
  }
}

async function save(list: Subscription[]) {
  await ensureDir();
  const blob = new Blob([JSON.stringify(list)], { type: "application/json" });
  await write(subsPath(), {
    type: "file",
    blob,
    mime: "application/json",
    size: blob.size,
    origName: "subscriptions.json",
  });
  busEmit(TOPIC_SUBS_CHANGED, null);
}

export async function isSubscribed(id: string) {
  return (await getSubs()).some((s) => s.id === id);
}

export async function subscribe(id: string, title: string, kind: SubscriptionKind = "peer") {
  const list = await getSubs();
  const existing = list.find((s) => s.id === id);
  if (existing) {
    // Refresh a stale title if we now know a better one.
    if (title && existing.title !== title) {
      existing.title = title;
      await save(list);
    }
    return;
  }
  list.push({ id, kind, title: title || "", addedAt: Date.now() });
  await save(list);
}

export async function unsubscribe(id: string) {
  const prev = await getSubs();
  const list = prev.filter((s) => s.id !== id);
  if (list.length === prev.length) return;
  await save(list);
}
