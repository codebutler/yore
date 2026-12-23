import { expect, test } from "bun:test";
import { endReason, serverAnswer, serverArguments, serverRequest } from "./server.ts";

const options = { socket: "/run/user/1/yore/models/a.sock", model: "/m.gguf", contextTokens: 4096 };

test("the server listens on its socket, and keeps nothing besides one conversation", () => {
  const args = serverArguments({ ...options, cores: 8 });
  const after = (name: string) => args[args.indexOf(name) + 1];
  expect(after("--host")).toBe(options.socket);
  expect(args).not.toContain("--port");
  expect(after("--cache-ram")).toBe("0");
  expect(after("--parallel")).toBe("1");
  expect(after("--ctx-size")).toBe("4096");
  expect(args).toContain("--offline");
  // Its own choice, the real cores, where there are more than a few.
  expect(args).not.toContain("--threads");
});

test("a computer with four processors keeps one for the rest", () => {
  const args = serverArguments({ ...options, cores: 4 });
  expect(args[args.indexOf("--threads") + 1]).toBe("3");
});

test("a request with a schema asks for an answer that follows it", () => {
  const schema = { type: "array" };
  const messages = [{ role: "user" as const, content: "hi" }];
  expect(serverRequest({ messages, schema })).toMatchObject({
    response_format: { type: "json_schema", json_schema: { schema } },
    chat_template_kwargs: { enable_thinking: false },
  });
  expect(serverRequest({ messages })).not.toHaveProperty("response_format");
});

test("an answer is its words; anything else is a failure that says why", () => {
  expect(
    serverAnswer(true, { choices: [{ message: { content: "<think>\n</think>\nHello. " } }] }),
  ).toBe("Hello.");
  expect(() => serverAnswer(false, { error: { message: "too long" } })).toThrow("too long");
  expect(() => serverAnswer(true, null)).toThrow("no answer");
});

test("why it ended: out of memory, its own error, or how it went", () => {
  expect(endReason(137, null, "")).toContain("out of memory");
  expect(endReason(null, "SIGKILL", "")).toContain("out of memory");
  expect(endReason(1, null, "0.00.1 I loading\n0.00.2 E error: unable to open file\n")).toBe(
    "error: unable to open file",
  );
  expect(endReason(3, null, "")).toBe("the program that runs the model ended (3)");
});
