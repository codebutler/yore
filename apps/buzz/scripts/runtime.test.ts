import { expect, test } from "bun:test";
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
