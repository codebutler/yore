// YoreLink sessions, as a program holds one: named shared values (maps,
// lists, texts of plain values) that everyone in the session edits
// together. A Session is a Y.Doc over the document route's transport
// (./yorelink/doc.ts joinSession: host verification, members, the
// connecting → connected → disconnected state machine), so it keeps the
// host/server model Text and Brush use: whoever holds the invite may join,
// and a peer edits only while a verified host is present. TypeScript editors
// that bind their own Y.Doc keep using joinSession; Wren's YoreLink is
// generated from this file.

/**
 * YoreLink: share live values with other people — host a session, send the invite, edit together.
 *
 * A session holds named shared values: maps, lists and texts of plain values
 * (Maps, Lists, Strings, Nums, Bools and null). Everyone in it sees every
 * change, and changes made at once merge. The host starts a session and
 * shares its `invite`; a peer joins with it and may edit once the host is
 * there and has proved who they are (`waitForHost`). Trust is the invite:
 * give it only to the people you mean. The first time a program hosts or
 * joins, the user is asked whether it may share as them. A session is left
 * when the program ends.
 *
 * The invite is a `yorelink:` link a program passes on itself (in a chat
 * line, a letter, a clipboard). A program with a URL scheme of its own (a
 * made app's Project Properties ▸ App ▸ Scheme) can host with `scheme`, so
 * the invite is a `<scheme>:join?…` link that opens the program; it joins
 * with the same `scheme`.
 *
 * @example
 * ```wren
 * import "net/yorelink" for YoreLink
 * var session = YoreLink.host({"name": "Scores"})
 * var scores = session.map("scores")
 * scores.set("ada", 3)
 * System.print(scores.get("ada")) //> 3
 * System.print(session.role) //> host
 * ```
 *
 * @example
 * ```ts
 * import { host, join } from "../../sdk/net/yorelink.ts";
 * const session = await host({ name: "Scores" });
 * session.map("scores").set("ada", 3);
 * const guest = await join(session.invite);
 * if (await guest.waitForHost()) guest.list("moves").add("e4");
 * ```
 *
 * @wren-service YoreLink
 */

import { Y, awarenessProtocol } from "../../vendor/yjs/yjs.mjs";
import type { JsonValue } from "../std/json-value.ts";
import type { Window } from "../gui/toolkit.ts";
import type { ShareInfo } from "./yorelink/share.ts";
import type { Program } from "../system/program/internal/program.ts";
import { checkProgramMay } from "../system/scripting/internal/permissions.ts";
import { current as currentKeys } from "../system/identity/internal/keys.ts";
import { identityWorkerTransport } from "../system/identity/internal/transport.ts";
import { joinSession } from "./yorelink/doc.ts";
import { buildJoinUrl, parseJoinParams, randomSecret, roomIdForSecret } from "./yorelink/invite.ts";
import { applyTextDiff } from "./yorelink/internal/text-diff.ts";
import {
  sessionMaker,
  type LinkStatus,
  type SessionLink,
} from "./yorelink/internal/session-link.ts";

/** The Trystero namespace every program session shares. */
const SESSION_APP = "yore-session";
/** The scheme of a program session's invite. */
const INVITE_SCHEME = "yorelink";

/** How to host a session. */
export interface HostOptions {
  /** The session's name, shown to the people who join ("" for none). */
  readonly name?: string;
  /** The invite's URL scheme: the program's own, so opening the invite
   *  opens the program ("yorelink" when absent). */
  readonly scheme?: string;
  /** Leaves the session when aborted (its program ended). */
  readonly signal?: AbortSignal;
  /** The program hosting (the caller supplies it). */
  readonly program?: Program;
}

/** How to join a session. */
export interface SessionJoinOptions {
  /** The scheme of an invite the program minted with its own (see
   *  `HostOptions.scheme`); a `yorelink:` invite is always accepted. */
  readonly scheme?: string;
  /** Leaves the session when aborted (its program ended). */
  readonly signal?: AbortSignal;
  /** The program joining (the caller supplies it). */
  readonly program?: Program;
}

