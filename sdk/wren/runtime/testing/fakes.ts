import { z } from "../../../../vendor/zod/zod.mjs";
import { defined } from "../../invariants.ts";
import { itemAt } from "../../../std/array.ts";
// The desktop services a headless Wren program talks to, as fakes: files,
// dialogs, the clipboard, timers on a simulated clock, Http, audio, the
// printer, identity and the network/mail/chat/session/shelf/sharing hubs.
// Lifted out of test-run.ts so the test runner and the form tests share them.
// Nothing here knows about forms or the VM: the HOST that runs the program
// owns firing a due timer (`timers.attach`), because a timer's block runs in
// the form whose code made it.

import { promiseFrom } from "../../../std/promise.ts";
import {
  constructorsOf,
  implement,
  instanceOf,
  stub,
  type Instance,
} from "../../bindings/define.ts";
import type { ServiceBinding } from "../../bindings/define.ts";
import type { RunPause } from "../runtime.ts";
import { ProgramFailure } from "./program-failure.ts";
import { Files } from "../../generated/system/files/Files.ts";
import { createTestNetwork } from "../test-sockets.ts";
import { FileWatch } from "../../generated/system/files/FileWatch.ts";
import { Clipboard } from "../../generated/system/clipboard/Clipboard.ts";
import { Dialog } from "../../generated/system/dialog/Dialog.ts";
import { ProgressDialog } from "../../generated/system/dialog/ProgressDialog.ts";
import { Date as DateDesc } from "../../generated/std/time/Date.ts";
import { Timers } from "../../generated/std/timers/Timers.ts";
import { Timer } from "../../generated/std/timers/Timer.ts";
import { Printer } from "../../generated/gui/printer/Printer.ts";
import { wrapPrintDocument } from "../../generated/gui/printer/host.ts";
import { Audio } from "../../generated/system/audio/Audio.ts";
import { Identity } from "../../generated/system/identity/Identity.ts";
import { Apps as AppsDesc } from "../../generated/system/scripting/apps/Apps.ts";
import { Http } from "../../generated/net/http/Http.ts";
import { HttpResponse } from "../../generated/net/http/HttpResponse.ts";
import type { PrintLine } from "../../../gui/printer.ts";
import { createTestRoomHub, type TestRoomHub } from "../test-rooms.ts";
import { createTestMailbox, type TestMailbox } from "../test-mail.ts";
import { createTestMicroblog, prepareTestMedia, type TestMicroblog } from "../test-microblog.ts";
import { createTestNostrNetwork, type TestNostr } from "../test-nostr.ts";
import { createTestChatHub, type TestChatHub } from "../test-chat.ts";
import { createTestSessionHub, type TestSessionHub } from "../test-session.ts";
import { createTestShelf, type TestShelf } from "../test-shelf.ts";
import { createTestSharing, type TestSharing } from "../test-sharing.ts";
import { createTestContacts } from "../test-contacts.ts";
import { createTestArchives, type TestArchives } from "../test-archives.ts";
import { createTestCalendar } from "../test-calendar.ts";
import { createTestTime } from "../test-time.ts";
import type { TimeReader } from "../../../system/time-format/internal/clock-text.ts";
import { createTestNews, type TestNews } from "../test-news.ts";
import {
  cleanContactCard,
  EMPTY_CONTACT_CARD,
  type ContactCard,
} from "../../../system/identity/internal/contact-card.ts";
import type { FakeSet } from "../../../system/testing/internal/host.ts";
import { provideNetFakes, type NetFakeSet } from "../../../net/testing/internal/host.ts";
import { fakePubkey } from "../test-delivery.ts";
import { createStandIns } from "./stand-ins.ts";
import { createDocumentHost } from "./document-host.ts";
import {
  vfsAppDataFolder,
  vfsFolder,
  vfsFolders,
} from "../../../system/files/internal/vfs-folders.ts";

/** A document Printer.print sent: its pages and the options it gave. */
export interface PrintedDocument {
  readonly pages: readonly (readonly PrintLine[])[];
  readonly orientation?: "portrait" | "landscape";
  readonly margin?: "normal" | "narrow" | "none";
}

/** One moment's local date and time, as the Date value's fields. */
function localFields(ms: number) {
  const d = new Date(ms);
  return {
    year: d.getFullYear(),
    month: d.getMonth() + 1,
    day: d.getDate(),
    weekday: d.getDay(),
    hour: d.getHours(),
    minute: d.getMinutes(),
    second: d.getSeconds(),
    millisecond: d.getMilliseconds(),
    epoch: d.getTime(),
  };
}

/** The seed a test's unseeded `Random.new()`s follow until Fake.random.seed
 *  changes it, so every test draws the same numbers every run. */
export const DEFAULT_RANDOM_SEED = 1;

/** The instant the program's clock starts at: 10:08:30 local on 2003-09-23. */
const startInstant = () => new Date(2003, 8, 23, 10, 8, 30).getTime();

export interface FakeClock {
  /** Epoch ms the program's Date reads; fixed at 2003-09-23 10:08:30 local by default (test-run's instant). */
  now(): number;
  /** Set the instant; every live timer then counts its interval from it (no catching up). */
  set(epochMs: number): void;
  /** Move time on: timers due by then fire in due order (an `every` re-arms,
   *  an `after` runs once). A block that fails rejects it with
   *  `advance <ms> failed: <the program's error>`, the clock left at that
   *  timer's instant. */
  advance(ms: number): Promise<void>;
}

export interface FakeDialogs {
  /** Queue an answer. Answers are taken IN ORDER: the next dialog that returns a
   *  choice (confirm, prompt, show, pickColor, pickFont, openFile, openFolder,
   *  saveFile) takes the head of the queue when its message contains the
   *  head's `match` ("" matches any); a head whose `match` does not fit the dialog shown is a
   *  test bug and fails the test: `expected a dialog matching "<match>" but
   *  "<message>" was shown`. `alert` returns nothing, so it only records its
   *  message in `shown` and never takes an answer. */
  answer(match: string, choice: string | boolean | null): void;
  /** Every message shown, in order ("? message" for a prompt). */
  shown(): readonly string[];
  /** An unanswered dialog fails the test (true: the default in the runner) or returns its default (test-run's model). */
  strict: boolean;
  /** The entry point the Dialog stubs call for a dialog that returns a choice. */
  take<T>(message: string, fallback: T): T;
  /** Note a message that was shown without asking for an answer (`alert`). */
  record(message: string): void;
}

