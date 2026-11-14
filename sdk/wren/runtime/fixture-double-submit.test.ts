import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { Chat } from "../generated/net/chat/Chat.ts";
import { Rooms } from "../generated/net/rooms/Rooms.ts";
import { Nostr } from "../generated/system/nostr/Nostr.ts";
import { Mail } from "../generated/system/mail/Mail.ts";
import type { ServiceBinding } from "../bindings/define.ts";
import { parseProject } from "./project-model.ts";
import { createFakes } from "./testing/fakes.ts";
import { startProgramHost } from "./testing/program-host.ts";

const fixture = (name: string) =>
  parseProject(
    readFileSync(
      new URL(`../../../test-fixtures/wrench/legacy-samples/${name}.wrench`, import.meta.url),
      "utf8",
    ),
  );

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => (release = resolve));
  return { promise, release };
}

async function entered(count: () => number, want: number) {
  for (let n = 0; n < 200 && count() < want; n++) await Bun.sleep(10);
  expect(count()).toBe(want);
}

test("Chat Room ignores a second Connect while Chat.join waits", async () => {
  const fakes = createFakes();
  const binding = fakes.bindings.find((b) => b.desc === Chat) as ServiceBinding<typeof Chat>;
  const join = requireFixture(
    binding.impl.join,
    "fixture-double-submit.test.ts:34: expected binding.impl.join",
  );
  const waiting = gate();
  let calls = 0;
  let hold = false;
  let fail = false;
  Object.assign(binding.impl, {
    join: async (args: Parameters<typeof join>[0]) => {
      calls++;
      if (hold) await waiting.promise;
      if (fail) throw new Error("join refused");
      return join(args);
    },
  });
  const run = await startProgramHost(fixture("chat-room"), { fakes });
  calls = 0;
  hold = true;
  try {
    const first = run.fire("connectButton", "Click");
    await entered(() => calls, 1);
    expect(run.get("connectButton", "enabled")).toBe(false);
    const second = run.fire("connectButton", "Click");
    await Bun.sleep(20);
    expect(calls).toBe(1);
    waiting.release();
    await Promise.all([first, second]);
    expect(run.get("connectButton", "enabled")).toBe(true);
    fail = true;
    await run.fire("connectButton", "Click");
    expect(run.get("connectButton", "enabled")).toBe(true);
    expect(run.get("status", "text")).toContain("join refused");
    fail = false;
    await run.fire("connectButton", "Click");
    expect(calls).toBe(3);
  } finally {
    waiting.release();
    await run.vm.dispose();
  }
});

test("Chat Room ignores a second Connect while Rooms.join waits", async () => {
  const fakes = createFakes();
  const binding = fakes.bindings.find((b) => b.desc === Rooms) as ServiceBinding<typeof Rooms>;
  const join = requireFixture(
    binding.impl.join,
    "fixture-double-submit.test.ts:76: expected binding.impl.join",
  );
  const waiting = gate();
  let calls = 0;
  Object.assign(binding.impl, {
    join: async (args: Parameters<typeof join>[0]) => {
      calls++;
      await waiting.promise;
      return join(args);
    },
  });
  const run = await startProgramHost(fixture("chat-room"), { fakes });
  try {
    run.type("transport", "selectedIndex", 1);
    const first = run.fire("connectButton", "Click");
    await entered(() => calls, 1);
    expect(run.get("connectButton", "enabled")).toBe(false);
    const second = run.fire("connectButton", "Click");
    await Bun.sleep(20);
    expect(calls).toBe(1);
    waiting.release();
    await Promise.all([first, second]);
    expect(run.get("connectButton", "enabled")).toBe(true);
    expect(run.get("topicLabel", "text")).toBe("YoreNet channel: wrench-chat");
  } finally {
    waiting.release();
    await run.vm.dispose();
  }
});

test("Hashtag Wall ignores a second Post while Nostr.publish waits", async () => {
  const fakes = createFakes();
  const binding = fakes.bindings.find((b) => b.desc === Nostr) as ServiceBinding<typeof Nostr>;
  const publish = requireFixture(
    binding.impl.publish,
    "fixture-double-submit.test.ts:108: expected binding.impl.publish",
  );
  const waiting = gate();
  let calls = 0;
  let fail = false;
  Object.assign(binding.impl, {
    publish: async (args: Parameters<typeof publish>[0]) => {
      calls++;
      await waiting.promise;
      if (fail) throw new Error("publish refused");
      return publish(args);
    },
  });
  const run = await startProgramHost(fixture("hashtag-wall"), { fakes });
  try {
    run.type("message", "value", "hello");
    const first = run.fire("postButton", "Click");
    await entered(() => calls, 1);
    expect(run.get("postButton", "enabled")).toBe(false);
    const second = run.fire("postButton", "Click");
    await Bun.sleep(20);
    expect(calls).toBe(1);
    waiting.release();
    await Promise.all([first, second]);
    expect(run.get("postButton", "enabled")).toBe(true);
    expect(String(run.get("wall", "options"))).toContain("hello #yore");
    fail = true;
    run.type("message", "value", "again");
    await run.fire("postButton", "Click");
    expect(run.get("postButton", "enabled")).toBe(true);
    expect(run.get("message", "value")).toBe("again");
    expect(run.get("status", "text")).toContain("publish refused");
    fail = false;
    await run.fire("postButton", "Click");
    expect(calls).toBe(3);
  } finally {
    waiting.release();
    await run.vm.dispose();
  }
});

test("Note to Self ignores a second Send while Mail.send waits", async () => {
  const fakes = createFakes();
  const binding = fakes.bindings.find((b) => b.desc === Mail) as ServiceBinding<typeof Mail>;
  const send = requireFixture(
    binding.impl.send,
    "fixture-double-submit.test.ts:151: expected binding.impl.send",
  );
  const waiting = gate();
  let calls = 0;
  let fail = false;
  Object.assign(binding.impl, {
    send: async (args: Parameters<typeof send>[0]) => {
      calls++;
      await waiting.promise;
      if (fail) throw new Error("send refused");
      return send(args);
    },
  });
  const run = await startProgramHost(fixture("note-to-self"), { fakes });
  try {
    run.type("subject", "value", "Buy milk");
    const first = run.fire("sendButton", "Click");
    await entered(() => calls, 1);
    expect(run.get("sendButton", "enabled")).toBe(false);
    const second = run.fire("sendButton", "Click");
    await Bun.sleep(20);
    expect(calls).toBe(1);
    waiting.release();
    await Promise.all([first, second]);
    expect(run.get("sendButton", "enabled")).toBe(true);
    expect(fakes.hubs.mailbox.folders.get("Sent")).toHaveLength(1);
    fail = true;
    run.type("subject", "value", "Try again");
    await run.fire("sendButton", "Click");
    expect(run.get("sendButton", "enabled")).toBe(true);
    expect(run.get("subject", "value")).toBe("Try again");
    expect(run.get("status", "text")).toContain("send refused");
    fail = false;
    await run.fire("sendButton", "Click");
    expect(calls).toBe(3);
  } finally {
    waiting.release();
    await run.vm.dispose();
  }
});