/** Someone in a session. */
export interface SessionMember {
  /** Their screen name. */
  readonly name: string;
  /** Their public key, or null while they have not proven it. */
  readonly pubkey: string | null;
  /** "host" or "peer". */
  readonly role: string;
  /** Whether this is the user. */
  readonly isSelf: boolean;
  /** What to say of someone who has not proven who they are: "Needs a newer Yore", "Unverified", or "". */
  readonly unproven: string;
}

/** Where a session is. */
export interface SessionStatus {
  /** "connecting", "connected", "disconnected" or "left". */
  readonly state: string;
  /** The host's screen name, once they have proved who they are ("" before). */
  readonly hostName: string;
  /** Why the host that is there cannot be connected to, as a sentence ("" when nothing is wrong). */
  readonly hostProblem: string;
  /** How many people are in it, the user included. */
  readonly memberCount: number;
}

/** A key of a shared map changed. */
export interface SharedMapChange {
  /** The key. */
  readonly key: string;
  /** Its value now, or null when it was deleted. */
  readonly value: JsonValue | null;
  /** Whether this program's user made the change (false: someone else in the session). */
  readonly local: boolean;
}

/** A shared list or text changed. */
export interface SharedChange {
  /** Whether this program's user made the change (false: someone else in the session). */
  readonly local: boolean;
}

let makeMap: (session: Session, map: Y.Map<JsonValue>) => SharedMap;
let makeList: (session: Session, list: Y.Array<JsonValue>) => SharedList;
let makeText: (session: Session, text: Y.Text) => SharedText;
let checkWrite: (session: Session) => void;
let track: (session: Session, off: () => void) => void;

/**
 * A map of plain values everyone in a session shares, by key.
 *
 * @example
 * ```wren
 * import "net/yorelink" for YoreLink
 * var board = YoreLink.host().map("board")
 * board.onChange {|e| System.print("%(e.key) = %(e.value)") }
 * board.set("4", "X")
 * System.print(board.keys()) //> [4]
 * //> 4 = X
 * ```
 */
export class SharedMap {
  readonly #session: Session;
  readonly #map: Y.Map<JsonValue>;

  static {
    makeMap = (session, map) => new SharedMap(session, map);
  }

  private constructor(session: Session, map: Y.Map<JsonValue>) {
    this.#session = session;
    this.#map = map;
  }

  /** The value at `key`, or null when there is none. */
  get(key: string): JsonValue | null {
    return this.#map.has(key) ? (this.#map.get(key) ?? null) : null;
  }

  /** Whether `key` has a value. */
  has(key: string): boolean {
    return this.#map.has(key);
  }