/** What an HTTP reply carries; the Http stub wraps it in an HttpResponse. */
export interface FakeHttpReply {
  readonly status: number;
  readonly statusText: string;
  readonly body: string;
}

export interface FakeHttp {
  /** Stub what `url` answers. */
  respond(url: string, body: string, status?: number): void;
  /** Every URL asked for, in order (refused ones included). */
  requests(): readonly string[];
  /** An unstubbed URL fails the test (true: the default in the runner) or is a 404. */
  strict: boolean;
  /** The entry point the Http stubs call. */
  reply(url: string): FakeHttpReply;
}

/** The kinds of file call a test can step into (`Fake.files.onNext`). */
export type FileOperation = "read" | "write" | "remove" | "uniqueName" | "list";

export interface FakeFilesApi {
  /** Run `run` while the program's next `operation` call is in flight. */
  onNext(operation: FileOperation, run: () => void): void;
  /** Make the program's next `operation` call fail with `message`. */
  failNext(operation: FileOperation, message: string): void;
  read(path: string): string | null;
  /** Put a file there (its type is its extension); no watch hears it. */
  write(path: string, text: string, type?: string): void;
  /** Make a folder there. */
  mkdir(path: string): void;
  /** Remove a private file and its listing metadata. */
  remove(path: string): void;
  exists(path: string): boolean;
  /** What is at `path`: "folder", a file's type (its extension, or what
   *  `Files.write` gave), or null when nothing is. */
  type(path: string): string | null;
  /** The paths directly inside `folder`, sorted. */
  list(folder: string): readonly string[];
  /** Another program wrote `path`: every Files.watch over its folder hears a write. */
  notify(path: string): Promise<void>;
  readonly map: Map<string, string>;
}

/** One timer a program made (Timers.every / after, or a form's Timer component). */
export interface FakeTimer {
  readonly id: number;
  readonly kind: "every" | "after" | "timer";
  ms: number;
  enabled: boolean;
  live: boolean;
  /** The simulated instant it next fires at. */
  due: number;
  /** The form whose code made it. */
  readonly formId: string | null;
  readonly fn: ((args: Record<string, never>) => void) | null;
  readonly ticks: ((args: Record<string, unknown>) => void)[];
  instance?: Instance<typeof Timer>;
}

/** What runs a program's timers: the host that attaches it. */
export interface FakeTimerHost {
  /** The form whose code runs now: a timer made now belongs to it. */
  currentForm(): string | null;
  /** Run one firing of `timer` (its block, its Tick handlers) and settle
   *  what it started: its result (nonzero when a block it ran failed) and
   *  the program's error text for it. */
  fire(timer: FakeTimer): Promise<FakeTimerFiring>;
  /** Settle what a fake started in the program (a Mail.watch block, a
   *  Sharing change's): how it went, as `fire` reports a timer's. */
  settled(): Promise<FakeTimerFiring>;
  /** Whether the program waits in a host call: not while it runs a block
   *  that came due during the wait. */
  parked?(): boolean;
}

/** How one firing of a timer went. */
export interface FakeTimerFiring {
  /** 0, or the nonzero result of a block that failed. */
  readonly result: number;
  /** The program's error messages for a failed firing ("" when it ran clean). */
  readonly error: string;
  /** Debugged: the stop the program's error was shown at (ProgramFailure). */
  readonly stop?: RunPause | null;
}

/** What a program host gives the fakes' terminal while its Main.run() is
 *  attached to it (a terminal project under the test runner). */
export interface FakeTerminalHost {
  /** Answer the program's waiting Terminal.readLine with `line` (null: the
   *  end of input), then resolve once it next waits for input or has ended.
   *  Rejects when the program is not waiting. */
  input(line: string | null): Promise<void>;
  /** The program is parked in Terminal.readLine. */
  waiting(): boolean;
  /** Its Main.run() has returned or failed (or the program was ended). */
  ended(): boolean;
  /** 0 when Main.run() returned, 1 when it failed; null while it runs. */
  exitCode(): number | null;
  /** The program's error when it failed (exit code 1), else null. */
  error(): string | null;
}

/** The terminal a terminal program's test attaches it to: what `Fake.terminal`
 *  reads and arranges, and what the program host writes and attaches. */
export interface FakeTerminalApi {
  args(): readonly string[];
  /** The command-line arguments the next program reads (Terminal.args());
   *  refused while a program is attached and running. */
  setArgs(args: readonly string[]): void;
  /** Everything the program wrote (Terminal.write and System.print), in order. */
  output(): string;
  /** Type one line into the waiting program; resolves once it next waits or has ended. */
  type(line: string): Promise<void>;
  /** End the input (readLine answers null from now on); resolves once the
   *  program reads again (a null) or has ended. */
  close(): Promise<void>;
  waiting(): boolean;
  ended(): boolean;
  exitCode(): number | null;
  error(): string | null;
  /** A program host's Main.run() is attached from now on: the output starts empty. */
  attach(host: FakeTerminalHost): void;
  /** The attached program wrote `text`. */
  write(text: string): void;
}

export interface FakeTimerTable {
  make(
    kind: FakeTimer["kind"],
    ms: number,
    fn: FakeTimer["fn"],
    enabled?: boolean,
  ): Instance<typeof Timer>;
  /** The live timers, in the order made. */
  list(): readonly FakeTimer[];
  /** One firing of timer `id`, as its timeout would; throws when it is not armed. */
  tick(id: number): Promise<number>;
  /** `host` runs the timers made while it is the latest attached. */
  attach(host: FakeTimerHost): void;
  /** `host` is going away: its timers go with it. */
  detach(host: FakeTimerHost): void;
}

