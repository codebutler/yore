import { expect, test } from "bun:test";
import type { LanguageModelEnd } from "../../../language-models.ts";
import { linuxLanguageModels, type LinuxLanguageModels } from "./host.ts";

const laptop = { total: 16e9, available: 9e9, fast: true };
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function fake(over: Partial<LinuxLanguageModels> = {}) {
  const log: string[] = [];
  let fail: (message: string) => void = () => {};
  const host = linuxLanguageModels({
    computer: () => laptop,
    fileOf: (model) => `/models/${model.file}`,
    start(options) {
      log.push(`start ${options.label}`);
      fail = options.onEnd;
      return Promise.resolve({
        pid: 1,
        ask: () => wait(30).then(() => "hi"),
        stop() {
          log.push(`stop ${options.label}`);
          return Promise.resolve();
        },
      });
    },
    ollama: null,
    notShutIn: () => Promise.resolve(null),
    idleMs: 60,
    ...over,
  });
  return {
    host,
    log,
    fail: (message: string) => {
      fail(message);
    },
  };
}
const request = { messages: [{ role: "user" as const, content: "x" }] };

test("a model that is not asked for long is ended, once, and says so", async () => {
  const { host, log } = fake();
  const ends: LanguageModelEnd[] = [];
  const model = await host.open("qwen3-0.6b", { onEnd: (end) => ends.push(end) });
  await wait(40);
  await model.ask(request);
  // Asked in time, it stays; what a tip asks does not count.
  expect(ends).toEqual([]);
  await model.ask({ ...request, background: true });
  await wait(100);
  expect(ends).toEqual([{ why: "idle" }]);
  expect(log).toEqual(["start Qwen 3 0.6B", "stop Qwen 3 0.6B"]);
});

test("another model is opened once the one before is gone", async () => {
  const { host, log } = fake();
  await host.open("qwen3-0.6b");
  const next = await host.open("llama-3.2-1b");
  await next.close();
  expect(log).toEqual([
    "start Qwen 3 0.6B",
    "stop Qwen 3 0.6B",
    "start Llama 3.2 1B",
    "stop Llama 3.2 1B",
  ]);
});

test("one that fails says how, and is not ended again", async () => {
  const { host, log, fail } = fake();
  const ends: LanguageModelEnd[] = [];
  await host.open("qwen3-0.6b", { onEnd: (end) => ends.push(end) });
  fail("the computer ran out of memory for the model");
  await wait(100);
  expect(ends).toEqual([
    { why: "failed", message: "the computer ran out of memory for the model" },
  ]);
  expect(log).toEqual(["start Qwen 3 0.6B"]);
});

test("nothing is started that there is no memory for", async () => {
  const { host, log } = fake({ computer: () => ({ total: 4e9, available: 0.5e9, fast: false }) });
  const { models, preferred } = await host.list();
  expect(preferred).toBe("qwen3-0.6b");
  expect(models.find(({ id }) => id === "qwen3.5-9b")?.unavailable).toContain("too much for this");
  expect(host.open("qwen3.5-9b")).rejects.toThrow("too much for this computer");
  expect(host.open("qwen3-0.6b")).rejects.toThrow("0.5 GB are free");
  expect(log).toEqual([]);
});

test("where a model cannot be shut in only Ollama's are offered", async () => {
  const id = "ollama:llama3:latest";
  const { host, log } = fake({
    notShutIn: () => Promise.resolve("no Landlock"),
    ollama: {
      list: () => Promise.resolve([{ id, label: "llama3" }]),
      missing: () => null,
      open: () =>
        Promise.resolve({ ask: () => Promise.resolve(""), close: () => Promise.resolve() }),
    },
  });
  const { models, preferred } = await host.list();
  expect(models.filter((model) => !model.unavailable).map((model) => model.id)).toEqual([id]);
  expect(preferred).toBe(id);
  expect(host.open("qwen3-0.6b")).rejects.toThrow("no Landlock");
  expect(log).toEqual([]);
});