  /** Sets `key` to `value` for everyone (a peer only once the host is there). */
  set(key: string, value: JsonValue): void {
    checkWrite(this.#session);
    this.#map.set(key, value);
  }

  /** Deletes `key` for everyone. */
  delete(key: string): void {
    checkWrite(this.#session);
    this.#map.delete(key);
  }

  /** Deletes every key for everyone. */
  clear(): void {
    checkWrite(this.#session);
    this.#map.doc?.transact(() => {
      this.#map.clear();
    });
  }

  /** The keys that have values. */
  keys(): string[] {
    return [...this.#map.keys()];
  }

  /** How many keys have values. */
  get count(): number {
    return this.#map.size;
  }

  /** Every key and value, as a Map. */
  toMap(): JsonValue {
    return Object.fromEntries(this.#map.entries());
  }

  /** A key changed (anyone's change, this program's included): one call per key. */
  onChange(handler: (change: SharedMapChange) => void): void {
    const fn = (event: Y.YMapEvent<JsonValue>) => {
      for (const key of event.keysChanged) {
        if (typeof key !== "string") continue;
        handler({ key, value: this.get(key), local: event.transaction.local });
      }
    };
    this.#map.observe(fn);
    track(this.#session, () => {
      this.#map.unobserve(fn);
    });
  }
}

/**
 * A list of plain values everyone in a session shares, in order.
 *
 * @example
 * ```wren
 * import "net/yorelink" for YoreLink
 * var moves = YoreLink.host().list("moves")
 * moves.add("e4")
 * moves.add("c5")
 * moves.insert(0, "start")
 * System.print(moves.toList()) //> [start, e4, c5]
 * ```
 */
export class SharedList {
  readonly #session: Session;
  readonly #list: Y.Array<JsonValue>;

  static {
    makeList = (session, list) => new SharedList(session, list);
  }

  private constructor(session: Session, list: Y.Array<JsonValue>) {
    this.#session = session;
    this.#list = list;
  }

  /** How many items it holds. */
  get count(): number {
    return this.#list.length;
  }

  /**
   * The item at `index`, or null past the end.
   *
   * @wren-int index
   */
  get(index: number): JsonValue | null {
    return index >= 0 && index < this.#list.length ? (this.#list.get(index) ?? null) : null;
  }

  /** Adds `value` at the end, for everyone. */
  add(value: JsonValue): void {
    checkWrite(this.#session);
    this.#list.push([value]);
  }

  /**
   * Inserts `value` at `index` (0 is the front), for everyone.
   *
   * @wren-int index
   */
  insert(index: number, value: JsonValue): void {
    checkWrite(this.#session);
    this.#list.insert(Math.max(0, Math.min(index, this.#list.length)), [value]);
  }

  /**
   * Replaces the item at `index` with `value`, for everyone.
   *
   * @wren-int index
   */
  set(index: number, value: JsonValue): void {
    checkWrite(this.#session);
    if (index < 0 || index >= this.#list.length)
      throw new RangeError(`SharedList.set: index ${String(index)} is out of range.`);
    this.#list.doc?.transact(() => {
      this.#list.delete(index, 1);
      this.#list.insert(index, [value]);
    });
  }

  /**
   * Removes the item at `index`, for everyone.
   *
   * @wren-int index
   */
  removeAt(index: number): void {
    checkWrite(this.#session);
    if (index >= 0 && index < this.#list.length) this.#list.delete(index, 1);
  }

  /** Removes every item, for everyone. */
  clear(): void {
    checkWrite(this.#session);
    if (this.#list.length > 0) this.#list.delete(0, this.#list.length);
  }

  /** Every item, in order, as a List. */
  toList(): JsonValue[] {
    return this.#list.toArray();
  }

  /** The list changed (anyone's change, this program's included). */
  onChange(handler: (change: SharedChange) => void): void {
    const fn = (event: Y.YArrayEvent<JsonValue>) => {
      handler({ local: event.transaction.local });
    };
    this.#list.observe(fn);
    track(this.#session, () => {
      this.#list.unobserve(fn);
    });
  }
}

/**
 * A text everyone in a session edits together: edits made at once merge, character by character.
 *
 * @example
 * ```wren
 * import "net/yorelink" for YoreLink
 * var notes = YoreLink.host().text("notes")
 * notes.value = "hello"
 * notes.insert(5, ", world")
 * System.print(notes.value) //> hello, world
 * ```
 */
export class SharedText {
  readonly #session: Session;
  readonly #text: Y.Text;

  static {
    makeText = (session, text) => new SharedText(session, text);
  }

  private constructor(session: Session, text: Y.Text) {
    this.#session = session;
    this.#text = text;
  }

  /** The text now. Setting it changes only what differs, so others' edits elsewhere survive. */
  get value(): string {
    return this.#text.toString();
  }

  set value(text: string) {
    checkWrite(this.#session);
    applyTextDiff(this.#text, this.#text.toString(), text);
  }

  /** How many characters it holds. */
  get count(): number {
    return this.#text.length;
  }

  /**
   * Inserts `text` at `index` (0 is the start), for everyone.
   *
   * @wren-int index
   */
  insert(index: number, text: string): void {
    checkWrite(this.#session);
    this.#text.insert(Math.max(0, Math.min(index, this.#text.length)), text);
  }

  /**
   * Deletes `count` characters from `index`, for everyone.
   *
   * @wren-int index
   * @wren-int count
   */
  delete(index: number, count: number): void {
    checkWrite(this.#session);
    const from = Math.max(0, Math.min(index, this.#text.length));
    const n = Math.max(0, Math.min(count, this.#text.length - from));
    if (n > 0) this.#text.delete(from, n);
  }

  /** The text changed (anyone's change, this program's included). */
  onChange(handler: (change: SharedChange) => void): void {
    const fn = (event: Y.YTextEvent) => {
      handler({ local: event.transaction.local });
    };
    this.#text.observe(fn);
    track(this.#session, () => {
      this.#text.unobserve(fn);
    });
  }
}

/**
 * A YoreLink session this program is in: its people, its state, and its shared values.
 *
 * @example
 * ```wren
 * import "net/yorelink" for YoreLink
 * var session = YoreLink.host({"name": "Board"})
 * System.print(session.name) //> Board
 * System.print(session.invite.startsWith("yorelink:join?")) //> true
 * session.leave()
 * System.print(session.state) //> left
 * ```
 */
export class Session {
  readonly #doc: Y.Doc;
  readonly #link: SessionLink;
  readonly #name: string;
  readonly #values = new Map<string, SharedMap | SharedList | SharedText>();
  readonly #offs: (() => void)[] = [];
  readonly #statusFns: ((status: SessionStatus) => void)[] = [];
  readonly #memberFns: (() => void)[] = [];
  #left = false;
  #lastMembers = "";
  /** Its invite window, once shown (./yorelink/share.ts). */
  #invite: Promise<ShareInfo> | null = null;

  static {
    sessionMaker.make = (doc, link, name, signal) => new Session(doc, link, name, signal);
    checkWrite = (session) => {
      if (session.#left) throw new Error("YoreLink: this session was left.");
      if (!session.canEdit)
        throw new Error("YoreLink: not connected to the session's host yet (see waitForHost).");
    };
    track = (session, off) => void session.#offs.push(off);
  }

  private constructor(doc: Y.Doc, link: SessionLink, name: string, signal?: AbortSignal) {
    this.#doc = doc;
    this.#link = link;
    this.#name = name;
    this.#lastMembers = this.#memberKey();
    link.onStatus(() => {
      if (this.#left) return;
      const status = this.#status();
      for (const fn of this.#statusFns) fn(status);
      const key = this.#memberKey();
      if (key !== this.#lastMembers) {
        this.#lastMembers = key;
        for (const fn of this.#memberFns) fn();
      }
    });
    if (signal?.aborted) void this.leave();
    else signal?.addEventListener("abort", () => void this.leave(), { once: true });
  }

  #memberKey(): string {
    return this.members()
      .map((m) => `${String(m.pubkey)}|${m.name}|${m.role}|${m.unproven}`)
      .join(",");
  }

  #status(): SessionStatus {
    return {
      state: this.state,
      hostName: this.hostName,
      hostProblem: this.#link.status().hostProblem ?? "",
      memberCount: this.members().length,
    };
  }

  #value<T extends SharedMap | SharedList | SharedText>(key: string, make: () => T): T {
    let value = this.#values.get(key);
    if (!value) this.#values.set(key, (value = make()));
    return value as T;
  }

  /** "host" when this program started the session, "peer" when it joined one. */
  get role(): string {
    return this.#link.role;
  }

  /** The invite that joins this session: pass it on to the people you want in. */
  get invite(): string {
    return this.#link.invite;
  }

  /** The session's name as its host gave it ("" for none, or while a peer has not heard). */
  get name(): string {
    return this.#link.role === "host" ? this.#name : this.#link.status().hostDocName;
  }

  /** "connecting" (a peer waiting for the host and its values), "connected", "disconnected" (the host left) or "left". */
  get state(): string {
    return this.#left ? "left" : this.#link.status().state;
  }

  /** The host's screen name, once they have proved who they are ("" before). */
  get hostName(): string {
    return this.#link.status().hostName;
  }

  /** Whether this program may change the session's values now (the host always; a peer while connected). */
  get canEdit(): boolean {
    return !this.#left && (this.#link.role === "host" || this.state === "connected");
  }

  /** Who is in the session, the user first. */
  members(): SessionMember[] {
    return this.#link.status().participants.map((p) => ({
      name: p.name,
      pubkey: p.pubkey ?? null,
      role: p.role,
      isSelf: p.isSelf,
      unproven: p.unproven ?? "",
    }));
  }

  /** Waits until the host and the shared values are there (true) or the session gave up on them (false). The host is there at once. */
  waitForHost(): Promise<boolean> {
    if (this.#left) return Promise.resolve(false);
    if (this.state === "connected") return Promise.resolve(true);
    if (this.state === "disconnected") return Promise.resolve(false);
    return new Promise((resolve) => {
      const fn = (status: SessionStatus) => {
        if (status.state === "connecting") return;
        this.#statusFns.splice(this.#statusFns.indexOf(fn) >>> 0, 1);
        resolve(status.state === "connected");
      };
      this.#statusFns.push(fn);
      this.#offs.push(() => {
        resolve(false);
      });
    });
  }

  /** The shared map called `name` (the same one for everyone in the session, made on first use). */
  map(name: string): SharedMap {
    return this.#value("m:" + name, () => makeMap(this, this.#doc.getMap<JsonValue>("m:" + name)));
  }

  /** The shared list called `name` (the same one for everyone in the session, made on first use). */
  list(name: string): SharedList {
    return this.#value("l:" + name, () =>
      makeList(this, this.#doc.getArray<JsonValue>("l:" + name)),
    );
  }

  /** The shared text called `name` (the same one for everyone in the session, made on first use). */
  text(name: string): SharedText {
    return this.#value("t:" + name, () => makeText(this, this.#doc.getText("t:" + name)));
  }

  /**
   * Shows the session's invite window, attached to the program's window:
   * who is here, a button that copies the invite link, and Stop (the host)
   * or Leave (a peer), which leaves the session. It follows the session as
   * people come and go, and goes when the session is left.
   *
   * @example
   * ```ts
   * import { host } from "../../sdk/net/yorelink.ts";
   * const session = await host({ name: "Board" });
   * await session.showInvite(window);
   * ```
   */
  async showInvite(owner: Window | null = null): Promise<void> {
    if (this.#left) return;
    const sheet = await (this.#invite ??= this.#makeInvite(owner));
    if (!this.#hasLeft()) await sheet.open();
  }

  /** Hides the invite window (it comes back with showInvite). */
  async hideInvite(): Promise<void> {
    (await this.#invite)?.hide();
  }

  /** Whether the invite window is showing. */
  get inviteShowing(): boolean {
    return this.#inviteShown;
  }

  #inviteShown = false;

  #hasLeft(): boolean {
    return this.#left;
  }

  async #makeInvite(owner: Window | null): Promise<ShareInfo> {
    const { makeShareInfo } = await import("./yorelink/share.ts");
    const made = makeShareInfo({
      app: owner?.app() ?? "yorelink",
      role: this.#link.role === "host" ? "host" : "peer",
      link: this.invite,
      ...(owner ? { parentWin: owner } : {}),
      onStop: () => void this.leave(),
    });
    const sheet: ShareInfo = {
      ...made,
      open: async () => {
        await made.open();
        this.#inviteShown = made.isOpen;
      },
      toggle: async () => {
        await made.toggle();
        this.#inviteShown = made.isOpen;
      },
      hide: () => {
        made.hide();
        this.#inviteShown = false;
      },
      get isOpen() {
        return made.isOpen;
      },
    };
    const update = () => {
      made.update({
        participants: this.#link.status().participants,
        ...this.#status(),
      });
    };
    this.#statusFns.push(update);
    this.#memberFns.push(update);
    update();
    return sheet;
  }

  /** Leaves the session: its values stop changing here, and the others see you go. */
  async leave(): Promise<void> {
    if (this.#left) return;
    this.#left = true;
    void this.#invite?.then((sheet) => {
      sheet.close();
    });
    this.#inviteShown = false;
    for (const off of this.#offs.splice(0)) off();
    const status = this.#status();
    for (const fn of this.#statusFns.splice(0)) fn(status);
    this.#memberFns.length = 0;
    await this.#link.leave();
    this.#doc.destroy();
  }

  /** The session's state changed (a peer connected, the host left, the session was left). */
  onStatusChange(handler: (status: SessionStatus) => void): void {
    this.#statusFns.push(handler);
  }

  /** Someone came into the session or left it. */
  onMembersChange(handler: () => void): void {
    this.#memberFns.push(handler);
  }
}

async function connect(
  role: "host" | "peer",
  secret: string,
  hostPubkey: string | null,
  name: string,
  signal: AbortSignal | undefined,
  scheme: string,
): Promise<Session> {
  const doc = new Y.Doc();
  const awareness = new awarenessProtocol.Awareness(doc);
  let latest: LinkStatus = {
    state: role === "host" ? "connected" : "connecting",
    hostName: "",
    hostDocName: "",
    participants: [],
  };
  const fns: ((status: LinkStatus) => void)[] = [];
  const transport = await joinSession({
    roomId: await roomIdForSecret(secret),
    password: secret,
    appId: SESSION_APP,
    role,
    docName: name,
    ...(hostPubkey ? { expectHostPubkey: hostPubkey } : {}),
    ydoc: doc,
    awareness,
    hooks: {
      onStatusChange: (status) => {
        latest = status;
        for (const fn of fns) fn(status);
      },
      onTeardown: () => {
        if (latest.state === "disconnected") return;
        latest = { ...latest, state: "disconnected" };
        for (const fn of fns) fn(latest);
      },
    },
  });
  const pubkey =
    hostPubkey ??
    identityWorkerTransport()?.currentIdentity()?.pubkey ??
    currentKeys()?.signingPubkey ??
    "";
  const link: SessionLink = {
    role,
    invite: buildJoinUrl({ scheme, secret, hostPubkey: pubkey }),
    status: () => latest,
    onStatus: (fn) => void fns.push(fn),
    leave: () => transport.leave(),
  };
  if (!sessionMaker.make) throw new Error("YoreLink session constructor is not registered");
  return sessionMaker.make(doc, link, name, signal);
}

/**
 * Starts a session this program hosts, coming online first; share its `invite` with the people you want in.
 *
 * A program is asked once whether it may share as the user.
 */
export async function host(options: HostOptions = {}): Promise<Session> {
  await checkProgramMay(options.program, "yorelink");
  const scheme = inviteScheme(options.scheme);
  return connect("host", randomSecret(), null, options.name ?? "", options.signal, scheme);
}

/**
 * Joins the session `invite` opens, coming online first; it may edit once `waitForHost` says the host is there.
 *
 * A program is asked once whether it may share as the user.
 */
export async function join(invite: string, options: SessionJoinOptions = {}): Promise<Session> {
  const scheme = inviteScheme(options.scheme);
  let params: { secret: string; hostPubkey: string } | null = null;
  try {
    const url = new URL(invite.trim());
    const protocol = url.protocol.slice(0, -1).toLowerCase();
    if (protocol === INVITE_SCHEME || protocol === scheme) params = parseJoinParams(url);
  } catch {
    params = null;
  }
  if (!params) throw new Error("YoreLink.join: that is not a YoreLink invite.");
  await checkProgramMay(options.program, "yorelink");
  return connect("peer", params.secret, params.hostPubkey, "", options.signal, scheme);
}

/** An invite scheme as given, checked; "yorelink" when none. */
function inviteScheme(scheme: string | undefined): string {
  if (!scheme) return INVITE_SCHEME;
  const lower = scheme.toLowerCase();
  if (!/^[a-z][a-z0-9+.-]*$/.test(lower))
    throw new Error(`YoreLink: "${scheme}" is not a URL scheme.`);
  return lower;
}