export interface FakeOptions {
  /** What the dialogs that return a choice answer, in order (each is `answer("", v)`). */
  readonly answers?: readonly unknown[];
  /** The files Files.* sees, by path; mutated by the program's writes. */
  readonly files?: Map<string, string>;
  /** What Http.fetch finds, by URL. */
  readonly web?: ReadonlyMap<string, string>;
  readonly network?: { readonly hub: TestRoomHub; readonly peer: string };
  readonly screenName?: string;
  /** How the program's user reads the time (default: in English, with the
   *  hours that has). What the program chooses stays with these fakes. */
  readonly timeReader?: TimeReader;
  readonly mailbox?: TestMailbox;
  readonly chat?: TestChatHub;
  readonly sessions?: TestSessionHub;
  readonly shelf?: TestShelf;
  readonly sharing?: TestSharing;
  /** What `Apps.tell(app, verb, args)` answers; throw to fail the call. */
  readonly apps?: (app: string, verb: string, args: unknown) => unknown;
  /** An unanswered dialog fails the test (default true). */
  readonly strictDialogs?: boolean;
  /** An unstubbed URL fails the test (default true; false: a 404). */
  readonly strictHttp?: boolean;
  /** Stand in for the page's own preferences, tray, notifications, desktop
   *  geometry and network settings (stand-ins.ts), so a sandboxed run
   *  (`refuseUnfaked: "desktop"`) finds an empty, private version of each
   *  instead of the desktop's. Off: those services are the real ones. */
  readonly standIns?: boolean;
}

/** The fakes behind YoreNet's rooms, Mail, Nostr, Chat, YoreLink, Packages
 *  and Sync, Sharing, YoreNews, the microblog and Archive. */
export interface FakeHubs {
  readonly network: TestRoomHub;
  readonly mailbox: TestMailbox;
  readonly nostr: TestNostr;
  readonly chat: TestChatHub;
  readonly sessions: TestSessionHub;
  readonly shelf: TestShelf;
  readonly sharing: TestSharing;
  /** YoreNews: the program's reader and the desktops FakeNet.news brings in. */
  readonly news: TestNews;
  /** The microblog: the program's reader and the people FakeNet.microblog plays. */
  readonly microblog: TestMicroblog;
  readonly archives: TestArchives;
}

/** What `Fake.*` in a Wren test reads (FakeSet), and what the runner and
 *  the program host use besides. */
export interface Fakes extends FakeSet {
  readonly bindings: readonly ServiceBinding[];
  /** The test's in-memory virtual network: its Socket binding is one of
   *  `bindings` (a harness that binds Socket itself binds this one, so
   *  FakeNet.sockets and the program share one network). */
  readonly sockets: ReturnType<typeof createTestNetwork>;
  readonly files: FakeFilesApi;
  readonly documents: ReturnType<typeof createDocumentHost>;
  readonly dialogs: FakeDialogs;
  readonly http: FakeHttp;
  readonly clock: FakeClock;
  readonly clipboard: { text: string };
  readonly random: { seed(): number; set(seed: number): void };
  /** `now` is the audio clock Audio.now reads (seconds). */
  readonly audio: { played(): readonly Record<string, unknown>[]; now: number };
  readonly printer: { pages(): readonly PrintedDocument[] };
  readonly timers: FakeTimerTable;
  readonly terminal: FakeTerminalApi;
  /** The networked services' fakes the bindings run on: the caller's when
   *  given (FakeOptions), else made here. */
  readonly hubs: FakeHubs;
  /** What `FakeNet.*` drives: other peers, chat users and session members
   *  on the hubs above, each action settled like `mail.receive`. */
  readonly net: NetFakeSet;
  /** Deliver what the room, chat and session hubs have set off (a program
   *  host does after each settle): true when something was. */
  drainNetwork(): Promise<boolean>;
  /** How many deliveries the room, chat and session hubs ever queued. */
  networkDeliveries(): number;
  /** Fresh state, same bindings (between tests). The network, mail, Nostr,
   *  chat, session, shelf and sharing fakes made here are emptied too; one
   *  the caller passed in is the caller's and is left alone. */
  reset(): void;
}

const STATUS_TEXT: Record<number, string> = { 200: "OK", 404: "Not Found" };

/** How many rounds of network delivery a settle waits for before it gives
 *  up: a program that keeps talking to itself through a hub never settles. */
export const SETTLE_ROUNDS = 16;

/** How long a fake waits for the program to run a block it was sent. */
const HEARD_LIMIT_MS = 1000;

/** A settle that gave up after SETTLE_ROUNDS rounds; the caller names itself. */
export class NotSettledError extends Error {}

/** The error a settle that never quietened throws. */
export function notSettled(): NotSettledError {
  return new NotSettledError(
    `did not settle: still delivering after ${String(SETTLE_ROUNDS)} rounds`,
  );
}

/** Build the fakes. Every state object is created once and emptied in place
 *  by `reset()`, so a host that holds `fakes.clipboard` keeps a live view. */
