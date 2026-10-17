import { orderedKey, orderedKeyPrefix, programDatabase } from "../../../system/database.ts";

// The chat store: the `chat` program database (every host) of buddies,
// messages (IMs under `dm:<pubkey>`, room lines under `room:<slug>`), room
// meta, and witnessed warnings. The room coordinator
// (sdk/net/chat/internal/rooms.ts) and Buzz write what goes in; Buzz reads
// it through sdk/net/chat/store.ts. A message is keyed by
// orderedKey(scope, ts) and a warning by orderedKey(target, signer, ts), so
// one room's lines or one target's warnings are a key-prefix scan, in order.
// (The browser copied the old "yore-chat" IndexedDB in once; its legacy
// `identity` store stays there for the identity service's own migration.)

import type { MessageBody } from "../message.ts";
import type { SignedProof } from "../../../system/proof.ts";

// A message's body, as persisted: the wire shape IMs and room lines share.
type StoredBody = MessageBody;

export interface StoredMessage {
  scope: string;
  ts: number;
  msgId: string;
  direction: string;
  fromPubkey: string;
  body: StoredBody;
  screenName?: string;
  local?: boolean;
  state?: string;
  proof?: SignedProof;
  signedTs?: number;
}

export interface BuddyRecord {
  pubkey: string;
  screenName: string;
  addedTs: number;
  notes: string;
  blocked: boolean;
}

export interface WarningRecord {
  target: string;
  signer: string;
  ts: number;
}

const db = programDatabase("chat");

export async function getBuddy(pubkey: string) {
  return (await db.get<Omit<BuddyRecord, "pubkey">>("buddies", pubkey)) ?? undefined;
}

export async function setBuddy(
  pubkey: string,
  rec: { screenName: string; addedTs: number; notes: string; blocked: boolean },
) {
  await db.put("buddies", pubkey, rec);
}

export async function removeBuddy(pubkey: string) {
  await db.delete("buddies", pubkey);
}

export async function allBuddies(): Promise<BuddyRecord[]> {
  return (await db.entries<Omit<BuddyRecord, "pubkey">>("buddies")).map(([pubkey, rec]) => ({
    pubkey,
    ...rec,
  }));
}

export async function addMessage(
  scope: string,
  ts: number,
  rec: {
    msgId: string;
    direction: string;
    fromPubkey: string;
    body: StoredBody;
    screenName?: string;
    local?: boolean;
    state?: string;
    proof?: SignedProof;
    signedTs?: number;
  },
) {
  await db.put("messages", orderedKey(scope, ts), { scope, ts, ...rec });
}

export async function updateMessage(scope: string, ts: number, patch: { state: string }) {
  await db.transaction(["messages"], "readwrite", async (tx) => {
    const key = orderedKey(scope, ts);
    const existing = await tx.get<StoredMessage>("messages", key);
    if (existing) await tx.put("messages", key, { ...existing, ...patch });
  });
}

export async function getMessage(scope: string, ts: number) {
  return (await db.get<StoredMessage>("messages", orderedKey(scope, ts))) ?? undefined;
}

/** One scope's messages since `sinceTs`, oldest first: the newest `limit`. */
export async function messagesFor(
  scope: string,
  { sinceTs = 0, limit = 1000 }: { sinceTs?: number; limit?: number } = {},
): Promise<StoredMessage[]> {
  const rows = await db.entries<StoredMessage>("messages", orderedKeyPrefix(scope));
  return rows
    .map(([, message]) => message)
    .filter((message) => message.ts >= sinceTs)
    .slice(-limit);
}

export async function pruneMessages(scope: string, keep = 1000) {
  await db.transaction(["messages"], "readwrite", async (tx) => {
    const keys = (await tx.entries("messages", orderedKeyPrefix(scope))).map(([key]) => key);
    for (const key of keys.slice(0, Math.max(0, keys.length - keep)))
      await tx.delete("messages", key);
  });
}

/** A room's stored meta, as the room coordinator wrote it (`T` is its shape). */
export async function getRoomMeta<T>(slug: string): Promise<T | undefined> {
  return (await db.get<T>("roomMeta", slug)) ?? undefined;
}

export async function setRoomMeta(
  slug: string,
  rec: {
    latestTopic?: string | null;
    mutedPubkeys?: string[];
    founderPubkey?: string | null;
    ops?: string[];
    createdTs?: number | null;
    isCurated?: boolean;
  },
) {
  await db.put("roomMeta", slug, rec);
}

export async function recordWarning(target: string, signer: string, ts: number) {
  await db.put("warnings", orderedKey(target, signer, ts), { target, signer, ts });
}

export async function warningsFor(target: string): Promise<WarningRecord[]> {
  return (await db.entries<WarningRecord>("warnings", orderedKeyPrefix(target))).map(
    ([, warning]) => warning,
  );
}
