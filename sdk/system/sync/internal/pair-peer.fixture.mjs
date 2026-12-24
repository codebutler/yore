// One desktop of pair.test.ts: the real engine and store over a real folder,
// in a process of its own. The test carries what it sends to the other one,
// and says which paths the disk's watcher reports.
import { mkdir, readdir, rename, symlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { mock } from "bun:test";
import { bindFilePanelHost } from "../../../platform/file-panels.ts";
import { bunExchange, bunRenameNew } from "../../../platform/native/real-file-rename.ts";
import { bunRealFileOperations } from "../../../platform/native/real-files.ts";
import { createWorkContext } from "../../../platform/native/work-context.ts";
import { bindFileSystem } from "../../files/internal/files-binding.ts";
import { bindCallingContext } from "../../program/internal/calling.ts";
import { plainPath } from "./paths.ts";
import { createRealFileSystem } from "../../files/internal/real-file-system.ts";

/** @import { PeerInfo, ShareRoomHooks } from "./lobby.ts" */
/** @import { StopAnswer } from "./status.ts" */
/** @import { AckPayload, ChgPayload, ChunkMeta, ManPutPayload, NeedPayload, VectorClock } from "./protocol.ts" */
/** @import { RealFileOperations } from "../../../platform/real-files.ts" */
/** @import { FileChange } from "../../files.ts" */

const [home = "", name = "", pubkey = "", folds = ""] = process.argv.slice(2);
const root = join(home, "Family");

/** What the disk refuses, by the end of the path: "read", "list" or "trash". @type {Map<string, string>} */
const refused = new Map();
/** @param {string} what @param {string} path */
function mayFail(what, path) {
  for (const [end, op] of refused) {
    if (op !== what || !path.endsWith(end)) continue;
    throw Object.assign(new Error(`EIO: ${path}`), { code: "EIO" });
  }
}

/** What is free on the disk, where the test says it. @type {number | null} */
let free = null;
/** `path` as the disk has it, on a disk that takes two spellings of a name for
 *  one: a Mac's does so itself, Linux's is made to. @param {string} path */
async function asWritten(path) {
  if (!folds || !path.startsWith(`${home}/`)) return path;
  let at = home;
  for (const part of path.slice(home.length + 1).split("/")) {
    const names = await readdir(at).catch(() => /** @type {string[]} */ ([]));
    const own = names.includes(part)
      ? part
      : names.find((name) => plainPath(name) === plainPath(part));
    at = `${at}/${own ?? part}`;
  }
  return at;
}

/** What another program does here in the very moment in which sync replaces a
 *  file, or puts one in the Trash: once, where the path ends with `end`.
 * @typedef {{ what: string; end: string; path: string; text?: string; to?: string }} Meanwhile */
/** @type {Meanwhile[]} */
const meanwhile = [];
/** @param {string} what @param {string} place */
async function othersAct(what, place) {
  const at = meanwhile.findIndex((each) => each.what === what && place.endsWith(each.end));
  const [each] = at < 0 ? [] : meanwhile.splice(at, 1);
  if (!each) return;
  const { path, text, to } = each;
  // A folder goes away, and a link to another one has its name.
  if (to !== undefined) {
    await rename(join(root, path), join(home, "Before"));
    await symlink(join(home, to), join(root, path));
  }
  if (text === undefined) return;
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), text);
}

const disk = bunRealFileOperations(() => Promise.resolve(null), {
  renameNew: bunRenameNew(),
  exchange: bunExchange(),
});
/** @type {RealFileOperations} */
const ops = {
  ...disk,
  homeDirectory: () => home,
  space: () => Promise.resolve({ free: free ?? 2 ** 40, total: 2 ** 41 }),
  names: async (path) => {
    mayFail("list", path);
    return disk.names(await asWritten(path));
  },
  list: async (path) => {
    mayFail("list", path);
    return disk.list(await asWritten(path));
  },
  read: async (path) => {
    mayFail("read", path);
    return disk.read(await asWritten(path));
  },
  stat: async (path) => disk.stat(await asWritten(path)),
  readAt: async (path, offset, length) => disk.readAt(await asWritten(path), offset, length),
  write: async (path, bytes, ...how) => {
    await othersAct("write", path);
    return disk.write(await asWritten(path), bytes, ...how);
  },
};
const files = createRealFileSystem({ ops, appDataRoot: join(home, "data"), closed: { yore: [] } });

