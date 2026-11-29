// Calendar's signed, short-lived free/busy wire format and pure scheduling logic.
import { expandEvents } from "./recurrence.ts";
import type { CalEvent } from "./views/common.ts";
import { propertyAt } from "../../sdk/std/record.ts";

export type Block = [number, number];
export type Audience = "nobody" | "met" | "anyone";
export const QUARTER_MS = 15 * 60_000;
export interface Hello {
  v: 1;
  pubkey: string;
  peerId: string;
  sig: string;
}
export interface Request {
  v: 1;
  type: "req";
  id: string;
  from: string;
  peerId: string;
  to: string;
  start: number;
  end: number;
  ts: number;
  sig: string;
}
export interface Reply {
  v: 1;
  type: "reply";
  re: string;
  from: string;
  peerId: string;
  to: string;
  start: number;
  end: number;
  status: "ok" | "refused";
  busy: Block[];
  ts: number;
  sig: string;
}
const enc = new TextEncoder();
const key = (x: unknown): x is string => typeof x === "string" && /^[0-9a-f]{64}$/i.test(x);
const sig = (x: unknown): x is string => typeof x === "string" && /^[0-9a-f]{128}$/i.test(x);
const str = (x: unknown): x is string => typeof x === "string" && x.length > 0 && x.length <= 256;
const num = (x: unknown): x is number => typeof x === "number" && Number.isSafeInteger(x) && x >= 0;
const obj = (x: unknown): x is Record<string, unknown> =>
  !!x && typeof x === "object" && !Array.isArray(x);
const block = (x: unknown): x is Block =>
  Array.isArray(x) && x.length === 2 && num(x[0]) && num(x[1]) && x[1] > x[0];
export function parseHello(x: unknown): Hello | null {
  if (!obj(x) || x.v !== 1 || !key(x.pubkey) || !str(x.peerId) || !sig(x.sig)) return null;
  return x as unknown as Hello;
}
export function parseRequest(x: unknown): Request | null {
  if (
    !obj(x) ||
    x.v !== 1 ||
    x.type !== "req" ||
    !/^[0-9a-f]{16}$/i.test(String(x.id)) ||
    !key(x.from) ||
    !str(x.peerId) ||
    !key(x.to) ||
    !num(x.start) ||
    !num(x.end) ||
    !num(x.ts) ||
    !sig(x.sig)
  )
    return null;
  return x as unknown as Request;
}
export function parseReply(x: unknown): Reply | null {
  if (
    !obj(x) ||
    x.v !== 1 ||
    x.type !== "reply" ||
    !/^[0-9a-f]{16}$/i.test(String(x.re)) ||
    !key(x.from) ||
    !str(x.peerId) ||
    !key(x.to) ||
    !num(x.start) ||
    !num(x.end) ||
    !num(x.ts) ||
    (x.status !== "ok" && x.status !== "refused") ||
    !Array.isArray(x.busy) ||
    x.busy.length > 1500 ||
    !x.busy.every(block) ||
    (x.status === "refused" && x.busy.length !== 0)
  )
    return null;
  return x as unknown as Reply;
}
// The literal system domain is reserved by identity/internal/signing-domain.ts.
// Calendar cannot import that internal module; desktop code may sign these bytes,
// while a program with a general Identity.sign grant is refused.
export const helloBytes = (peerId: string) => enc.encode("yore-system:calendar/hello\n" + peerId);
export const requestBytes = (
  m: Pick<Request, "id" | "from" | "peerId" | "to" | "start" | "end" | "ts">,
) =>
  enc.encode(
    "yore-system:calendar/fb-req\n" +
      JSON.stringify([m.id, m.from, m.peerId, m.to, m.start, m.end, m.ts]),
  );
export const replyBytes = (
  m: Pick<Reply, "re" | "from" | "peerId" | "to" | "start" | "end" | "status" | "busy" | "ts">,
) =>
  enc.encode(
    "yore-system:calendar/fb-reply\n" +
      JSON.stringify([m.re, m.from, m.peerId, m.to, m.start, m.end, m.status, m.busy, m.ts]),
  );
