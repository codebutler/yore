import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  cancelGreetd,
  connectGreetd,
  createDeframer,
  frame,
  GreetdError,
  talkToGreetd,
  type GreetdStream,
} from "./greetd.ts";

/** A stream whose other end is the test. */
function pipe() {
  const sent: unknown[] = [];
  const read = createDeframer((message) => sent.push(message));
  let hear = (_data: Uint8Array) => {};
  let end = (_error?: Error) => {};
  let ended = false;
  const stream: GreetdStream = {
    write: read,
    onData(listener) {
      hear = listener;
    },
    onEnd(listener) {
      end = listener;
    },
    end() {
      ended = true;
    },
  };
  return {
    greetd: talkToGreetd(stream),
    sent,
    say: (message: unknown) => {
      hear(frame(message));
    },
    raw: (data: Uint8Array) => {
      hear(data);
    },
    end: (error?: Error) => {
      end(error);
    },
    ended: () => ended,
  };
}

test("messages are read whole, however they are cut up", () => {
  const heard: unknown[] = [];
  const read = createDeframer((message) => heard.push(message));
  const both = new Uint8Array([...frame({ a: "é" }), ...frame({ b: 2 })]);
  for (const byte of both) read(Uint8Array.of(byte));
  read(both);
  expect(heard).toEqual([{ a: "é" }, { b: 2 }, { a: "é" }, { b: 2 }]);
  expect(() => {
    read(new Uint8Array(4).fill(0x7f));
  }).toThrow("not greetd");
});

test("a login goes as PAM asks, and starts a session", async () => {
  const { greetd, sent, say } = pipe();
  const first = greetd.create("ada");
  await Bun.sleep(0);
  say({ type: "auth_message", auth_message_type: "info", auth_message: "Touch the reader" });
  expect(await first).toEqual({ kind: "message", text: "Touch the reader", error: false });
  const second = greetd.answer(null);
  await Bun.sleep(0);
  say({ type: "auth_message", auth_message_type: "secret", auth_message: "Password: " });
  expect(await second).toEqual({ kind: "question", text: "Password: ", secret: true });
  const third = greetd.answer("pw");
  await Bun.sleep(0);
  say({ type: "success" });
  expect(await third).toEqual({ kind: "ready" });
  const start = greetd.start(["yore-session"], ["A=b"]);
  await Bun.sleep(0);
  say({ type: "success" });
  await start;
  expect(sent).toEqual([
    { type: "create_session", username: "ada" },
    { type: "post_auth_message_response" },
    { type: "post_auth_message_response", response: "pw" },
    { type: "start_session", cmd: ["yore-session"], env: ["A=b"] },
  ]);
});

test("each request waits for the answer to the last, a refused one too", async () => {
  const { greetd, sent, say } = pipe();
  const create = greetd.create("ada").catch((error: unknown) => error);
  const cancel = greetd.cancel();
  await Bun.sleep(0);
  expect(sent).toHaveLength(1);
  say({ type: "error", error_type: "auth_error", description: "AUTH_ERR" });
  const error = await create;
  expect(error).toBeInstanceOf(GreetdError);
  expect((error as GreetdError).refused).toBe(true);
  await Bun.sleep(0);
  expect(sent).toHaveLength(2);
  say({ type: "success" });
  await cancel;
});

test("a greetd that goes, or is none, fails what is asked and what comes after", async () => {
  const gone = pipe();
  const asked = gone.greetd.create("ada").catch(String);
  await Bun.sleep(0);
  gone.end(new Error("reset"));
  expect(await asked).toContain("greetd is gone: reset");
  expect(await gone.greetd.cancel().catch(String)).toContain("gone");
  const none = pipe();
  const other = none.greetd.create("ada").catch(String);
  await Bun.sleep(0);
  none.say({ type: "surprise" });
  expect(await other).toContain("unknown");
  expect(none.ended()).toBe(true);
  expect(await none.greetd.cancel().catch(String)).toContain("unknown");
});

test("it is talked to over its socket", async () => {
  const folder = mkdtempSync(join(tmpdir(), "yore-greetd-"));
  const heard: unknown[] = [];
  const server = createServer((socket) => {
    const read = createDeframer((message) => {
      heard.push(message);
      const reply = frame({ type: "success" });
      socket.write(reply.subarray(0, 3));
      setTimeout(() => socket.end(reply.subarray(3)), 5);
    });
    socket.on("data", read);
  });
  try {
    await new Promise<void>((ready) => server.listen(join(folder, "sock"), ready));
    const greetd = await connectGreetd(join(folder, "sock"));
    expect(await greetd.create("ada")).toEqual({ kind: "ready" });
    await Bun.sleep(300);
    expect(await greetd.cancel().catch(String)).toContain("greetd is gone");
    expect(heard).toEqual([{ type: "create_session", username: "ada" }]);
    expect(await connectGreetd(join(folder, "none")).catch(String)).toContain("ENOENT");
    await cancelGreetd(join(folder, "sock"), 1000);
    expect(heard.at(-1)).toEqual({ type: "cancel_session" });
  } finally {
    server.close();
    rmSync(folder, { recursive: true, force: true });
  }
});
