// Per-script Wren VM wrapper. loadScript(name, source) creates a fresh,
// isolated VM with the pc stdlib (so scripts get JSON, VFS, Dialog, App,
// Bus, … for free), registers the Buzz-specific "chat.*" host methods the
// prelude calls into, runs the prelude + user source, and returns a handle
// with runAlias() + dispose(). Chat events are NOT dispatched here — the
// prelude's Chat.on subscribes via the stdlib Bus bridge to the buzz.*
// topics rooms.js emits, and the bridge delivers each payload directly to
// the handler closure inside the VM.
//
// The VM is a worker's: a script that loops holds up neither Buzz nor another
// script. The Console says which one is not responding and offers to end what
// it is doing (docs/wren-watchdog.md).

import { createVM } from "../../../sdk/wren/index.ts";
import { currentIdentity } from "../../../sdk/system/identity.ts";
import { beep } from "../../../sdk/system/audio.ts";
import { now } from "../../../sdk/std/time.ts";
import { wrenString } from "../../../sdk/std/wren-literal.ts";
import { join as joinChatRoom, rooms as chatRooms, type ChatRoom } from "../../../sdk/net/chat.ts";
import { getRoster } from "../../../sdk/system/presence.ts";
import { readLocalStorage, writeLocalStorage } from "../../../sdk/system/prefs/storage.ts";
import { BUZZ_MODULE, missingBuzzImport, PRELUDE } from "./prelude.ts";
import { append as consoleAppend, noteNotResponding } from "./console.ts";
import { hostRecord, hostString, hostStringJson, hostNumber, hostBoolean } from "./host-input.ts";
import { parse } from "../../../sdk/std/json.ts";

// Rejection handlers forward the logger's opaque completion. Console overrides
// can return values or promises; this declaration preserves runtime lookup.
declare const console: Omit<typeof globalThis.console, "warn"> & {
  warn(...args: unknown[]): unknown;
};

// Outbound rate limit: cap per-script Chat.msg + Chat.action calls.
// A runaway script that does Chat.on("text") { Chat.msg(...) } at full
// tilt would otherwise flood the channel and trip our peers' flood
// kicks. 5 sends in a sliding 2-second window is comfortable for
// normal use (a quiz bot answering instantly), aggressive for spam.
const SEND_WINDOW_MS = 2000;
const SEND_BUDGET = 5;

// Timer safety. Scripts can schedule callbacks (Sys.timer / Sys.repeat),
// but a 1ms repeat would peg a fiber and a script that leaks timers would
// accumulate them forever — so clamp the interval and cap how many a single
// script may hold at once. All of a script's timers are cleared on dispose.
const MIN_TIMER_MS = 50;
const MAX_TIMERS = 25;

// Chat does not stop while a script is busy. What waits for it is limited: the
// events over it are missed, and the script's transcript says how many.
const MAX_WAITING_EVENTS = 100;

// Per-script persistent storage budget. localStorage is a shared, smallish
// quota; cap a single script's blob so one can't starve the rest (or the
// host). Serialized JSON bytes.
const MAX_STORAGE_BYTES = 64 * 1024;

function shouldRateLimit(times: number[]) {
  const now = Date.now();
  while (times.length > 0 && times[0] !== undefined && now - times[0] > SEND_WINDOW_MS)
    times.shift();
  if (times.length >= SEND_BUDGET) return true;
  times.push(now);
  return false;
}