// Sync says that its own records are its own.
bindCallingContext(createWorkContext());
/** @type {Set<(change: FileChange) => unknown>} */
const watching = new Set();
/** What the disk's watcher does not report. @type {Set<string>} */
const unreported = new Set();
bindFileSystem({
  ...files,
  folder: (which) => (which === "sync" ? join(home, "Sync") : files.folder(which)),
  // What Yore writes itself is reported too, as on a desktop.
  watch: (path, listener) => {
    watching.add(listener);
    const own = files.watch(path, (change) => {
      if (![change.path, change.from, change.to].some((at) => at && unreported.has(at)))
        listener(change);
    });
    return {
      cancel: () => {
        own.cancel();
        watching.delete(listener);
      },
    };
  },
});
bindFilePanelHost({
  embeddable: false,
  pick: () => Promise.resolve(null),
  trash: async (path) => {
    mayFail("trash", path);
    await othersAct("trash", path);
    const bin = join(home, ".Trash");
    await mkdir(bin, { recursive: true });
    const to = join(
      bin,
      `${String(Date.now())}-${String(Math.random()).slice(2, 8)}-${basename(path)}`,
    );
    await rename(path, to);
    return to;
  },
});

/** What is set to be done later here, and is not done: by its timer. @type {Map<unknown, () => void>} */
const due = new Map();
const { setTimeout: set, clearTimeout: clear } = globalThis;
/** @param {(...args: unknown[]) => void} given @param {number} [ms] @param {unknown[]} args */
const setNoted = (given, ms, ...args) => {
  const run = () => {
    given(...args);
  };
  const handle = set(() => {
    due.delete(handle);
    run();
  }, ms);
  due.set(handle, run);
  return handle;
};
/** @param {ReturnType<typeof setTimeout>} handle */
const clearNoted = (handle) => {
  due.delete(handle);
  clear(handle);
};
Object.assign(globalThis, { setTimeout: setNoted, clearTimeout: clearNoted });

const me = { signingPubkey: pubkey, signingPrivateKey: new Uint8Array(32), screenName: name };
await mock.module("../../identity/internal/keys.ts", () => ({
  loadOrCreate: () => Promise.resolve(me),
  current: () => me,
  signBytes: () => Promise.resolve(new Uint8Array(64)),
  verifyBytes: () => Promise.resolve(true),
}));
await mock.module("../../neighbors/identity.ts", () => ({
  getIdentity: () => Promise.resolve({ hostname: name }),
}));

/** @type {{ hooks: ShareRoomHooks } | null} */
let room = null;
/** @param {string} kind @param {unknown} payload @param {Uint8Array | null} [bytes] */
const send = (kind, payload, bytes) => {
  process.send?.({ wire: kind, payload, ...(bytes ? { bytes } : {}) });
  return Promise.resolve();
};
await mock.module("./lobby.ts", () => ({
  /** @param {{ id: string; roomId: string }} share @param {ShareRoomHooks} hooks */
  joinShareRoom: (share, hooks) => {
    const joined = { hooks };
    room = joined;
    process.send?.({ room: "joined" });
    return Promise.resolve({
      shareId: share.id,
      roomId: share.roomId,
      deviceId: name,
      peers: new Map(),
      actions: {
        sendHello: () => Promise.resolve(),
        sendManGet: (/** @type {unknown} */ payload) => send("manGet", payload),
        sendManPut: (/** @type {unknown} */ payload) => send("manPut", payload),
        sendNeed: (/** @type {unknown} */ payload) => send("need", payload),
        sendChunk: (/** @type {Uint8Array} */ bytes, /** @type {unknown} */ meta) =>
          send("chunk", meta, bytes),
        sendChg: (/** @type {unknown} */ payload) => send("chg", payload),
        sendAck: (/** @type {unknown} */ payload) => send("ack", payload),
      },
      leave: () => {
        if (room === joined) {
          room = null;
          process.send?.({ room: "left" });
        }
        return Promise.resolve();
      },
      announce: () => Promise.resolve(),
    });
  },
}));

const engine = await import("./engine.ts");
Object.assign(engine.syncTimes, {
  deletionConfirmMs: 250,
  // None between two steps of a test: the one that waits for it sets it.
  stoppedRetryMs: 60_000,
  stoppedRetryMaxMs: 60_000,
  // A slow machine is no computer that does not answer.
  answerMs: 5_000,
  roomCheckMs: 200,
});
const store = await import("./store.ts");
const status = await import("./status.ts");
const { wirePayload } = await import("./wire-payload.ts");

const SHARE = "pair";

/** What the test asks for: every field a command may need.
 * @typedef {{
 *   role?: "read-only";
 *   paths: string[];
 *   hello: PeerInfo;
 *   kind: string;
 *   payload: unknown;
 *   bytes?: Uint8Array;
 *   left?: number;
 *   end: string;
 *   what?: string;
 *   answer: StopAnswer;
 *   question: number;
 *   rules: string[];
 *   clock: VectorClock;
 *   times: Partial<typeof engine.syncTimes>;
 *   others: Meanwhile;
 * }} Args */

