// One Calendar room per running app. Requests and answers are signed and targeted.
import { join, type Room, type RoomMessage } from "../../sdk/net/rooms.ts";
import { publicIdentity, sign, verify } from "../../sdk/system/identity.ts";
import { networkState } from "../../sdk/system/yorenet.ts";
import { getAppValue, setAppValue } from "../../sdk/system/prefs.ts";
import { storage } from "../../sdk/system/prefs/app-state.ts";
import { allBuddies } from "../../sdk/net/chat/store.ts";
import { on as busOn, emit as busEmit } from "../../sdk/system/bus.ts";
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
  QUARTER_MS,
  normalizeCache,
  cachedAnswerFrom,
  putCache,
  type CacheEntry,
  type Audience,
  type Block,
  type Request,
  type Reply,
} from "./free-busy-protocol.ts";

const debug = (...args: unknown[]) => {
  if (storage.get("yore.calendar.fbDebug") === "1") console.debug("[calendar-fb]", ...args);
};
const AUDIENCE_TOPIC = "yore.calendar.free-busy.audience";
export type Answer = {
  status: "ok" | "refused" | "no-answer" | "cached";
  busy: Block[];
  fetchedAt?: number;
};
const asWire = (value: unknown) => value as JsonValue;
export function getAudience(): Audience {
  const value = getAppValue("calendar", "freeBusyAudience");
  return value === "nobody" || value === "anyone" ? value : "met";
}
export function setAudience(value: Audience): void {
  setAppValue("calendar", "freeBusyAudience", value);
  busEmit(AUDIENCE_TOPIC, value);
}
function readCache(): Record<string, CacheEntry> {
  return normalizeCache(getAppValue("calendar", "freeBusyCache"), Date.now());
}
function saveCache(pubkey: string, entry: CacheEntry): void {
  setAppValue(
    "calendar",
    "freeBusyCache",
    asWire(putCache(readCache(), pubkey, entry, Date.now())),
  );
}
export function cachedAnswer(pubkey: string, start: number, end: number): Answer | null {
  const answer = cachedAnswerFrom(readCache(), pubkey, start, end);
  if (answer) debug("cache hit", pubkey, answer.fetchedAt, answer.status);
  return answer;
}

/** Rooms currently ignore listener results. Protocol work starts immediately;
 * report its original failure and contain failures from diagnostics themselves. */
function observeProtocolFailure(completion: Promise<void>, phase: string): void {
  void completion.catch(async (error: unknown) => {
    try {
      const logger: { error(...args: unknown[]): unknown } = console;
      await Promise.resolve(logger.error(`[calendar-fb] ${phase} failed:`, error));
    } catch {
      // A diagnostic failure must not become another unhandled rejection.
    }
  });
}

