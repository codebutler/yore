import { expect, spyOn, test } from "bun:test";
import { emit } from "../../../sdk/system/bus.ts";
import { createVM } from "../../../sdk/wren/index.ts";
import * as chatConsole from "./console.ts";
import { loadScript } from "./runtime.ts";

test("Buzz script aliases receive argument lists and transforms preserve text and cancellation", async () => {
  const script = await loadScript(
    "host-contract-test",
    `
import "buzz" for Chat
Chat.alias("args") {
  var count = Chat.argCount
  Chat.transform { |text| text + count.toString }
}
`,
    () => {},
  );
  try {
    await script.loaded;
    expect(script.aliases.has("args")).toBe(true);
    await script.runAlias("args", "#test", ["one", "two"]);
    expect(await script.applyTransform("#test", "hello")).toBe("hello2");
    await script.vm.interpret('import "buzz" for Chat\nChat.transform { |text| null }');
    expect(await script.applyTransform("#test", "keep original")).toBeNull();
  } finally {
    await script.dispose();
  }
});

test("Buzz script retirement awaits native VM disposal", async () => {
  const script = await loadScript("retirement-contract-test", "var loaded = true", () => {});
  const nativeDispose = script.vm.dispose.bind(script.vm);
  let release: () => void = () => {
    throw new Error("Retirement barrier was not installed");
  };
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  let invoked = false;
  script.vm.dispose = () => {
    invoked = true;
    return barrier.then(nativeDispose);
  };
  let settled = false;
  const retirement = script.dispose().then(() => {
    settled = true;
  });
  expect(invoked).toBe(true);
  await Promise.resolve();
  expect(settled).toBe(false);
  release();
  await retirement;
  expect(settled).toBe(true);
  expect(script.vm.alive()).toBe(false);
});

/** The real VM in its worker, not responding after `budgetMs`. */
const quick =
  (budgetMs: number): typeof createVM =>
  (options) =>
    createVM({
      ...options,
      ...(options?.watchdog ? { watchdog: { ...options.watchdog, budgetMs } } : {}),
    });

test("a looping script is named with a way to end it, and the others go on", async () => {
  const lines: string[] = [];
  const ends = new Map<string, () => void>();
  let named = Promise.withResolvers<string>();
  const spies = [
    spyOn(chatConsole, "append").mockImplementation((name, line) => {
      lines.push(`${name}: ${line}`);
    }),
    spyOn(chatConsole, "noteNotResponding").mockImplementation((name, end) => {
      if (!end) ends.delete(name);
      else {
        ends.set(name, end);
        named.resolve(name);
      }
    }),
  ];
  const looping = await loadScript(
    "looping",
    `
import "buzz" for Chat
Chat.alias("loop") {
  while (true) {}
}
Chat.transform {|text| text + "!" }
Chat.on("text") { System.print(Chat.text) }
`,
    () => {},
    "",
    quick(300),
  );
  const other = await loadScript(
    "other",
    'import "buzz" for Chat\nChat.transform {|text| text + "?" }',
    () => {},
  );
  try {
    expect(await Promise.all([looping.loaded, other.loaded])).toEqual([0, 0]);
    // The line that started it is let go of when it does not respond.
    await looping.runAlias("loop", "#test", []);
    expect(await named.promise).toBe("looping");
    expect(await other.applyTransform("#test", "hello")).toBe("hello?");
    expect(await looping.applyTransform("#test", "hello")).toBe("hello");
    // Chat goes on meanwhile: a hundred lines wait, the rest is missed.
    for (let i = 0; i < 130; i++)
      emit("buzz.text", { chan: "#test", nick: "a", text: `line ${String(i)}` });
    ends.get("looping")?.();
    const missed = "looping: 30 events were missed while the script was busy";
    for (let i = 0; i < 500 && !lines.includes(missed); i++) await Bun.sleep(10);
    expect(lines).toContain(missed);
    expect(lines.filter((line) => line.startsWith("looping: line "))).toHaveLength(100);
    expect(ends.size).toBe(0);
    expect(await looping.applyTransform("#test", "hello")).toBe("hello!");
    // One that does not respond is let go of all the same.
    named = Promise.withResolvers();
    await looping.runAlias("loop", "#test", []);
    await named.promise;
    await looping.dispose();
    expect(looping.vm.alive()).toBe(false);
  } finally {
    await Promise.all([looping.dispose(), other.dispose()]);
    for (const spy of spies) spy.mockRestore();
  }
}, 30_000);

test.each([
  ["an alias that fails", 'Chat.alias("bad")', 'Fiber.abort("it fails")'],
  ["an alias the user ended", 'Chat.alias("bad")', "while (true) {}"],
  ["an event whose block fails", 'Chat.on("text")', 'Fiber.abort("it fails")'],
])(
  "%s leaves its channel to nothing that runs later",
  async (_what, begins, body) => {
    const lines: string[] = [];
    /** Told when the script answers again; null while it is not to be ended. */
    let over: (() => void) | null = null;
    const spies = [
      spyOn(chatConsole, "append").mockImplementation((_name, line) => {
        lines.push(line);
      }),
      spyOn(chatConsole, "noteNotResponding").mockImplementation((_name, end) => {
        if (end) {
          if (over) end();
        } else over?.();
      }),
    ];
    const script = await loadScript(
      "left-over",
      `
import "buzz" for Chat, Sys
${begins} {
  ${body}
}
Chat.transform {|text|
  Sys.timer(1) { System.print("a timer has [%(Chat.chan)]") }
  var asked = Fiber.new { Chat.chan }.call()
  return "%(Chat.chan) %(asked) [%(Chat.nick)] %(Chat.argCount)"
}
`,
      () => {},
      "",
      quick(300),
    );
    try {
      await script.loaded;
      if (begins.includes("alias")) {
        const answers = new Promise<void>((resolve) => {
          over = resolve;
        });
        await script.runAlias("bad", "#old", ["a"]);
        if (body.startsWith("while")) await answers;
        over = null;
      } else emit("buzz.text", { chan: "#old", nick: "ada", text: "hello" });
      expect(await script.applyTransform("#new", "hello")).toBe("#new #new [] 0");
      for (let i = 0; i < 500 && !lines.some((line) => line.startsWith("a timer")); i++)
        await Bun.sleep(10);
      expect(lines).toContain("a timer has []");
      // It did begin, and ended as it was to.
      expect(lines.some((line) => line.includes("it fails") || line.includes("Ended"))).toBe(true);
    } finally {
      await script.dispose();
      for (const spy of spies) spy.mockRestore();
    }
  },
  30_000,
);

test("a script that loops while it loads does not hold up its caller", async () => {
  const spy = spyOn(chatConsole, "noteNotResponding").mockImplementation(() => {});
  const script = await loadScript("stuck", "while (true) {}", () => {});
  const ended = script.loaded.then(
    () => "ran",
    () => "ended",
  );
  await script.dispose();
  expect(await ended).toBe("ended");
  spy.mockRestore();
}, 20_000);
