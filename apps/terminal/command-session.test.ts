import { expect, test } from "bun:test";
import { createCommandSession } from "./command-session.ts";

test("a direct command receives cooked input and shows its output without a shell", async () => {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  let output = "";
  const session = createCommandSession(async (ctx) => {
    ctx.stdout.write(encoder.encode("Your name? "));
    const line = await ctx.stdin.read();
    ctx.stdout.write(encoder.encode(`Hello, ${decoder.decode(line).trim()}!\n`));
    return 0;
  });
  session.onData((bytes) => {
    output += decoder.decode(bytes);
  });
  session.write(encoder.encode("Ada\x1b[A\r"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(output).toContain("Your name? Ada\r\nHello, Ada!\r\n");
  expect(output).toContain("[Process exited with status 0]");
  expect(output).not.toContain("BusyBox");
});