export function createFreeBusy(opts: {
  getEvents: () => CalendarEventRecord[];
  audience?: () => Audience;
}) {
  let room: Room | null = null;
  let joining: Promise<Room | null> | null = null;
  let active = false;
  let askingCount = 0;
  let generation = 0;
  let offNetwork: (() => void) | null = null;
  let offAudience: (() => void) | null = null;
  const peerByKey = new Map<string, string>();
  const helloWaiters = new Map<string, Set<() => void>>();
  const seen = new Map<string, number>();
  const recent = new Map<string, number[]>();
  const globalRecent: number[] = [];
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
    for (const waiters of helloWaiters.values()) for (const wake of waiters) wake();
  };
  const syncRoom = () => {
    if (!active) return;
    if (policy() === "nobody" && askingCount === 0) leave();
    else if (networkState.get() !== "online") {
      // A user-initiated join itself passes through "connecting".
      if (room) leave();
    } else void ensureRoom(false);
  };
  async function ensureRoom(userInitiated: boolean): Promise<Room | null> {
    if (room?.joined) return room;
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
      const receiveHello = async (message: RoomMessage): Promise<void> => {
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
        for (const wake of helloWaiters.get(parsed.pubkey) ?? []) wake();
        debug("hello accepted", parsed.pubkey, parsed.peerId);
      };
      hello.onMessage((message) => {
        observeProtocolFailure(receiveHello(message), "hello");
      });
      joined.onLeave((peer) => {
        for (const [key, id] of peerByKey) if (id === peer) peerByKey.delete(key);
      });
      const receiveFreeBusy = async (message: RoomMessage): Promise<void> => {
        const request = parseRequest(message.data);
        if (request) {
          debug("request received", request.id, message.from);
          const requestPolicy = policy();
          const decision = await checkRequest(request, {
            me: identity.pubkey,
            sender: message.from,
            now: Date.now(),
            verify,
            policy: requestPolicy,
            lists: async () => {
              const buddies = await allBuddies();
              return {
                correspondents:
                  requestPolicy === "met"
                    ? correspondents(opts.getEvents(), identity.pubkey)
                    : new Set<string>(),
                buddies: new Set(buddies.filter((b) => !b.blocked).map((b) => b.pubkey)),
                blocked: new Set(buddies.filter((b) => b.blocked).map((b) => b.pubkey)),
              };
            },
            seen,
            recent,
            globalRecent,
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
      };
      fb.onMessage((message) => {
        observeProtocolFailure(receiveFreeBusy(message), "message");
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
      .catch((error: unknown) => {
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
    offAudience = busOn(AUDIENCE_TOPIC, syncRoom);
    syncRoom();
  }
  function stop(): void {
    active = false;
    offNetwork?.();
    offNetwork = null;
    offAudience?.();
    offAudience = null;
    leave();
    for (const item of pending.values()) item.resolve({ status: "no-answer", busy: [] });
    pending.clear();
  }
  function waitForPeer(pubkey: string, deadline: number): Promise<string | null> {
    const known = peerByKey.get(pubkey);
    if (known) return Promise.resolve(known);
    return new Promise((resolve) => {
      const waiters = helloWaiters.get(pubkey) ?? new Set<() => void>();
      helloWaiters.set(pubkey, waiters);
      const finish = () => {
        clearTimeout(timer);
        waiters.delete(finish);
        if (!waiters.size) helloWaiters.delete(pubkey);
        resolve(peerByKey.get(pubkey) ?? null);
      };
      const timer = setTimeout(finish, Math.max(0, deadline - Date.now()));
      waiters.add(finish);
    });
  }
  async function ask(
    pubkeys: string[],
    start: number,
    end: number,
  ): Promise<Record<string, Answer>> {
    const result: Record<string, Answer> = {};
    const targets = [...new Set(pubkeys)];
    if (!targets.length) return result;
    start = Math.floor(start / QUARTER_MS) * QUARTER_MS;
    end = Math.ceil(end / QUARTER_MS) * QUARTER_MS;
    const deadline = Date.now() + 8000;
    const fallback = (pubkey: string) =>
      cachedAnswer(pubkey, start, end) ?? { status: "no-answer" as const, busy: [] };
    askingCount++;
    try {
      const joined = await ensureRoom(true);
      if (!joined) return Object.fromEntries(targets.map((key) => [key, fallback(key)]));
      const identity = await publicIdentity();
      const channel = joined.channel("fb");
      await Promise.all(
        targets.map(async (pubkey) => {
          const peerId = await waitForPeer(pubkey, deadline);
          if (!peerId || Date.now() >= deadline) {
            result[pubkey] = fallback(pubkey);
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
          try {
            channel.send(asWire({ ...request, sig: await sign(requestBytes(request)) }), peerId);
          } catch (error) {
            pending.delete(id);
            debug("request send failed", id, error);
            result[pubkey] = fallback(pubkey);
            return;
          }
          debug("request sent", id, pubkey, peerId);
          const timeout = setTimeout(
            () => {
              const item = pending.get(id);
              if (item) {
                pending.delete(id);
                item.resolve(fallback(pubkey));
              }
            },
            Math.max(0, deadline - Date.now()),
          );
          result[pubkey] = await answer;
          clearTimeout(timeout);
        }),
      );
      return result;
    } finally {
      askingCount--;
      if (policy() === "nobody" && askingCount === 0) leave();
    }
  }
  return { start, stop, ask };
}