export function createFakes(opts: FakeOptions = {}): Fakes {
  const card: { pubkey: string; screenName: string; profile: string; card: ContactCard } = {
    pubkey: "ab".repeat(32),
    screenName: opts.screenName ?? "Ada",
    profile: "",
    card: EMPTY_CONTACT_CARD,
  };

  // ── The networked services ───────────────────────────────────────────────
  // Kept, so a test can drive them and `reset` can empty them: the ones made
  // here are this object's, a caller's are the caller's.
  const owned: { reset(): void }[] = [];
  const own = <T extends { reset(): void }>(given: T | undefined, make: () => T): T => {
    if (given) return given;
    const made = make();
    owned.push(made);
    return made;
  };
  const network = own(opts.network?.hub, createTestRoomHub);
  const mailbox = own(opts.mailbox, () => createTestMailbox(card));
  const nostr = own(undefined, () => createTestNostrNetwork(card.pubkey));
  const chat = own(opts.chat, createTestChatHub);
  const sessions = own(opts.sessions, createTestSessionHub);
  const shelf = own(opts.shelf, createTestShelf);
  const sharing = own(opts.sharing, () => createTestSharing());
  const contacts = own(undefined, () => createTestContacts(() => nowMs));
  const time = own(undefined, () => createTestTime(opts.timeReader));
  // The program's calendar, in memory (the real one is files in the Library).
  const calendar = own(undefined, () =>
    createTestCalendar(() => nowMs, { pubkey: card.pubkey, name: card.screenName }, time.text),
  );
  const news = own(undefined, () =>
    createTestNews({
      screenName: card.screenName,
      now: () => nowMs,
      http: (url) => http.reply(url),
    }),
  );
  const microblog = own(undefined, () =>
    createTestMicroblog({
      user: { pubkey: card.pubkey, screenName: card.screenName },
      nostr,
      now: () => nowMs,
      // A file in a test is text; its name says what it stands for.
      prepare: async (path) => {
        const text = files.get(path);
        if (text === undefined) throw new Error(`There is no file at ${path}.`);
        return prepareTestMedia(text, path);
      },
    }),
  );
  /** Deliver everything the room, chat and session hubs have set off: true
   *  when something was. */
  const drainNetwork = async () => {
    const delivered = (
      await Promise.all([
        network.drain(),
        chat.drain(),
        sessions.drain(),
        news.drain(),
        microblog.drain(),
      ])
    ).some(Boolean);
    return delivered;
  };
  const networkDeliveries = () => network.deliveries() + chat.deliveries() + sessions.deliveries();
  /** Which test the handles FakeNet hands out belong to (reset moves it on). */
  let generation = 0;

  // ── Clock and timers ─────────────────────────────────────────────────────
  let nowMs = startInstant();
  let timerSerial = 0;
  const timerList: FakeTimer[] = [];
  const timerHosts: FakeTimerHost[] = [];
  const hostOf = new WeakMap<FakeTimer, FakeTimerHost | null>();
  /** A timer with no host attached just runs its blocks. */
  const bareHost: FakeTimerHost = {
    currentForm: () => null,
    fire: (t) => {
      return promiseFrom(() => {
        t.fn?.({});
        for (const fire of t.ticks) fire({ e: { source: t.instance } });
        return { result: 0, error: "" };
      });
    },
    settled: () => promiseFrom(() => ({ result: 0, error: "" })),
  };
  const fireVia = (t: FakeTimer) => (hostOf.get(t) ?? bareHost).fire(t);

  const timers: FakeTimerTable = {
    make(kind, ms, fn, enabled = true) {
      const host = itemAt(timerHosts, timerHosts.length - 1) ?? null;
      const t: FakeTimer = {
        id: ++timerSerial,
        kind,
        ms,
        enabled,
        live: true,
        // Never at the instant it was made: a 0 ms timer that re-arms itself
        // must not hold `advance` at one moment forever.
        due: nowMs + Math.max(ms, 1),
        formId: host?.currentForm() ?? null,
        fn,
        ticks: [],
      };
      hostOf.set(t, host);
      timerList.push(t);
      t.instance = instanceOf(Timer, {
        props: {
          interval: { get: () => t.ms, set: (v: number) => void (t.ms = v) },
          enabled: {
            get: () => t.enabled && t.live,
            set: (v: boolean) => {
              // Enabled again: it counts its interval from now, as a
              // re-armed timer does (no catching up on the time it was off).
              if (v && !t.enabled) t.due = nowMs + Math.max(t.ms, 1);
              t.enabled = v;
            },
          },
        },
        methods: { cancel: () => void (t.live = false) },
        events: {
          Tick: (fire: (args: Record<string, unknown>) => void) => {
            t.ticks.push(fire);
          },
        },
      });
      return t.instance;
    },
    list: () => timerList.filter((t) => t.live),
    async tick(id) {
      const t = timerList.find((x) => x.id === id);
      if (!t || !t.live || !t.enabled) throw new Error(`timer ${String(id)} is not armed`);
      if (t.kind === "after") t.live = false;
      return (await fireVia(t)).result;
    },
    attach: (host) => void timerHosts.push(host),
    detach(host) {
      const at = timerHosts.indexOf(host);
      if (at >= 0) timerHosts.splice(at, 1);
      for (let i = timerList.length - 1; i >= 0; i--)
        if (hostOf.get(defined(timerList[i], "required timerList[i]")) === host)
          timerList.splice(i, 1);
    },
  };

  /** After a fake told the program something (a letter, a share): wait
   *  until every attached program has handled it, and fail as `advance`
   *  does when its code failed. */
  const settle = async (what: string) => {
    for (const host of timerHosts.slice()) {
      let firing: FakeTimerFiring;
      try {
        firing = await host.settled();
      } catch (e) {
        if (e instanceof NotSettledError) throw new Error(`${what} ${e.message}`);
        throw e;
      }
      const { result, error } = firing;
      if (result !== 0) throw new Error(`${what} failed: ${error || `result ${String(result)}`}`);
    }
  };

  const clock: FakeClock = {
    now: () => nowMs,
    set(epochMs) {
      nowMs = epochMs;
      // Every live timer counts its interval from the new now, as re-enabling
      // one does: setting the date a year on must not fire an `every` once
      // per interval of that year at the next advance.
      for (const t of timerList) if (t.live) t.due = nowMs + Math.max(t.ms, 1);
    },
    async advance(ms) {
      const end = nowMs + ms;
      for (;;) {
        let next: FakeTimer | undefined;
        for (const t of timerList)
          if (t.live && t.enabled && t.due <= end && (!next || t.due < next.due)) next = t;
        if (!next) break;
        nowMs = Math.max(nowMs, next.due);
        if (next.kind === "after") next.live = false;
        else next.due += Math.max(next.ms, 1);
        // A block that fails fails the advance, with the program's error:
        // the same whether a form's advance or Fake.clock's moved the time.
        const { result, error, stop } = await fireVia(next);
        if (result !== 0)
          throw new ProgramFailure(
            `advance ${String(ms)} failed: ${error || `result ${String(result)}`}`,
            stop ?? null,
          );
      }
      nowMs = end;
    },
  };

  // ── Dialogs ──────────────────────────────────────────────────────────────
  const shown: string[] = [];
  const queue: { match: string; choice: string | boolean | null }[] = [];
  const dialogs: FakeDialogs = {
    strict: opts.strictDialogs ?? true,
    answer: (match, choice) => void queue.push({ match, choice }),
    shown: () => shown,
    record: (message) => void shown.push(message),
    take: (message, fallback) => ask(message, fallback, message),
  };
  /** A dialog that returns a choice; `shownAs` null: it leaves no message. */
  function ask<T>(message: string, fallback: T, shownAs: string | null): T {
    if (shownAs !== null) shown.push(shownAs);
    const head = itemAt(queue, 0);
    if (head) {
      if (!message.includes(head.match))
        throw new Error(`expected a dialog matching "${head.match}" but "${message}" was shown`);
      queue.shift();
      return head.choice as T;
    }
    if (dialogs.strict) throw new Error(`no answer was queued for the dialog "${message}"`);
    return fallback;
  }
  const seedAnswers = [...(opts.answers ?? [])];
  const seedDialogs = () => {
    for (const a of seedAnswers) queue.push({ match: "", choice: a as string | boolean | null });
  };
  seedDialogs();

  // ── Http ─────────────────────────────────────────────────────────────────
  const seedWeb = new Map(opts.web ?? []);
  const stubs = new Map<string, FakeHttpReply>();
  const requested: string[] = [];
  const seedHttp = () => {
    for (const [url, body] of seedWeb) stubs.set(url, { status: 200, statusText: "OK", body });
  };
  seedHttp();
  const http: FakeHttp = {
    strict: opts.strictHttp ?? true,
    respond: (url, body, status = 200) =>
      void stubs.set(url, { status, statusText: STATUS_TEXT[status] ?? String(status), body }),
    requests: () => requested,
    reply(url) {
      requested.push(url);
      const found = stubs.get(url);
      if (found) return found;
      if (http.strict) throw new Error(`no response was stubbed for ${url}`);
      return { status: 404, statusText: "Not Found", body: "Not found" };
    },
  };
  const httpResponse = (url: string) => {
    const r = http.reply(url);
    const ok = r.status >= 200 && r.status < 300;
    return implement(HttpResponse, {
      props: {
        status: { get: () => r.status },
        statusText: { get: () => r.statusText },
        ok: { get: () => ok },
        url: { get: () => url },
        redirected: { get: () => false },
      },
      methods: {
        header: () => null,
        headerNames: () => [],
        text: () => r.body,
        json: () => z.json().parse(JSON.parse(r.body)),
        bytes: () => new TextEncoder().encode(r.body),
      },
    });
  };

  // ── Files ────────────────────────────────────────────────────────────────
  const files = opts.files ?? new Map<string, string>();
  const seedFiles = new Map(files);
  const typeOfPath = (p: string) => /\.([a-z0-9]+)$/i.exec(p)?.[1] ?? "txt";
  /** Each path's file type (a folder's "folder"). */
  const fileTypes = new Map<string, string>();
  const seedFileTypes = () => {
    fileTypes.clear();
    // A seeded file's type is its extension (`Groceries.sticky` is a sticky).
    for (const p of files.keys()) fileTypes.set(p, typeOfPath(p));
  };
  seedFileTypes();
  /** Files.watch blocks: fired by `notify` (an outside write). */
  const watches: {
    prefix: string;
    fn: (args: { change: { path: string } }) => void;
    active: boolean;
  }[] = [];
  const folderOf = (p: string) => p.slice(0, p.lastIndexOf("/"));
  const nameOf = (p: string) => p.slice(p.lastIndexOf("/") + 1);
  const filesApi: FakeFilesApi = {
    onNext: (operation, run) => {
      fileHooks.set(operation, [...(fileHooks.get(operation) ?? []), { run }]);
    },
    failNext: (operation, message) => {
      fileHooks.set(operation, [...(fileHooks.get(operation) ?? []), { fail: message }]);
    },
    map: files,
    read: (path) => files.get(path) ?? null,
    write(path, text, type) {
      files.set(path, text);
      fileTypes.set(path, type ?? typeOfPath(path));
    },
    mkdir: (path) => void fileTypes.set(path, "folder"),
    remove(path) {
      files.delete(path);
      fileTypes.delete(path);
    },
    exists: (path) => files.has(path) || fileTypes.has(path),
    type: (path) => fileTypes.get(path) ?? (files.has(path) ? typeOfPath(path) : null),
    list: (folder) => [...fileTypes.keys()].filter((p) => folderOf(p) === folder).sort(),
    async notify(path) {
      const folder = folderOf(path) || "/";
      for (const w of watches.slice())
        if (w.active && (folder === w.prefix || folder.startsWith(`${w.prefix}/`))) {
          w.fn({ change: { path } });
          await Promise.resolve();
        }
    },
  };

  // ── The rest of the state ────────────────────────────────────────────────
  const clipboard = { text: "" };
  const tones: Record<string, unknown>[] = [];
  const audio = { now: 0, played: (): readonly Record<string, unknown>[] => tones };
  const printed: PrintedDocument[] = [];

  const standIns = createStandIns(opts.standIns === true);
  const documents = createDocumentHost({ files: filesApi, dialogs, timers, sessions, user: card });

  const sockets = createTestNetwork();
  // What a test arranged for the program's next file call of a kind
  // (Fake.files.onNext / failNext): a block to run while it is in flight,
  // or an error for it to fail with.
  const macrotask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
  const fileHooks = new Map<FileOperation, ({ run: () => void } | { fail: string })[]>();
  const fileGate = async (operation: FileOperation) => {
    const next = fileHooks.get(operation)?.shift();
    if (!next) return;
    if ("fail" in next) throw new Error(next.fail);
    // The calling VM is parked in this call now: a block of the test's
    // runs before the call answers (a nested file call of its own included).
    await macrotask();
    next.run();
    await macrotask();
  };
  /** What is at `path`, as the desktop would say: the named folders, and one
   *  above any file, are there without anyone having made them. */
  const typeAt = (path: string): string | null =>
    filesApi.type(path) ??
    (path === "/" ||
    vfsFolders().includes(path) ||
    [...fileTypes.keys()].some((p) => p.startsWith(`${path}/`))
      ? "folder"
      : null);
  /** base, or base with " (2)", " (3)"… before its extension. */
  const uniqueName = (parent: string, base: string): string => {
    const dot = base.lastIndexOf(".");
    const [stem, ext] = dot > 0 ? [base.slice(0, dot), base.slice(dot)] : [base, ""];
    let name = base;
    for (let n = 2; typeAt(`${parent}/${name}`) !== null; n++)
      name = `${stem} (${String(n)})${ext}`;
    return name;
  };
  /** Run `tell`, which sends a block into the program, and wait until the
   *  program that was waiting in a host call has run it and waits again. */
  const heard = async (tell: () => void) => {
    const waiting = timerHosts.filter((host) => host.parked?.());
    tell();
    await macrotask();
    // One that computes on is not waited for longer than this.
    const until = performance.now() + HEARD_LIMIT_MS;
    while (
      waiting.some((host) => timerHosts.includes(host) && !host.parked?.()) &&
      performance.now() < until
    )
      await new Promise((resolve) => setTimeout(resolve, 1));
  };
  const archives = own(undefined, () =>
    createTestArchives({
      files: filesApi,
      typeAt,
      uniqueName,
      gate: fileGate,
      report: heard,
      now: () => nowMs,
    }),
  );
  const bindings: ServiceBinding[] = [
    documents.binding,
    // The Files members samples use, typed against the descriptor.
    stub(Files, {
      stat: ({ path }) => documents.files.stat(path),
      statById: ({ id }) => documents.files.readById(id),
      pathFor: ({ id }) => documents.files.pathFor(id),
      readById: ({ id }) => {
        const entry = documents.files.readById(id);
        if (!entry) throw new Error(`ENOENT: ${id}`);
        return entry;
      },
      writeById: async ({ id, record }) => {
        await fileGate("write");
        return documents.files.writeById(id, record);
      },
      move: ({ srcPath, dstPath, opts }) =>
        documents.files.move(srcPath, dstPath, opts?.overwrite === true),
      remove: async ({ path }) => {
        await fileGate("remove");
        documents.files.remove(path);
      },
      // Deleting by id: nothing happens when the entry is already gone.
      removeById: async ({ id }) => {
        await fileGate("remove");
        const path = documents.files.pathFor(id);
        if (path !== null) documents.files.remove(path);
      },
      uniqueName: async ({ parent, base }) => {
        await fileGate("uniqueName");
        return uniqueName(parent, base);
      },
      moveToTrash: ({ path }) => documents.files.trash(path),
      exists: ({ path }) => filesApi.exists(path),
      // The fake files are laid out as the Yore VFS is, so its folder table
      // answers the named-folder questions.
      folder: ({ name }) => vfsFolder(name),
      appDataFolder: ({ id }) => vfsAppDataFolder(id),
      readText: async ({ path }) => {
        await fileGate("read");
        const body = files.get(path);
        if (body === undefined) throw new Error(`ENOENT: ${path}`);
        return body;
      },
      // A file's bytes, counted as the desktop counts them.
      size: async ({ path }) => {
        await fileGate("read");
        const body = files.get(path);
        if (body === undefined) throw new Error(`ENOENT: ${path}`);
        return new TextEncoder().encode(body).length;
      },
      // One read for them all, as the desktop's is one transaction.
      readTexts: async ({ paths }) => {
        await fileGate("read");
        return paths.map((path) => files.get(path) ?? null);
      },
      writeText: async ({ path, text }) => {
        await fileGate("write");
        files.set(path, text);
        fileTypes.set(path, "txt");
        return defined(documents.files.stat(path), "written file stat");
      },
      // A watch hears what `notify` (the test's "another program") reports
      // under its prefix; the run's own writes are not reported.
      watch: ({ prefix, fn }) => {
        const w = { prefix, fn, active: true };
        watches.push(w);
        return instanceOf(FileWatch, {
          props: { active: { get: () => w.active } },
          methods: { cancel: () => void (w.active = false) },
        });
      },
      // A record written whole (a made app's own file type), a folder, and a
      // folder's listing: what Sticky Notes uses.
      write: async ({ path, record }) => {
        await fileGate("write");
        const type = record.type ?? "file";
        files.set(path, typeof record.body === "string" ? record.body : "");
        fileTypes.set(path, type);
        return defined(documents.files.stat(path), "written file stat");
      },
      mkdir: ({ path }) => {
        filesApi.mkdir(path);
        return { path, id: `v_${path}`, type: "folder", name: nameOf(path) };
      },
      list: async ({ path }) =>
        (await fileGate("list"), filesApi.list(path)).map(
          (p) =>
            documents.files.stat(p) ?? {
              path: p,
              id: `v_${p}`,
              type: defined(fileTypes.get(p), "file type"),
              name: nameOf(p),
            },
        ),
    }),
    // The virtual network, in memory: a test listens (Socket.listen) and the
    // program connects to it, on any host; a port nothing listens on refuses.
    sockets.binding,
    stub(Clipboard, {
      read: () => clipboard.text,
      write: ({ text }) => void (clipboard.text = text),
    }),
    stub(Dialog, {
      alert: ({ message }) => {
        dialogs.record(message);
      },
      confirm: ({ message }) => ask<boolean>(message, true, message),
      prompt: ({ message }) => ask<string | null>(message, null, `? ${message}`),
      show: ({ message, opts }) => ask<string | null>(message, opts?.buttons?.[0] ?? "OK", message),
      pickColor: () => ask("the colour picker", null, null),
      pickFont: () => ask("the font picker", null, null),
      openFile: () => ask<string | null>("the open-file dialog", null, null),
      openFolder: () => ask<string | null>("the open-folder dialog", null, null),
      saveFile: () => ask<string | null>("the save-file dialog", null, null),
      // Nobody presses its Cancel: it shows, and closes when the work is done.
      progress: ({ options }) => {
        if (options?.message) dialogs.record(options.message);
        return instanceOf(ProgressDialog, {
          methods: { setMessage: () => {}, setProgress: () => {}, close: () => {} },
        });
      },
    }),
    stub(Timers, {
      every: ({ ms, fn }) => timers.make("every", ms, fn),
      after: ({ ms, fn }) => timers.make("after", ms, fn),
    }),
    constructorsOf(Timer, {
      new: ({ spec }) =>
        timers.make(spec.once ? "after" : "timer", spec.interval, null, spec.enabled ?? true),
    }),
    stub(AppsDesc, {
      tell: ({ id, verb, args }) => {
        if (!opts.apps) throw new Error(`UNKNOWN_APP: no ${id} in this test`);
        return (opts.apps(id, verb, args ?? null) ?? null) as never;
      },
    }),
    // The clock the test moves; it starts at a fixed instant.
    stub(DateDesc, {
      statics: {
        now: () => localFields(clock.now()),
        fromEpoch: ({ ms }) => localFields(ms),
      },
    }),
    // No speakers: tones are recorded against a clock the test moves.
    stub(Audio, {
      masterVolume: () => 1,
      isMuted: () => false,
      setMasterVolume: () => {},
      setMuted: () => {},
      beep: () => {},
      now: () => audio.now,
      tone: ({ options }) => void tones.push({ ...options }),
      spectrum: () => Array.from({ length: 64 }, (_, i) => (tones.length ? 255 - i * 4 : 0)),
      waveform: () => Array.from({ length: 2048 }, () => 128),
      play: () => {
        throw new Error("Audio.play: no sound files in a test run");
      },
      stream: () => {
        throw new Error("Audio.stream: no sound in a test run");
      },
      synth: () => {
        throw new Error("Audio.synth: no synthesizer in a test run");
      },
      soundFontUrl: () => "soundfonts/GeneralUser-GS.sf3",
    }),
    network.peer(opts.network?.peer ?? "me"),
    mailbox.binding,
    nostr.binding,
    chat.user({ pubkey: card.pubkey, screenName: card.screenName, unproven: "" }),
    sessions.user({ pubkey: card.pubkey, screenName: card.screenName }),
    ...shelf.bindings,
    sharing.binding,
    contacts.binding,
    archives.binding,
    calendar.binding,
    news.binding,
    microblog.binding,
    // The user, with a fixed key; signing is refused (no key in a test run).
    stub(Identity, {
      me: () => card,
      current: () => card,
      setScreenName: () => {},
      setProfile: () => {},
      // The user's My Card, kept for the test (Identity.me().card reads it).
      setCard: ({ card: next }) => {
        card.card = cleanContactCard(next) ?? EMPTY_CONTACT_CARD;
      },
      sign: () => {
        throw new Error("Identity.sign: no key in a test run");
      },
      verify: () => false,
    }),
    time.binding,
    ...standIns.bindings,
    stub(Http, {
      fetch: ({ url }) => httpResponse(url),
      upload: ({ url }) => httpResponse(url),
    }),
    stub(Printer, {
      print: ({ doc, options }) => {
        const pages = wrapPrintDocument.unwrap(doc).pages();
        if (!pages.some((page) => page.length)) return;
        printed.push({
          pages,
          ...(options?.orientation ? { orientation: options.orientation } : {}),
          ...(options?.margin ? { margin: options.margin } : {}),
        });
      },
    }),
  ];

  const programPeer = opts.network?.peer ?? "me";
  /** After a driver set something off: deliver it on every hub, let every
   *  attached program handle it (which drains the hubs too), and again
   *  until nothing is left to deliver. */
  const quiesce = async (what: string) => {
    // A program host's settle drains the hubs itself (marking its errors
    // first, so a handler's failure is reported); with none attached, the
    // drain below delivers.
    for (let round = 0; round < SETTLE_ROUNDS; round++) {
      await settle(what);
      if (!(await drainNetwork())) return;
    }
    throw new Error(`${what} ${notSettled().message}`);
  };
  /** Someone a test brings in by name. */
  const person = (screenName: string) => ({ pubkey: fakePubkey(screenName), screenName });
  /** Throws when a handle made in an earlier test is used: its room is gone. */
  const alive = (born: number, what: string) => {
    if (born !== generation) throw new Error(`${what} belongs to a test that has ended.`);
  };
  const net: NetFakeSet = {
    news: {
      async peer(name) {
        const born = generation;
        const label = `FakeNewsPeer "${name}"`;
        const peer = await news.peer(name);
        await news.settle();
        await quiesce("FakeNet.news.peer");
        return {
          name: peer.name,
          pubkey: peer.pubkey,
          get joined() {
            return born === generation && peer.joined;
          },
          async post(title, body) {
            alive(born, label);
            const id = await peer.publish(title, body);
            await news.settle();
            await quiesce("FakeNewsPeer.post");
            return id;
          },
          async received() {
            alive(born, label);
            return (await peer.received()).map((h) => h.title);
          },
          async leave() {
            alive(born, label);
            peer.leave();
            await news.settle();
            await quiesce("FakeNewsPeer.leave");
          },
        };
      },
    },
    microblog: {
      posted: () => microblog.posted(),
      async person(name) {
        const born = generation;
        const them = microblog.person(name);
        const label = `FakeBlogger "${name}"`;
        /** Runs one act, and waits until the program has handled it. */
        const act = async <T>(what: string, run: () => T): Promise<T> => {
          alive(born, label);
          const result = run();
          await microblog.settle();
          await quiesce(`FakeBlogger.${what}`);
          return result;
        };
        await quiesce("FakeNet.microblog.person");
        return {
          name: them.name,
          pubkey: them.pubkey,
          post: (text) => act("post", () => them.post(text)),
          reply: (id, text) => act("reply", () => them.reply(id, text)),
          like: (id) =>
            act("like", () => {
              them.like(id);
            }),
          repost: (id, comment) => act("repost", () => them.repost(id, comment)),
          remove: (id) =>
            act("remove", () => {
              them.remove(id);
            }),
          message: (text) =>
            act("message", () => {
              them.message(text);
            }),
        };
      },
    },
    sockets: {
      listen(port) {
        const born = generation;
        const label = `FakeSocketServer ${String(port)}`;
        const server = sockets.serve(port);
        return {
          port,
          received: () => server.received(),
          connections: () => server.connections(),
          async send(bytes) {
            alive(born, label);
            // Deliver once the calling VM is parked in this call, so a block
            // of its own (a test that is the program) runs before the call
            // answers; then let every program handle it.
            await macrotask();
            if (!server.send(bytes))
              throw new Error(`${label}: the program has no open connection to it.`);
            await macrotask();
            await quiesce("FakeSocketServer.send");
          },
          async close() {
            alive(born, label);
            server.close();
            await quiesce("FakeSocketServer.close");
          },
        };
      },
    },
    rooms: {
      async join(name, peer, app) {
        const born = generation;
        const label = `FakeRoomPeer "${peer}"`;
        const visitor = network.visit(peer, name, app);
        const act = async (what: string, fn: () => void) => {
          alive(born, label);
          fn();
          await quiesce(what);
        };
        await act("FakeNet.rooms.join", () => {});
        return {
          peerId: visitor.peerId,
          get joined() {
            return born === generation && visitor.joined;
          },
          peers: () => {
            alive(born, label);
            return visitor.peers();
          },
          send: (channel, data, to) =>
            act("FakeRoomPeer.send", () => {
              visitor.send(channel, data, to);
            }),
          leave: () =>
            act("FakeRoomPeer.leave", () => {
              visitor.leave();
            }),
        };
      },
      sent: () =>
        network.sent
          .filter(([, , from]) => from === programPeer)
          .map(([room, channel, from, to, data]) => ({ room, channel, from, to, data })),
    },
    chat: {
      async join(room, screenName) {
        const born = generation;
        const label = `FakeChatMember "${screenName}"`;
        const visitor = chat.visit(room, { ...person(screenName), unproven: "" });
        const act = async (what: string, fn: () => void) => {
          alive(born, label);
          fn();
          await quiesce(what);
        };
        await act("FakeNet.chat.join", () => {});
        return {
          me: visitor.me,
          get joined() {
            return born === generation && visitor.joined;
          },
          send: (text, options) =>
            act("FakeChatMember.send", () => {
              visitor.send(text, options);
            }),
          setTopic: (text) =>
            act("FakeChatMember.setTopic", () => {
              visitor.setTopic(text);
            }),
          leave: () =>
            act("FakeChatMember.leave", () => {
              visitor.leave();
            }),
        };
      },
      lines: (room) => chat.lines(room).map((l) => ({ ...l, fromSelf: l.from === card.pubkey })),
      members: (room) => chat.members(room),
      topic: (room) => chat.topic(room),
    },
    sessions: {
      async join(invite, screenName) {
        const session = sessions.sessions(person(screenName)).join(invite);
        await quiesce("FakeNet.sessions.join");
        return session;
      },
      host: (screenName, options) => sessions.sessions(person(screenName)).host(options),
      invites: () => sessions.hostedBy(card.pubkey),
      sync: () => quiesce("FakeNet.sessions.sync"),
    },
  };

  // ── Terminal ─────────────────────────────────────────────────────────────
  let terminalArgs: readonly string[] = [];
  let terminalOutput = "";
  let terminalHost: FakeTerminalHost | null = null;
  /** Hand `line` to the attached program, refusing what a terminal could not do. */
  const terminalInput = async (what: string, line: string | null): Promise<void> => {
    const host = terminalHost;
    if (!host)
      throw new Error(`${what}: the program has not started; call TestRun.terminal() first.`);
    if (host.ended()) throw new Error(`${what}: the program has ended.`);
    if (!host.waiting()) throw new Error(`${what}: the program is not waiting for input.`);
    await host.input(line);
  };
  const terminal: FakeTerminalApi = {
    args: () => terminalArgs,
    setArgs(list) {
      if (terminalHost && !terminalHost.ended())
        throw new Error(
          "Fake.terminal.setArgs: the program has already started; set its arguments before TestRun.terminal().",
        );
      terminalArgs = [...list];
    },
    output: () => terminalOutput,
    type(line) {
      if (/[\r\n]/.test(line))
        return Promise.reject(
          new Error("Fake.terminal.type: type one line at a time; a line has no line break."),
        );
      return terminalInput("Fake.terminal.type", line);
    },
    close: () => terminalInput("Fake.terminal.close", null),
    waiting: () => terminalHost?.waiting() ?? false,
    ended: () => terminalHost?.ended() ?? false,
    exitCode: () => terminalHost?.exitCode() ?? null,
    error: () => terminalHost?.error() ?? null,
    attach(host) {
      terminalHost = host;
      terminalOutput = "";
    },
    write(text) {
      terminalOutput += text;
    },
  };

  let randomSeed = DEFAULT_RANDOM_SEED;

  const fakes: Fakes = {
    bindings,
    terminal,
    net,
    sockets,
    files: filesApi,
    documents,
    dialogs,
    http,
    clock,
    clipboard,
    audio,
    printer: { pages: () => printed },
    random: {
      seed: () => randomSeed,
      set: (seed) => {
        randomSeed = seed;
      },
    },
    timers,
    hubs: { network, mailbox, nostr, chat, sessions, shelf, sharing, news, microblog, archives },
    drainNetwork,
    networkDeliveries,
    mail: {
      async receive(letter) {
        // A script's record carries null for a field it left out.
        const fields: Record<string, string> = {};
        for (const [k, v] of Object.entries(letter))
          if (v != null) {
            if (typeof v !== "string") throw new TypeError(`Fake mail field ${k} must be text`);
            fields[k] = v;
          }
        const item = mailbox.receive(fields);
        await settle("Fake.mail.receive");
        return item;
      },
      list: (folder) => mailbox.folders.get(folder) ?? [],
    },
    shelf: {
      packages: () => shelf.packages,
      shares: () => shelf.shares,
      addPackage: (id, title) => {
        shelf.addPackage(id, title);
      },
      setPackageState: (id, state) => {
        shelf.setPackageState(id, state);
      },
      createShare: (name, folder) => shelf.createShare(name, folder),
      setSharePaused: (id, paused) => {
        shelf.setSharePaused(id, paused);
      },
    },
    sharing: {
      computerName: () => sharing.name,
      setComputerName(name) {
        if (!sharing.rename(name))
          throw new Error("Fake.sharing.setComputerName: the name is empty.");
      },
      fileSharing: () => sharing.fileSharing.get(),
      async setFileSharing(on) {
        sharing.fileSharing.set(on);
        await settle("Fake.sharing.setFileSharing");
      },
      sharedFolders: () => sharing.sharedFolders.get(),
      async shareFolder(path) {
        if (sharing.shareFolder(path) === "reserved")
          throw new Error(`Fake.sharing.shareFolder: ${path} cannot be shared.`);
        await settle("Fake.sharing.shareFolder");
      },
      async unshareFolder(path) {
        sharing.unshareFolder(path);
        await settle("Fake.sharing.unshareFolder");
      },
    },
    contacts: {
      cards: () => contacts.cards(),
      add: (update) => contacts.upsert(update),
      async publish(pubkey, published, screenName) {
        if (!contacts.publish(pubkey, published, screenName)) return false;
        await settle("Fake.contacts.publish");
        return true;
      },
    },
    archives: {
      add: (path, inside) => {
        archives.add(path, inside);
      },
      lock: (path, password) => {
        archives.lock(path, password);
      },
      icon: (path, inside, url) => {
        archives.icon(path, inside, url);
      },
    },
    reset() {
      card.card = EMPTY_CONTACT_CARD;
      documents.reset();
      sockets.reset();
      nowMs = startInstant();
      randomSeed = DEFAULT_RANDOM_SEED;
      timerSerial = 0;
      timerList.length = 0;
      shown.length = 0;
      queue.length = 0;
      seedDialogs();
      requested.length = 0;
      stubs.clear();
      seedHttp();
      files.clear();
      fileHooks.clear();
      for (const [p, text] of seedFiles) files.set(p, text);
      seedFileTypes();
      watches.length = 0;
      clipboard.text = "";
      tones.length = 0;
      audio.now = 0;
      printed.length = 0;
      standIns.reset();
      terminalArgs = [];
      terminalOutput = "";
      terminalHost = null;
      for (const hub of owned) hub.reset();
      generation += 1;
    },
  };
  provideNetFakes(fakes, net);
  return fakes;
}
