// One Calendar room per running app. Requests and answers are signed and targeted.
import { join, type Room } from "../../sdk/net/rooms.ts";
import { publicIdentity, sign, verify } from "../../sdk/system/identity.ts";
import { networkState } from "../../sdk/system/yorenet.ts";
import { getAppValue, setAppValue } from "../../sdk/system/prefs.ts";
import { storage } from "../../sdk/system/prefs/app-state.ts";
import { allBuddies } from "../../sdk/net/chat/store.ts";
import type { JsonValue } from "../../sdk/std/json-value.ts";
import type { CalendarEventRecord } from "./store.ts";
import {
  busyBlocks,
  correspondents,
  checkHello,
  checkRequest,
  checkReply,
  parseHello,
  parseRequest,
  parseReply,
  helloBytes,
  requestBytes,
  replyBytes,
  type Audience,
  type Block,
  type Request,
  type Reply,
} from "./free-busy-protocol.ts";

const debug = (...args: unknown[]) => {
  if (storage.get("yore.calendar.fbDebug") === "1") console.debug("[calendar-fb]", ...args);
};
const DAY = 86_400_000;
export type Answer = {
  status: "ok" | "refused" | "no-answer" | "cached";
  busy: Block[];
  fetchedAt?: number;
};
interface CacheEntry {
  fetchedAt: number;
  start: number;
  end: number;
  status: "ok" | "refused";
  busy: Block[];
}
const asWire = (value: unknown) => value as JsonValue;
export function getAudience(): Audience {
  const value = getAppValue("calendar", "freeBusyAudience");
  return value === "nobody" || value === "anyone" ? value : "met";
}
export function setAudience(value: Audience): void {
  setAppValue("calendar", "freeBusyAudience", value);
  for (const listener of audienceListeners) listener();
}
const audienceListeners = new Set<() => void>();
function readCache(): Record<string, CacheEntry> {
  const value = getAppValue("calendar", "freeBusyCache");
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const result: Record<string, CacheEntry> = {};
  for (const [pubkey, raw] of Object.entries(value)) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const e = raw as Record<string, unknown>;
    if (
      typeof e.fetchedAt !== "number" ||
      Date.now() - e.fetchedAt > 30 * DAY ||
      typeof e.start !== "number" ||
      typeof e.end !== "number" ||
      (e.status !== "ok" && e.status !== "refused") ||
      !Array.isArray(e.busy)
    )
      continue;
    const busy = e.busy.filter(
      (b): b is Block =>
        Array.isArray(b) && b.length === 2 && typeof b[0] === "number" && typeof b[1] === "number",
    );
    result[pubkey] = {
      fetchedAt: e.fetchedAt,
      start: e.start,
      end: e.end,
      status: e.status,
      busy,
    };
  }
  return Object.fromEntries(
    Object.entries(result)
      .sort((a, b) => b[1].fetchedAt - a[1].fetchedAt)
      .slice(0, 50),
  );
}
function saveCache(pubkey: string, entry: CacheEntry): void {
  setAppValue(
    "calendar",
    "freeBusyCache",
    asWire(
      Object.fromEntries(
        Object.entries({ ...readCache(), [pubkey]: entry })
          .sort((a, b) => b[1].fetchedAt - a[1].fetchedAt)
          .slice(0, 50),
      ),
    ),
  );
}
export function cachedAnswer(pubkey: string, start: number, end: number): Answer | null {
  const e = readCache()[pubkey];
  if (!e || e.start > start || e.end < end) return null;
  debug("cache hit", pubkey, e.fetchedAt);
  return {
    status: "cached",
    busy: e.busy
      .filter(([a, b]) => b > start && a < end)
      .map(([a, b]) => [Math.max(start, a), Math.min(end, b)]),
    fetchedAt: e.fetchedAt,
  };
}

