// The contract between `net/testing` (FakeNet and its drivers) and the test
// runner that keeps the fake YoreNet rooms, chat and YoreLink sessions. It
// sits beside system/testing's (sdk/system/testing/internal/host.ts), which
// cannot name net types: sdk/system may not import sdk/net. A test's fakes
// are found through the system contract's running test (`currentTest()`), so
// FakeNet reaches them exactly where `Fake` does — in the test VM, while a
// test runs — and nowhere else. The runner (sdk/wren/runtime/testing/fakes.ts)
// provides one NetFakeSet per set of fakes it makes.

import type { JsonValue } from "../../../std/json-value.ts";
import type { ChatLine, ChatMember, ChatSendOptions } from "../../chat.ts";
import type { Session } from "../../yorelink.ts";
import {
  currentTest,
  type FakeSet,
  type TestingContext,
} from "../../../system/testing/internal/host.ts";
import { YoreError } from "../../../std/errors.ts";

/** A message the program sent in a room, as the fake network recorded it. */
export interface NetSentMessage {
  readonly room: string;
  readonly channel: string;
  readonly from: string;
  readonly to: string | null;
  readonly data: JsonValue;
}

/** Another desktop in one fake room. Every call that reaches the program
 *  waits until the program has handled it. */
export interface NetRoomPeer {
  readonly peerId: string;
  readonly joined: boolean;
  peers(): readonly string[];
  send(channel: string, data: JsonValue, to: string | null): Promise<void>;
  leave(): Promise<void>;
}

/** Another user in one fake chat room. */
export interface NetChatMember {
  readonly me: ChatMember;
  readonly joined: boolean;
  send(text: string, options: ChatSendOptions): Promise<void>;
  setTopic(text: string): Promise<void>;
  leave(): Promise<void>;
}

/** Another desktop on the test's YoreNews (`FakeNet.news.peer`). */
export interface NetNewsPeer {
  readonly name: string;
  readonly pubkey: string;
  readonly joined: boolean;
  /** Publishes a post; resolves to its id once the program has handled it. */
  post(title: string, body: string): Promise<string>;
  /** The titles of the posts this desktop has from others, newest first. */
  received(): Promise<readonly string[]>;
  leave(): Promise<void>;
}

/** Somebody else on the test's microblog (`FakeNet.microblog.person`). Each
 *  act settles once the program has handled it. */
export interface NetBlogger {
  readonly name: string;
  readonly pubkey: string;
  post(text: string): Promise<string>;
  reply(id: string, text: string): Promise<string>;
  like(id: string): Promise<void>;
  repost(id: string, comment: string): Promise<string>;
  remove(id: string): Promise<void>;
  message(text: string): Promise<void>;
}

/** A server the test plays on the fake network (`FakeNet.sockets.listen`). */
export interface NetSocketServer {
  readonly port: number;
  received(): Uint8Array;
  connections(): number;
  send(bytes: Uint8Array): Promise<void>;
  close(): Promise<void>;
}

/** The fake network a test drives: what `FakeNet.*` calls. */
export interface NetFakeSet {
  readonly news: {
    peer(name: string): Promise<NetNewsPeer>;
  };
  readonly microblog: {
    person(name: string): Promise<NetBlogger>;
    posted(): { readonly id: string; readonly text: string }[];
  };
  readonly rooms: {
    join(name: string, peer: string, app: string | null): Promise<NetRoomPeer>;
    sent(): readonly NetSentMessage[];
  };
  readonly chat: {
    join(room: string, screenName: string): Promise<NetChatMember>;
    lines(room: string): readonly ChatLine[];
    members(room: string): readonly ChatMember[];
    topic(room: string): string;
  };
  readonly sockets: {
    listen(port: number): NetSocketServer;
  };
  readonly sessions: {
    join(invite: string, screenName: string): Promise<Session>;
    host(
      screenName: string,
      options: { readonly name?: string; readonly scheme?: string },
    ): Session;
    invites(): readonly string[];
    sync(): Promise<void>;
  };
}

const provided = new WeakMap<FakeSet, NetFakeSet>();

/** Give the fake network that goes with `fakes` (the runner's, the Help
 *  examples' harness's). */
export function provideNetFakes(fakes: FakeSet, net: NetFakeSet): void {
  provided.set(fakes, net);
}

/** The running test and its fake network; throws outside a running test
 *  (NO_TEST) or when its fakes came with none. Read it before any `await`
 *  (system/testing's `runInTest` scope). */
export function currentNetTest(): { readonly context: TestingContext; readonly net: NetFakeSet } {
  const context = currentTest();
  const net = provided.get(context.fakes);
  if (!net) throw new YoreError("This test has no fake network.", "NO_TEST");
  return { context, net };
}
