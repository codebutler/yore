import { fixturePromise } from "../../std/testing/promise.ts";
import { expect, test } from "bun:test";
import { terminalIO } from "./terminal-io.ts";

test("terminal lines survive byte boundaries and an unfinished final line", async () => {
  const encoder = new TextEncoder();
  const chunks = [encoder.encode("one\r\ntw"), encoder.encode("o\nlast")];
  const written: Uint8Array[] = [];
  const io = terminalIO(
    ["Ada"],
    {
      read: () => fixturePromise(() => chunks.shift() ?? null),
    },
    { write: (bytes) => written.push(bytes) },
  );
  expect(io.args).toEqual(["Ada"]);
  expect(await io.readLine()).toBe("one");
  expect(await io.readLine()).toBe("two");
  expect(await io.readLine()).toBe("last");
  expect(await io.readLine()).toBeNull();
  io.write("prompt: ");
  expect(new TextDecoder().decode(written[0])).toBe("prompt: ");
});