/** The share's session once the changes it heard of are taken, and those they
 *  led to: null when it has none. */
async function changesTaken() {
  for (;;) {
    const session = engine.getSessions()[0];
    if (!session) return null;
    const { turn } = session;
    await turn;
    if (due.has(session.debounce)) await Bun.sleep(10);
    else if (session.turn === turn && !session.closed) return session;
  }
}

/** @type {Record<string, (args: Args) => unknown>} */
const commands = {
  async create({ role }) {
    await mkdir(root, { recursive: true });
    await store.saveShare({
      id: SHARE,
      name: "Family",
      secret: "secret",
      roomId: "",
      creatorPubkey: "a",
      localRoot: root,
      createdAt: 1,
      ...(role ? { role } : {}),
      vectorClock: {},
      localSeq: 0,
      synced: {},
      lastSyncAt: null,
    });
  },
  start: () => engine.startAllSessions(),
  stop: () => engine.stopAllSessions(),
  changed({ paths }) {
    for (const path of paths) for (const tell of watching) tell({ path: join(root, path) });
  },
  /** Only `changed` tells sync of these. */
  unreported({ paths }) {
    for (const path of paths) unreported.add(join(root, path));
  },
  hello: () => ({
    pubkey,
    hostname: name,
    vectorClock: engine.getSessions()[0]?.share.vectorClock ?? {},
  }),
  meet: ({ hello }) => room?.hooks.onPeer({ ...hello, peerId: "other", lastSeen: 1 }),
  lost: () => room?.hooks.onPeerLeave("other"),
  wire({ kind, payload, bytes }) {
    const hooks = room?.hooks;
    // As the room does before it hands anything on.
    const known = wirePayload(/** @type {"manGet"} */ (kind), payload);
    if (!hooks || !known) return undefined;
    /** @type {Record<string, () => unknown>} */
    const deliver = {
      manGet: () => hooks.onManGet(known, "other"),
      manPut: () => hooks.onManPut(/** @type {ManPutPayload} */ (known), "other"),
      need: () => hooks.onNeed(/** @type {NeedPayload} */ (known), "other"),
      chunk: () =>
        hooks.onChunk(new Uint8Array(bytes ?? []), /** @type {ChunkMeta} */ (known), "other"),
      chg: () => hooks.onChg(/** @type {ChgPayload} */ (known), "other"),
      ack: () => hooks.onAck(/** @type {AckPayload} */ (known), "other"),
    };
    return deliver[kind]?.();
  },
  refuse({ end, what }) {
    if (what) refused.set(end, what);
    else refused.delete(end);
  },
  meanwhile({ others }) {
    meanwhile.push(others);
  },
  space({ left }) {
    free = left ?? null;
  },
  answer: ({ answer, question }) => engine.answerStop(SHARE, question, answer),
  agree: ({ rules }) => engine.agreeToList(SHARE, rules),
  know({ clock }) {
    const share = engine.getSessions()[0]?.share;
    if (share) share.vectorClock = { ...share.vectorClock, ...clock };
  },
  times({ times }) {
    Object.assign(engine.syncTimes, times);
  },
  /** Waits until sync has looked at what changed. */
  async looked() {
    await changesTaken();
  },
  /** Has it look a second time at once, at what is gone and at what it was told is. */
  async lookAgain() {
    const session = await changesTaken();
    for (const handle of [session?.confirm, session?.hastyTimer]) {
      const run = due.get(handle);
      if (!handle || !run) continue;
      clearNoted(handle);
      run();
    }
  },
  /** Whether nothing is under way: no change, no file coming, no second look due. */
  async idle() {
    const session = await changesTaken();
    return (
      !session ||
      (!session.downloads.size &&
        !session.hasty.size &&
        !Object.keys(session.share.missing ?? {}).length &&
        !due.has(session.confirm) &&
        !due.has(session.hastyTimer))
    );
  },
  share: () => store.loadShare(SHARE),
  status: () => status.getSnapshot(),
};

/** @param {{ id?: number; command: string; args?: Args }} message */
async function obey({ id, command, args }) {
  try {
    const value = await commands[command]?.(args ?? /** @type {Args} */ ({}));
    // As plain data: what has no value is left out.
    const text = JSON.stringify(value ?? null);
    if (id) process.send?.({ id, value: /** @type {unknown} */ (JSON.parse(text)) });
  } catch (error) {
    const text = error instanceof Error ? (error.stack ?? error.message) : String(error);
    if (id) process.send?.({ id, error: text });
    else console.error(text);
  }
}
process.on("message", (message) => {
  void obey(/** @type {{ id?: number; command: string; args?: Args }} */ (message));
});
process.send?.({ ready: true });