function toHex(buf: ArrayBuffer) {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function sha256Hex(s: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return toHex(digest);
}

async function hmacHex(key: string, msg: string) {
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", cryptoKey, new TextEncoder().encode(msg));
  return toHex(sig);
}

// Channel windows are named "#slug" (the title mountWindow stamps) — the
// same `#`-prefix normalization the classic DOM query used. Window
// activation itself is delegated to `requestAttentionForChannel`, injected
// by the app-level index.ts (which holds the window handles) alongside the
// storage capability, keeping this module DOM-free.
function flashChannel(chan: string, requestAttentionForChannel: (chan: string) => void): void {
  const name = chan.startsWith("#") ? chan : "#" + chan;
  requestAttentionForChannel(name);
}

// Embed a JS value as a Wren string literal carrying its JSON encoding
// (alias args are user-typed text).
function wrenJsonLiteral(value: { chan: string; text?: string; args?: readonly string[] }) {
  return wrenString(JSON.stringify(value));
}

/**
 * @param {string} name script display name (used in log prefixes)
 * @param {string} source Wren source to run after the prelude
 * @param {(chan: string) => void} requestAttentionForChannel window-attention
 *   seam for Chat.flash, injected by the app-level index.ts
 * @param {string} folder the folder its file is in
 * @param makeVM tests: a VM that is asked about sooner
 *
 * Answers once the VM is there; `loaded` settles when the source has run, so a
 * script that loops while it loads does not hold up the ones after it.
 */
export async function loadScript(
  name: string,
  source: string,
  requestAttentionForChannel: (chan: string) => void,
  folder = "",
  makeVM: typeof createVM = createVM,
) {
  const aliases = new Set<string>();
  const sendTimes: number[] = []; // sliding window for shouldRateLimit
  // The script's own handles on the rooms it talks in: only a room Buzz is
  // already in (a script never joins one), left when the script is disposed.
  const heldRooms = new Map<string, ChatRoom>();
  async function roomFor(chan: string): Promise<ChatRoom | null> {
    const held = heldRooms.get(chan);
    if (held?.joined) return held;
    if (!chatRooms().includes(chan)) return null;
    const room = await joinChatRoom(chan);
    heldRooms.set(chan, room);
    return room;
  }

  // Outgoing-text transform state. hasTransforms gates whether the send
  // path bothers re-entering this VM; lastTransformResult is the slot the
  // Wren runner writes its chained result into (see applyTransform below).
  let hasTransforms = false;
  let lastTransformResult: string | null = null;

  // Assigned after createVM below; timer callbacks fire later and need a
  // handle on the VM to re-enter it via Sys.runTimer_.
  let vm: Awaited<ReturnType<typeof createVM>>;

  // Active timers for this script: id -> { handle, repeat }. Cleared wholesale
  // on dispose so a torn-down script leaves nothing firing.
  const timers = new Map<number, { handle: ReturnType<typeof setTimeout>; repeat: boolean }>();
  /** The repeating timers whose last tick has not run yet: they skip this one. */
  const ticking = new Set<number>();
  let nextTimerId = 1;

  // Per-script persistent KV, backed by one localStorage blob per script
  // (via the sdk/system/prefs/storage.ts capability — this module stays
  // DOM-free / nodom-legal).
  const storageKey = `yore.buzz.storage.${name}`;
  const loadStorage = () => {
    try {
      return hostRecord(readLocalStorage(storageKey) || "{}");
    } catch {
      return {};
    }
  };
  const saveStorage = (obj: Record<string, unknown>) => {
    const json = JSON.stringify(obj);
    if (json.length > MAX_STORAGE_BYTES) {
      consoleAppend(name, `storage over ${String(MAX_STORAGE_BYTES)} bytes; write dropped`, true);
      return false;
    }
    if (writeLocalStorage(storageKey, json)) return true;
    consoleAppend(name, "storage write failed (quota?)", true);
    return false;
  };

  // Buzz-specific host methods, on the stdlib Host.callJSON envelope:
  // each receives a JSON-encoded arg string and returns a JSON-encoded
  // result string.
  const methods = {
    "chat.msg": async (json: string) => {
      const fields = hostRecord(json);
      const chan = hostString(fields.chan);
      const text = hostString(fields.text);
      if (shouldRateLimit(sendTimes)) {
        consoleAppend(name, "rate-limited (msg dropped)", true);
        return "null";
      }
      try {
        await (await roomFor(chan))?.send(text);
      } catch (e) {
        console.warn(`[script:${name}] msg failed:`, e);
      }
      return "null";
    },
    // Action message (mIRC /me) — carries the action flag so peers fire
    // their on("action") handlers and it renders as "* name text".
    "chat.action": async (json: string) => {
      const fields = hostRecord(json);
      const chan = hostString(fields.chan);
      const text = hostString(fields.text);
      if (shouldRateLimit(sendTimes)) {
        consoleAppend(name, "rate-limited (action dropped)", true);
        return "null";
      }
      try {
        await (await roomFor(chan))?.send(text, { action: true });
      } catch (e) {
        console.warn(`[script:${name}] action failed:`, e);
      }
      return "null";
    },
    // Local-only line (mIRC /echo) — never hits the wire, so no rate limit.
    "chat.echo": async (json: string) => {
      const fields = hostRecord(json);
      const chan = hostString(fields.chan);
      const text = hostString(fields.text);
      try {
        await (await roomFor(chan))?.echo(text);
      } catch (e) {
        console.warn(`[script:${name}] echo failed:`, e);
      }
      return "null";
    },
    "chat.beep": () => {
      beep();
      return "null";
    },
    "chat.flash": (json: string) => {
      flashChannel(hostStringJson(json), requestAttentionForChannel);
      return "null";
    },
    "chat.random": (json: string) => {
      const fields = hostRecord(json);
      const lo = hostNumber(fields.lo);
      const hi = hostNumber(fields.hi);
      const min = Math.min(lo, hi);
      const max = Math.max(lo, hi);
      return JSON.stringify(min + Math.floor(Math.random() * (max - min + 1)));
    },
    "chat.registerAlias": (json: string) => {
      aliases.add(hostStringJson(json));
      return "null";
    },
    "chat.me": () => JSON.stringify(currentIdentity()?.screenName ?? ""),
    "chat.topic": async (json: string) =>
      JSON.stringify((await roomFor(hostStringJson(json)))?.topic || null),
    "chat.setTopic": async (json: string) => {
      const fields = hostRecord(json);
      const chan = hostString(fields.chan);
      const text = hostString(fields.text);
      try {
        await (await roomFor(chan))?.setTopic(text);
      } catch (e) {
        console.warn(`[script:${name}] setTopic failed:`, e);
      }
      return "null";
    },
    "chat.query": async (json: string) => {
      const nick = hostStringJson(json);
      const match = getRoster().find((r) => r.screenName === nick);
      if (!match) {
        consoleAppend(name, `query: no peer named "${nick}"`, true);
        return "null";
      }
      // Route through Buzz's typed scripting client rather than reaching into
      // a view module or loading the app instance directly.
      const { Buzz } = await import("../../../sdk/system/scripting/clients.ts");
      await Buzz.openIm({ pubkey: match.pubkey });
      return "null";
    },
    "chat.registerTransform": () => {
      hasTransforms = true;
      return "null";
    },
    "chat.transformResult": (json: string) => {
      const text = hostRecord(json).text;
      lastTransformResult = text === null ? null : hostString(text);
      return "null";
    },
    "sys.sha256": async (json: string) => JSON.stringify(await sha256Hex(hostStringJson(json))),
    "sys.hmac": async (json: string) => {
      const fields = hostRecord(json);
      const key = hostString(fields.key);
      const msg = hostString(fields.msg);
      return JSON.stringify(await hmacHex(key, msg));
    },
    "sys.now": () => JSON.stringify(new Date(now())),
    "sys.time": () => JSON.stringify(new Date(now()).toTimeString().slice(0, 8)),
    "sys.date": () => JSON.stringify(new Date(now()).toISOString().slice(0, 10)),
    "sys.setTimer": (json: string) => {
      const fields = hostRecord(json);
      const ms = hostNumber(fields.ms);
      const repeat = hostBoolean(fields.repeat);
      if (timers.size >= MAX_TIMERS) {
        consoleAppend(name, `timer limit reached (${String(MAX_TIMERS)}); ignored`, true);
        return JSON.stringify(0);
      }
      const delay = Math.max(MIN_TIMER_MS, Math.floor(ms) || 0);
      const id = nextTimerId++;
      const fire = () => {
        if (ticking.has(id)) return;
        if (repeat) ticking.add(id);
        else timers.delete(id);
        vm.interpret(
          `import "${BUZZ_MODULE}" for Sys\nSys.runTimer_(${String(id)}, ${repeat ? "true" : "false"})`,
        )
          .catch((e: unknown) => console.warn(`[script:${name}] timer ${String(id)} failed:`, e))
          .finally(() => ticking.delete(id));
      };
      const handle = repeat ? setInterval(fire, delay) : setTimeout(fire, delay);
      timers.set(id, { handle, repeat });
      return JSON.stringify(id);
    },
    "sys.clearTimer": (json: string) => {
      const id = hostNumber(parse(json));
      const t = timers.get(id);
      if (t) {
        if (t.repeat) clearInterval(t.handle);
        else clearTimeout(t.handle);
        timers.delete(id);
      }
      return "null";
    },
    "storage.get": (json: string) => {
      const key = hostString(hostRecord(json).key);
      const store = loadStorage();
      return JSON.stringify(key in store ? store[key] : null);
    },
    "storage.set": (json: string) => {
      const fields = hostRecord(json);
      const key = hostString(fields.key);
      const value = fields.value;
      const store = loadStorage();
      store[key] = value;
      saveStorage(store);
      return "null";
    },
    "storage.del": (json: string) => {
      const key = hostString(hostRecord(json).key);
      const store = loadStorage();
      Reflect.deleteProperty(store, key);
      saveStorage(store);
      return "null";
    },
    "storage.keys": () => JSON.stringify(Object.keys(loadStorage())),
  };

  /** The script computes and does not answer. */
  let hung = false;
  /** What waits on the script (a line being sent) and then goes on without it. */
  const waiting = new Set<() => void>();
  /** Waits for `run`, but not for a script that does not respond. */
  const unlessHung = async (run: () => Promise<unknown>) => {
    if (hung) return;
    let goOn = () => {};
    const stuck = new Promise<void>((resolve) => {
      goOn = resolve;
    });
    waiting.add(goOn);
    try {
      await Promise.race([run(), stuck]);
    } finally {
      waiting.delete(goOn);
    }
  };
  let missed = 0;

  vm = await makeVM({
    thread: "worker",
    watchdog: {
      onNotResponding(control) {
        hung = true;
        for (const goOn of waiting) goOn();
        noteNotResponding(name, () => {
          control.end();
        });
      },
      onResponding() {
        hung = false;
        noteNotResponding(name, null);
      },
    },
    onDeath: (error) => {
      consoleAppend(name, `stopped: ${error.message}`, true);
    },
    hosts: {
      bindings: [],
      waitingBlocks: { limit: MAX_WAITING_EVENTS, onDropped: () => missed++ },
      onBlockSettled({ idle }) {
        if (!idle || !missed) return;
        consoleAppend(name, `${String(missed)} events were missed while the script was busy`);
        missed = 0;
      },
    },
    stdlib: true,
    // The module reaches the host through the stdlib's bridge in "main".
    modules: { [BUZZ_MODULE]: `import "main" for Host\n${PRELUDE}` },
    program: { title: () => name, path: () => folder, source: () => ({ text: source }) },
    methods,
    write: (s) => {
      const trimmed = s.replace(/\n$/, "");
      if (trimmed) consoleAppend(name, trimmed);
    },
    onError: (_type, module, line, message) => {
      consoleAppend(name, `${module}:${String(line)}: ${message}`, true);
    },
  });

  // A script imports what it uses; one that uses the module without the
  // import is told the line to add.
  const missing = missingBuzzImport(source);
  if (missing) consoleAppend(name, missing, true);
  const loaded = vm.interpret(source);

  return {
    /** Settles when the source has run, and fails when the VM ended first. */
    loaded,
    name,
    source,
    vm,
    aliases,
    get hasTransforms() {
      return hasTransforms;
    },
    // Run this script's transform chain over `text`. Returns the rewritten
    // string, or null if a transform cancelled the send. On error or if the
    // VM wrote nothing, returns the input unchanged; so it does when the
    // script does not respond.
    applyTransform: async (chan: string, text: string): Promise<string | null> => {
      lastTransformResult = text;
      await unlessHung(() =>
        vm.interpret(
          `import "${BUZZ_MODULE}" for Chat\nChat.runTransform_(${wrenJsonLiteral({ chan, text })})`,
        ),
      );
      if (!hung) return lastTransformResult;
      consoleAppend(name, "does not respond: a line was sent without it", true);
      return text;
    },
    runAlias: (aliasName: string, chan: string, args: readonly string[]) =>
      unlessHung(() =>
        vm.interpret(
          `import "${BUZZ_MODULE}" for Chat\nChat.runAlias_(${wrenString(aliasName)}, ${wrenJsonLiteral({ chan, args })})`,
        ),
      ),
    dispose: async () => {
      for (const t of timers.values()) {
        if (t.repeat) clearInterval(t.handle);
        else clearTimeout(t.handle);
      }
      timers.clear();
      const departures = [...heldRooms.values()].map((room) => room.leave());
      heldRooms.clear();
      const disposal = vm.dispose();
      await Promise.all([...departures, disposal]);
    },
  };
}
