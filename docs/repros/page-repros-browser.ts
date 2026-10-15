// Browser half of scripts/native/page-repros-gpu.test.ts: the renderer-neutral
// Page repros (failed open, persistence, owner retirement, checkpoints) and
// the input journeys (navigation, typing, the #1482 review findings) with
// trusted keys over raw CDP. Prints one JSON object; the native test asserts
// the same values.
//   bun docs/repros/page-repros-browser.ts <agent-browser session on a ready desktop>
import { $ } from "bun";

const [session] = process.argv.slice(2);
if (!session) throw new Error("Usage: bun docs/repros/page-repros-browser.ts <session>");
const cdp = (await $`bunx agent-browser --session ${session} get cdp-url`.text()).trim();
const base = cdp.replace(/^ws/, "http").replace(/\/devtools\/.*$/, "");
const targets = (await (await fetch(`${base}/json`)).json()) as {
  type: string;
  url: string;
  webSocketDebuggerUrl: string;
}[];
const target = targets.find((t) => t.type === "page" && /\?user=/.test(t.url)) ?? targets[0];
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve) => (ws.onopen = resolve));
let sequence = 0;
const send = (method: string, params: object = {}) =>
  new Promise<{ result?: { result?: { value?: unknown } }; exceptionDetails?: unknown }>(
    (resolve) => {
      const id = ++sequence;
      ws.addEventListener("message", function on(message) {
        const data = JSON.parse(String(message.data));
        if (data.id !== id) return;
        ws.removeEventListener("message", on);
        resolve(data);
      });
      ws.send(JSON.stringify({ id, method, params }));
    },
  );
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const run = async (module: string, call: string) => {
  const reply = await send("Runtime.evaluate", {
    expression: `import('/docs/repros/${module}').then(async (m) => JSON.stringify(await m.${call}) ?? "null")`,
    awaitPromise: true,
    returnByValue: true,
  });
  if (reply.exceptionDetails) throw new Error(`${module} ${call}: ${JSON.stringify(reply)}`);
  const value = reply.result?.result?.value;
  if (typeof value !== "string") throw new Error(`${module} ${call}: ${JSON.stringify(reply)}`);
  return JSON.parse(value);
};
const MAC = { meta: 4, shift: 8 };
const key = async (key: string, code: string, vk: number, modifiers = 0) => {
  for (const type of ["rawKeyDown", "keyUp"])
    await send("Input.dispatchKeyEvent", { type, key, code, windowsVirtualKeyCode: vk, modifiers });
  await sleep(150);
};
const click = async (x: number, y: number, button: "left" | "right" = "left") => {
  for (const type of ["mousePressed", "mouseReleased"])
    await send("Input.dispatchMouseEvent", { type, x, y, button, clickCount: 1 });
  await sleep(200);
};

const out: Record<string, unknown> = {};
out.failedOpen = await run("page-failed-open.mjs", "probeFailedOpen()");
out.persistence = await run("page-persistence.mjs", "probePersistence()");
out.ownerRetirement = await run("page-owner-retirement.mjs", "probeOwnerRetirement()");
out.checkpoint = await run("page-checkpoint.mjs", "probePageCheckpoint()");
out.exportCheckpoint = await run("page-checkpoint.mjs", "probePageExportCheckpoint()");
out.loadReceipt = await run("page-checkpoint.mjs", "probePageLoadReceipt()");
out.shareSeed = await run("page-share-checkpoint.mjs", "probePageShareSeedCancellation()");
out.sharePublication = await run("page-share-checkpoint.mjs", "probePageSharePublication()");
out.shareReceive = await run("page-share-checkpoint.mjs", "probeRichReceiveDocument()");

// Navigation: Shift+Down from offset 2 selects to the same place a line down.
await run("page-navigation.mjs", "prepare()");
await sleep(300);
await key("ArrowDown", "ArrowDown", 40, MAC.shift);
out.navigation = await run("page-navigation.mjs", "inspectModel()");

// Typing at the caret Page opens with, saved, undone, redone and reopened.
const prepared = (await run("page-shared-production.mjs", "prepare()")) as { id: string };
await sleep(300);
await send("Input.insertText", { text: "Typed " });
await sleep(300);
out.sharedProduction = await run(
  "page-shared-production.mjs",
  `finish(${JSON.stringify(prepared.id)})`,
);

// #1482: Cmd+Z undoes exactly one step, through Page's history once.
await run("page-review-threads.mjs", "open('<p>one two three</p>')");
await sleep(300);
await run("page-review-threads.mjs", "selectRange(3, 3)");
await send("Input.insertText", { text: "X" });
await sleep(300);
await run("page-review-threads.mjs", "instrument()");
const before = await run("page-review-threads.mjs", "state()");
await key("z", "KeyZ", 90, MAC.meta);
out.undoOnce = {
  before,
  after: await run("page-review-threads.mjs", "state()"),
  counts: await run("page-review-threads.mjs", "instrumented()"),
};
console.log(JSON.stringify(out, null, 1));
ws.close();
