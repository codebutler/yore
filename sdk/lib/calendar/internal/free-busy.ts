// One Calendar room per running app. Requests and answers are signed and targeted,
// and a request goes to, and is answered for, only a computer that has proven to
// be the person's it is about: a peer id is what a computer calls itself.
import { peerKeys, type PeerKeys } from "../../../net/peer-keys.ts";
import { join, type Room, type RoomMessage } from "../../../net/rooms.ts";
import { publicIdentity, sign, verify } from "../../../system/identity.ts";
import { networkState } from "../../../system/yorenet.ts";
import { getAppValue, setAppValue } from "../../../system/prefs.ts";
import { storage } from "../../../system/prefs/app-state.ts";
import { allBuddies } from "../../../net/chat/store.ts";
import { on as busOn, emit as busEmit } from "../../../system/bus.ts";
import type { JsonValue } from "../../../std/json-value.ts";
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
/** How long somebody has to answer, and how long at least once they are asked:
 *  a computer that has just come online first proves whose it is. */
const ANSWER_MS = 8000;
const REPLY_MS = 3000;
const AUDIENCE_TOPIC = "yore.calendar.free-busy.audience";
export type Answer = {
  status: "ok" | "refused" | "no-answer" | "cached";
  busy: Block[];
  fetchedAt?: number;
  /** Why there is no answer, when that is known. */
  why?: string;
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
  /** ANSWER_MS, unless a test cannot wait. */
  answerMs?: number;
}) {
  let room: Room | null = null;
  let joining: Promise<Room | null> | null = null;
  let active = false;
  let askingCount = 0;
  let generation = 0;
  let offNetwork: (() => void) | null = null;
  let offAudience: (() => void) | null = null;
  let keys: PeerKeys | null = null;
  /** Which key each peer says is its own. */
  const said = new Map<string, string>();
  const peersOf = (pubkey: string) =>
    [...said].flatMap(([peer, key]) => (key === pubkey ? [peer] : []));
  /** The peer that has proven to be `pubkey`'s. */
  const provenPeer = (pubkey: string) =>
    peersOf(pubkey).find((peer) => keys?.keyOf(peer) === pubkey) ?? null;
  const wake = (pubkey: string | undefined) => {
    if (pubkey !== undefined) for (const go of helloWaiters.get(pubkey) ?? []) go();
  };
  const helloWaiters = new Map<string, Set<(end?: boolean) => void>>();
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
    keys = null;
    said.clear();
    for (const waiters of helloWaiters.values()) for (const go of waiters) go(true);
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
      const proofs = peerKeys(joined);
      keys = proofs;
      proofs.onChange((peer) => {
        wake(said.get(peer));
      });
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
        if (keys !== proofs) return;
        said.set(message.from, parsed.pubkey);
        proofs.ask(message.from, parsed.pubkey);
        wake(parsed.pubkey);
        debug("hello accepted", parsed.pubkey, parsed.peerId);
      };
      hello.onMessage((message) => {
        observeProtocolFailure(receiveHello(message), "hello");
      });
      joined.onLeave((peer) => {
        said.delete(peer);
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
          // What anyone may see needs no proof of who asks.
          const mayAnswer = () =>
            policy() === requestPolicy &&
            (requestPolicy === "anyone" || proofs.keyOf(message.from) === request.from);
          if (requestPolicy !== "anyone") await proofs.proves(message.from, request.from);
          if (!mayAnswer()) {
            debug("request dropped: unproven, or the audience changed", request.id, message.from);
            return;
          }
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
          const signed = asWire({ ...answer, sig: await sign(replyBytes(answer)) });
          if (mayAnswer()) fb.send(signed, message.from);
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
    const known = provenPeer(pubkey);
    if (known) return Promise.resolve(known);
    return new Promise((resolve) => {
      const waiters = helloWaiters.get(pubkey) ?? new Set<(end?: boolean) => void>();
      helloWaiters.set(pubkey, waiters);
      const finish = (end = false) => {
        // A computer that only says it is theirs is not enough.
        const peer = provenPeer(pubkey);
        if ((!peer && !end) || !waiters.delete(finish)) return;
        clearTimeout(timer);
        if (!waiters.size) helloWaiters.delete(pubkey);
        resolve(peer);
      };
      const timer = setTimeout(
        () => {
          // One that is there still has the time a proof takes: then it is
          // asked, or it is known why not.
          const proofs = keys;
          if (!proofs) {
            finish(true);
            return;
          }
          void Promise.all(peersOf(pubkey).map((peer) => proofs.proves(peer, pubkey))).then(() => {
            finish(true);
          });
        },
        Math.max(0, deadline - Date.now()),
      );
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
    const deadline = Date.now() + (opts.answerMs ?? ANSWER_MS);
    const fallback = (pubkey: string) =>
      cachedAnswer(pubkey, start, end) ?? {
        status: "no-answer" as const,
        busy: [],
        why: peersOf(pubkey)
          .map((peer) => keys?.unproven(peer, pubkey))
          .find(Boolean),
      };
    askingCount++;
    try {
      const joined = await ensureRoom(true);
      if (!joined) return Object.fromEntries(targets.map((key) => [key, fallback(key)]));
      const identity = await publicIdentity();
      const channel = joined.channel("fb");
      await Promise.all(
        targets.map(async (pubkey) => {
          const peerId = await waitForPeer(pubkey, deadline);
          if (!peerId) {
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
            const signed = asWire({ ...request, sig: await sign(requestBytes(request)) });
            if (keys?.keyOf(peerId) !== pubkey) throw new Error("its computer is gone");
            channel.send(signed, peerId);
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
            Math.max(REPLY_MS, deadline - Date.now()),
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