export type Verify = (pubkey: string, bytes: Uint8Array, signature: string) => Promise<boolean>;
export async function checkHello(hello: Hello, sender: string, verify: Verify): Promise<boolean> {
  return sender === hello.peerId && verify(hello.pubkey, helloBytes(hello.peerId), hello.sig);
}
export function busyBlocks(events: CalEvent[], start: number, end: number): Block[] {
  // Normalize the caller's bounds before any clip. The wire rejects off-grid
  // bounds too; this keeps direct callers from creating a minute probe.
  const lower = Math.floor(start / QUARTER_MS) * QUARTER_MS;
  const upper = Math.ceil(end / QUARTER_MS) * QUARTER_MS;
  if (upper <= lower) return [];
  const raw: Block[] = expandEvents(events, { start: lower, end: upper })
    .filter((e) => !e.allDay && e.dtEnd > e.dtStart)
    .map(
      (e) =>
        [
          Math.max(lower, Math.floor(e.dtStart / QUARTER_MS) * QUARTER_MS),
          Math.min(upper, Math.ceil(e.dtEnd / QUARTER_MS) * QUARTER_MS),
        ] as Block,
    )
    .filter(([a, b]) => b > a)
    .sort((a, b) => a[0] - b[0]);
  const merged: Block[] = [];
  for (const [a, b] of raw) {
    const last = merged.at(-1);
    if (last && a - last[1] < QUARTER_MS) last[1] = Math.max(last[1], b);
    else merged.push([a, b]);
  }
  return merged;
}
export function correspondents(
  events: Array<{ organizer?: string; attendees?: Array<{ pubkey: string }> }>,
  me: string,
): Set<string> {
  const out = new Set<string>();
  for (const e of events) {
    if (e.organizer === me) {
      for (const a of e.attendees ?? []) if (a.pubkey !== me) out.add(a.pubkey);
    } else if (e.organizer && e.organizer !== me) {
      out.add(e.organizer);
    }
  }
  return out;
}
export function audienceAllows(
  policy: Audience,
  requester: string,
  lists: {
    correspondents: Set<string>;
    buddies: Set<string>;
    blocked: Set<string>;
  },
): boolean {
  if (lists.blocked.has(requester)) return false;
  return (
    policy === "anyone" ||
    (policy === "met" && (lists.correspondents.has(requester) || lists.buddies.has(requester)))
  );
}
export interface CacheEntry {
  fetchedAt: number;
  start: number;
  end: number;
  status: "ok" | "refused";
  busy: Block[];
}
export function normalizeCache(value: unknown, now: number): Record<string, CacheEntry> {
  if (!obj(value)) return {};
  const entries: Array<[string, CacheEntry]> = [];
  for (const [pubkey, raw] of Object.entries(value)) {
    if (
      !key(pubkey) ||
      !obj(raw) ||
      !num(raw.fetchedAt) ||
      raw.fetchedAt > now + 120_000 ||
      now - raw.fetchedAt > 30 * 86_400_000 ||
      !num(raw.start) ||
      !num(raw.end) ||
      raw.end <= raw.start ||
      (raw.status !== "ok" && raw.status !== "refused") ||
      !Array.isArray(raw.busy) ||
      raw.busy.length > 1500 ||
      !raw.busy.every(block) ||
      (raw.status === "refused" && raw.busy.length)
    )
      continue;
    entries.push([pubkey, raw as unknown as CacheEntry]);
  }
  return Object.fromEntries(entries.sort((a, b) => b[1].fetchedAt - a[1].fetchedAt).slice(0, 50));
}
export function cachedAnswerFrom(
  cache: Record<string, CacheEntry>,
  pubkey: string,
  start: number,
  end: number,
): { status: "cached" | "refused"; busy: Block[]; fetchedAt: number } | null {
  const e = propertyAt(cache, pubkey);
  if (!e || e.start > start || e.end < end) return null;
  return {
    status: e.status === "refused" ? "refused" : "cached",
    busy:
      e.status === "refused"
        ? []
        : e.busy
            .filter(([a, b]) => b > start && a < end)
            .map(([a, b]) => [Math.max(start, a), Math.min(end, b)]),
    fetchedAt: e.fetchedAt,
  };
}
/** A refusal, including a cached one, cannot be treated as an empty lane. */
export function allAnswered(
  answers: Array<{ status: "ok" | "cached" | "refused" | "no-answer" }>,
): boolean {
  return answers.every((answer) => answer.status === "ok" || answer.status === "cached");
}
export function putCache(
  cache: Record<string, CacheEntry>,
  pubkey: string,
  entry: CacheEntry,
  now: number,
): Record<string, CacheEntry> {
  return normalizeCache({ ...cache, [pubkey]: entry }, now);
}
export interface RequestContext {
  me: string;
  sender: string;
  now: number;
  verify: Verify;
  policy: Audience;
  lists: () => Promise<{
    correspondents: Set<string>;
    buddies: Set<string>;
    blocked: Set<string>;
  }>;
  seen: Map<string, number>;
  recent: Map<string, number[]>;
  globalRecent: number[];
}
export async function checkRequest(
  req: Request,
  ctx: RequestContext,
): Promise<{ action: "answer" | "refuse" | "drop"; reason: string }> {
  const drop = (reason: string) => ({ action: "drop" as const, reason });
  if (req.to !== ctx.me) return drop("wrong recipient");
  if (req.peerId !== ctx.sender) return drop("peer id mismatch");
  if (Math.abs(ctx.now - req.ts) > 120_000) return drop("stale request");
  if (
    req.end <= req.start ||
    req.end - req.start > 14 * 86_400_000 ||
    req.start % QUARTER_MS ||
    req.end % QUARTER_MS
  )
    return drop("invalid range");
  for (const [id, ts] of ctx.seen) if (ctx.now - ts > 600_000) ctx.seen.delete(id);
  if (ctx.seen.has(req.id)) return drop("replayed request");
  // Bound crypto work before verifying a signature. Count even bad signatures.
  for (const [sender, times] of ctx.recent) {
    const fresh = times.filter((ts) => ctx.now - ts < 60_000);
    if (fresh.length) ctx.recent.set(sender, fresh);
    else ctx.recent.delete(sender);
  }
  const fromPeer = ctx.recent.get(ctx.sender) ?? [];
  const global = ctx.globalRecent.filter((ts) => ctx.now - ts < 60_000);
  ctx.globalRecent.splice(0, ctx.globalRecent.length, ...global);
  if (fromPeer.length >= 20 || global.length >= 60) return drop("rate limit");
  fromPeer.push(ctx.now);
  ctx.recent.set(ctx.sender, fromPeer);
  ctx.globalRecent.push(ctx.now);
  while (ctx.recent.size > 500) {
    const oldest = ctx.recent.keys().next();
    if (oldest.done) throw new Error("Nonempty free/busy recent map has no keys");
    ctx.recent.delete(oldest.value);
  }
  if (!(await ctx.verify(req.from, requestBytes(req), req.sig))) return drop("bad signature");
  ctx.seen.set(req.id, ctx.now);
  while (ctx.seen.size > 500) {
    const oldest = ctx.seen.keys().next();
    if (oldest.done) throw new Error("Nonempty free/busy seen map has no keys");
    ctx.seen.delete(oldest.value);
  }
  if (ctx.policy === "nobody") return { action: "refuse", reason: "audience" };
  if (!audienceAllows(ctx.policy, req.from, await ctx.lists()))
    return { action: "refuse", reason: "audience" };
  return { action: "answer", reason: "allowed" };
}
export async function checkReply(
  reply: Reply,
  pending: {
    id: string;
    pubkey: string;
    peerId: string;
    me: string;
    start: number;
    end: number;
  },
  sender: string,
  verify: Verify,
): Promise<boolean> {
  return (
    reply.re === pending.id &&
    reply.from === pending.pubkey &&
    reply.to === pending.me &&
    reply.peerId === sender &&
    reply.peerId === pending.peerId &&
    reply.start === pending.start &&
    reply.end === pending.end &&
    verify(pending.pubkey, replyBytes(reply), reply.sig)
  );
}
export function laneRects(blocks: Block[], dayStart: number, dayEnd: number): Block[] {
  const span = dayEnd - dayStart;
  if (span <= 0) return [];
  return blocks
    .map(
      ([a, b]) =>
        [
          Math.max(0, Math.min(1, (a - dayStart) / span)),
          Math.max(0, Math.min(1, (b - dayStart) / span)),
        ] as Block,
    )
    .filter(([a, b]) => b > a);
}
export function freeSlots(
  lanes: Block[][],
  dayStart: number,
  dayEnd: number,
  durationMs: number,
): Block[] {
  if (dayEnd <= dayStart || durationMs <= 0) return [];
  const busy = lanes
    .flat()
    .map(([a, b]) => [Math.max(dayStart, a), Math.min(dayEnd, b)] as Block)
    .filter(([a, b]) => b > a)
    .sort((a, b) => a[0] - b[0]);
  const slots: Block[] = [];
  let cursor = dayStart;
  for (const [a, b] of busy) {
    if (a - cursor >= durationMs) slots.push([cursor, a]);
    cursor = Math.max(cursor, b);
  }
  if (dayEnd - cursor >= durationMs) slots.push([cursor, dayEnd]);
  return slots;
}
export function nextCommonFree(
  lanes: Block[][],
  from: number,
  durationMs: number,
  workday: Block = [8, 18],
  days = 14,
): number | null {
  if (durationMs <= 0) return null;
  const base = new Date(from);
  base.setHours(0, 0, 0, 0);
  for (let d = 0; d < days; d++) {
    const day = new Date(base);
    day.setDate(day.getDate() + d);
    const start = new Date(day);
    start.setHours(workday[0], 0, 0, 0);
    const end = new Date(day);
    end.setHours(workday[1], 0, 0, 0);
    const earliest = Math.max(from, start.getTime());
    for (const [a, b] of freeSlots(lanes, earliest, end.getTime(), durationMs)) {
      const snapped = Math.ceil(a / (30 * 60_000)) * (30 * 60_000);
      if (snapped + durationMs <= b) return snapped;
    }
  }
  return null;
}
