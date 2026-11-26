// The quit Apple Event (the Dock's Quit, a logout) through a many-window
// app's own library: held until the app answers it (`ys_app_reply_terminate`),
// a refusal answered userCanceledErr (which cancels a logout), and one the
// app never answers cancelled by the library after its timeout. A second
// process sends the event and waits for the reply. Needs
// YORE_SKIA_FFI_LIBRARY and YORE_SKIA_GPU_TESTS=1 (and a Mac).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNativeSkia } from "../../sdk/platform/native/skia/ffi.ts";
import type { NativeSkiaApp } from "../../sdk/platform/native/skia/objects.ts";
import { required } from "../../sdk/std/testing/required.ts";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
const gpuTest = library && process.env.YORE_SKIA_GPU_TESTS === "1" ? test : test.skip;

// Sends kAEQuitApplication to a pid and prints the reply's error number.
const SENDER = `#import <Cocoa/Cocoa.h>
int main(int argc, char **argv) { @autoreleasepool {
  NSAppleEventDescriptor *target =
      [NSAppleEventDescriptor descriptorWithProcessIdentifier:atoi(argv[1])];
  NSAppleEventDescriptor *quit = [NSAppleEventDescriptor appleEventWithEventClass:kCoreEventClass
      eventID:kAEQuitApplication targetDescriptor:target returnID:kAutoGenerateReturnID
      transactionID:kAnyTransactionID];
  NSError *error = nil;
  NSAppleEventDescriptor *reply = [quit sendEventWithOptions:NSAppleEventSendWaitForReply
                                                      timeout:20 error:&error];
  if (error) { printf("send %ld\\n", (long)error.code); return 1; }
  printf("%d\\n", [[reply paramDescriptorForKeyword:keyErrorNumber] int32Value]);
  return 0; } }
`;

let folder = "";
let sender = "";
beforeAll(() => {
  if (!library || process.env.YORE_SKIA_GPU_TESTS !== "1") return;
  folder = mkdtempSync(join(tmpdir(), "yore-quit-event-"));
  writeFileSync(join(folder, "send.mm"), SENDER);
  sender = join(folder, "send");
  execFileSync("xcrun", [
    "clang++",
    "-fobjc-arc",
    "-framework",
    "Cocoa",
    join(folder, "send.mm"),
    "-o",
    sender,
  ]);
});
afterAll(() => {
  if (folder) rmSync(folder, { recursive: true, force: true });
});

/** Sends the quit to this process and pumps `app` until the reply comes;
 *  `answer` is called for each terminate request (event 37) seen. */
async function quitThis(app: NativeSkiaApp, answer: (() => void) | null) {
  const child = Bun.spawn([sender, String(process.pid)], { stdout: "pipe" });
  const output = new Response(child.stdout).text();
  let requests = 0;
  const sent = { done: false };
  void child.exited.then(() => {
    sent.done = true;
  });
  const deadline = Date.now() + 15_000;
  while (!sent.done && Date.now() < deadline) {
    for (const event of app.events())
      if (event.values[0] === 37) {
        requests++;
        answer?.();
      }
    await Bun.sleep(10);
  }
  return { reply: (await output).trim(), requests };
}

function withApp(run: (app: NativeSkiaApp) => Promise<void>) {
  return async () => {
    const owner = createNativeSkia(required(library, "quit-event-gpu: library"));
    try {
      const app = owner.createApp();
      try {
        app.createWindow({ width: 120, height: 80, hidden: true });
        await run(app);
      } finally {
        app.dispose();
      }
    } finally {
      owner.dispose();
    }
  };
}

gpuTest(
  "the app's answer to a quit request is the reply: a Cancel is userCanceledErr",
  withApp(async (app) => {
    const refused = await quitThis(app, () => {
      expect(app.replyTerminate(false)).toBe(1);
    });
    expect(refused).toEqual({ reply: "-128", requests: 1 });
    const allowed = await quitThis(app, () => {
      expect(app.replyTerminate(true)).toBe(1);
    });
    expect(allowed).toEqual({ reply: "0", requests: 1 });
  }),
  40_000,
);

// The app runs in a child process: the library reads its timeout from the
// environment it was started with.
const NEVER_ANSWERS = `
import { createNativeSkia } from ${JSON.stringify(new URL("../../sdk/platform/native/skia/ffi.ts", import.meta.url).pathname)};
const owner = createNativeSkia(process.env.YORE_SKIA_FFI_LIBRARY);
const app = owner.createApp();
app.createWindow({ width: 120, height: 80, hidden: true });
console.log("ready");
let requests = 0;
const deadline = Date.now() + 10_000;
while (Date.now() < deadline) {
  for (const event of app.events()) if (event.values[0] === 37) requests++;
  await Bun.sleep(10);
}
console.log("requests " + requests);
app.dispose();
owner.dispose();
`;

gpuTest(
  "a quit request the app never answers is cancelled after the timeout",
  async () => {
    const script = join(folder, "never-answers.ts");
    writeFileSync(script, NEVER_ANSWERS);
    const child = Bun.spawn([process.execPath, script], {
      env: { ...process.env, YORE_NATIVE_QUIT_TIMEOUT_MS: "1500" },
      stdout: "pipe",
      stderr: "pipe",
    });
    const reader = child.stdout.getReader();
    let seen = "";
    while (!seen.includes("ready")) {
      const chunk = await reader.read();
      if (chunk.done) throw new Error("the app process ended: " + seen);
      seen += new TextDecoder().decode(chunk.value);
    }
    const started = Date.now();
    const reply = execFileSync(sender, [String(child.pid)], { encoding: "utf8" }).trim();
    expect(reply).toBe("-128");
    expect(Date.now() - started).toBeLessThan(8_000);
    await child.exited;
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read())
      seen += new TextDecoder().decode(chunk.value);
    expect(seen).toContain("requests 1");
    expect(await new Response(child.stderr).text()).toContain("went unanswered");
  },
  40_000,
);