export function createFreeBusy(opts: {
  getEvents: () => CalendarEventRecord[];
  audience?: () => Audience;
}) {
  let room: Room | null = null;
  let joining: Promise<Room | null> | null = null;
  let active = false;
  let generation = 0;
  let offNetwork: (() => void) | null = null;
  const peerByKey = new Map<string, string>();
  const seen = new Map<string, number>();
  const recent = new Map<string, number[]>();
  const pending = new Map<
    string,
    {
      pubkey: string;
      peerId: string;
      me: string;
      start: number;
      end: number;
      resolve: (answer: Answer) => void;
    }
  >();
  const policy = () => opts.audience?.() ?? getAudience();
  const leave = () => {
    generation++;
    room?.leave();
    room = null;
    peerByKey.clear();
  };
  const syncRoom = () => {
    if (!active) return;
    if (policy() === "nobody") leave();
    else if (networkState.get() !== "online") {
      // A user-initiated join itself passes through "connecting".
      if (room) leave();
    } else void ensureRoom(false);
  };
  async function ensureRoom(userInitiated: boolean): Promise<Room | null> {
    if (room?.joined) return room;
    if (policy() === "nobody") return null;
    if (!userInitiated && (!active || policy() === "nobody" || networkState.get() !== "online"))
      return null;
    if (joining) return joining;
    const token = generation;
    joining = (async () => {
      const joined = await join("free-busy", { app: "yore-calendar" });
      if (token !== generation || !active || (!userInitiated && policy() === "nobody")) {
        joined.leave();
        return null;
      }
      room = joined;
      const identity = await publicIdentity();
      const hello = joined.channel("hello");
      const fb = joined.channel("fb");
      hello.onMessage(async (message) => {
        const parsed = parseHello(message.data);
        if (!parsed) {
          debug("hello rejected", message.from, "malformed");
          return;
        }
        if (message.from !== parsed.peerId) {
          debug("hello rejected", message.from, "peer id mismatch");
          return;
        }
        if (!(await checkHello(parsed, message.from, verify))) {
          debug("hello rejected", message.from, "bad signature");
          return;
        }
        peerByKey.set(parsed.pubkey, parsed.peerId);
        debug("hello accepted", parsed.pubkey, parsed.peerId);
      });
      joined.onLeave((peer) => {
        for (const [key, id] of peerByKey) if (id === peer) peerByKey.delete(key);
      });
      fb.onMessage(async (message) => {
        const request = parseRequest(message.data);
        if (request) {
          debug("request received", request.id, message.from);
          const buddies = await allBuddies();
          const decision = await checkRequest(request, {
            me: identity.pubkey,
            sender: message.from,
            now: Date.now(),
            verify,
            policy: policy(),
            lists: {
              correspondents: correspondents(opts.getEvents(), identity.pubkey),
              buddies: new Set(buddies.filter((b) => !b.blocked).map((b) => b.pubkey)),
              blocked: new Set(buddies.filter((b) => b.blocked).map((b) => b.pubkey)),
            },
            seen,
            recent,
          });
          debug("request decision", request.id, decision.action, decision.reason);
          if (decision.action === "drop") return;
          const answer: Omit<Reply, "sig"> = {
            v: 1,
            type: "reply",
            re: request.id,
            from: identity.pubkey,
            peerId: joined.peerId,
            to: request.from,
            start: request.start,
            end: request.end,
            status: decision.action === "answer" ? "ok" : "refused",
            busy:
              decision.action === "answer"
                ? busyBlocks(opts.getEvents(), request.start, request.end)
                : [],
            ts: Date.now(),
          };
          fb.send(asWire({ ...answer, sig: await sign(replyBytes(answer)) }), request.peerId);
          return;
        }
        const reply = parseReply(message.data);
        if (!reply) {
          debug("reply dropped: malformed", message.from);
          return;
        }
        const waiting = pending.get(reply.re);
        if (
          !waiting ||
          !(await checkReply(reply, { id: reply.re, ...waiting }, message.from, verify))
        ) {
          debug("reply dropped: unverified", reply.re, message.from);
          return;
        }
        pending.delete(reply.re);
        debug("reply verified", reply.re, reply.status);
        saveCache(waiting.pubkey, {
          fetchedAt: Date.now(),
          start: reply.start,
          end: reply.end,
          status: reply.status,
          busy: reply.busy,
        });
        waiting.resolve({
          status: reply.status,
          busy: reply.busy,
          fetchedAt: Date.now(),
        });
      });
      hello.announce(
        asWire({
          v: 1,
          pubkey: identity.pubkey,
          peerId: joined.peerId,
          sig: await sign(helloBytes(joined.peerId)),
        }),
      );
      return joined;
    })()
      .catch((error) => {
        debug("room join failed", error);
        return null;
      })
      .finally(() => {
        joining = null;
      });
    return joining;
  }
  function start(): void {
    if (active) return;
    active = true;
    offNetwork = networkState.on(syncRoom);
    audienceListeners.add(syncRoom);
    syncRoom();
  }
  function stop(): void {
    active = false;
    offNetwork?.();
    offNetwork = null;
    audienceListeners.delete(syncRoom);
    leave();
    for (const item of pending.values()) item.resolve({ status: "no-answer", busy: [] });
    pending.clear();
  }
  async function ask(
    pubkeys: string[],
    start: number,
    end: number,
  ): Promise<Record<string, Answer>> {
    const result: Record<string, Answer> = {};
    const targets = [...new Set(pubkeys)];
    const joined = await ensureRoom(true);
    if (!joined)
      return Object.fromEntries(
        targets.map((key) => [
          key,
          cachedAnswer(key, start, end) ?? { status: "no-answer", busy: [] },
        ]),
      );
    // Hellos use a separate action from requests; let newcomers announce before resolving targets.
    await new Promise((resolve) => setTimeout(resolve, 1800));
    const identity = await publicIdentity();
    const channel = joined.channel("fb");
    await Promise.all(
      targets.map(async (pubkey) => {
        const peerId = peerByKey.get(pubkey);
        if (!peerId) {
          result[pubkey] = cachedAnswer(pubkey, start, end) ?? {
            status: "no-answer",
            busy: [],
          };
          return;
        }
        const bytes = new Uint8Array(8);
        crypto.getRandomValues(bytes);
        const id = Array.from(bytes, (x) => x.toString(16).padStart(2, "0")).join("");
        const request: Omit<Request, "sig"> = {
          v: 1,
          type: "req",
          id,
          from: identity.pubkey,
          peerId: joined.peerId,
          to: pubkey,
          start,
          end,
          ts: Date.now(),
        };
        const answer = new Promise<Answer>((resolve) =>
          pending.set(id, {
            pubkey,
            peerId,
            me: identity.pubkey,
            start,
            end,
            resolve,
          }),
        );
        channel.send(asWire({ ...request, sig: await sign(requestBytes(request)) }), peerId);
        debug("request sent", id, pubkey, peerId);
        const timeout = setTimeout(() => {
          const item = pending.get(id);
          if (item) {
            pending.delete(id);
            item.resolve(
              cachedAnswer(pubkey, start, end) ?? {
                status: "no-answer",
                busy: [],
              },
            );
          }
        }, 8000);
        result[pubkey] = await answer;
        clearTimeout(timeout);
      }),
    );
    return result;
  }
  return { start, stop, ask };
}
