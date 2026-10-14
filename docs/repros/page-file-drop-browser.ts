// Files dragged from Filer onto browser Page, through Chromium's own drag
// (CDP Input.setInterceptDrags + dispatchDragEvent on an agent-browser
// session): an image becomes a picture, any other file a link. The Skia half
// is scripts/native/page-file-drop-gpu.test.ts; both end in the same document.
//
//   bunx agent-browser --session <s> open "http://localhost:<port>/?user=E&saver=0&welcome=0"
//   bun docs/repros/page-file-drop-browser.ts <session> [screenshot dir]
import { $ } from "bun";
import { PAGE_DROP_RESULT, PAGE_DROP_START } from "./page-drop-fixture.ts";

const [session, shots] = process.argv.slice(2);
if (!session) throw new Error("Usage: bun docs/repros/page-file-drop-browser.ts <session> [dir]");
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
const events: { method: string; params: Record<string, unknown> }[] = [];
ws.addEventListener("message", (message) => {
  const data = JSON.parse(String(message.data));
  if (data.method) events.push(data);
});
const send = (method: string, params: object = {}) =>
  new Promise<{ result?: { result?: { value?: unknown } }; error?: unknown }>((resolve) => {
    const id = ++sequence;
    ws.addEventListener("message", function on(message) {
      const data = JSON.parse(String(message.data));
      if (data.id !== id) return;
      ws.removeEventListener("message", on);
      resolve(data);
    });
    ws.send(JSON.stringify({ id, method, params }));
  });
const evaluate = async <T>(expression: string): Promise<T> => {
  const reply = await send("Runtime.evaluate", {
    expression: `(async () => { const m = await import('/docs/repros/page-editing.mjs'); return ${expression}; })()`,
    awaitPromise: true,
    returnByValue: true,
  });
  if (reply.error) throw new Error(JSON.stringify(reply.error));
  return reply.result?.result?.value as T;
};
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const mouse = (type: string, x: number, y: number, held = type !== "mouseReleased") =>
  send("Input.dispatchMouseEvent", {
    type,
    x,
    y,
    button: held || type === "mouseReleased" ? "left" : "none",
    buttons: held ? 1 : 0,
    clickCount: 1,
  });
const read = () => evaluate<{ html: string; selected: string }>("m.read()");
const shot = async (name: string) => {
  if (!shots) return;
  await sleep(300);
  await $`bunx agent-browser --session ${session} screenshot ${shots}/${name}.png`.quiet();
};

/** Drag Filer's tile at `from` and drop it at `to`, as a user would. */
async function dragFile(from: { x: number; y: number }, to: { x: number; y: number }) {
  await send("Input.setInterceptDrags", { enabled: true });
  events.length = 0;
  await mouse("mouseMoved", from.x, from.y, false);
  await mouse("mousePressed", from.x, from.y);
  for (let step = 1; step <= 6; step++) await mouse("mouseMoved", from.x + step * 4, from.y);
  let intercepted: Record<string, unknown> | undefined;
  for (let wait = 0; wait < 50 && !intercepted; wait++) {
    intercepted = events.find((event) => event.method === "Input.dragIntercepted")?.params;
    await sleep(20);
  }
  if (!intercepted) throw new Error("Filer's tile did not start a drag");
  const data = intercepted.data;
  for (const type of ["dragEnter", "dragOver"])
    await send("Input.dispatchDragEvent", { type, x: to.x, y: to.y, data });
  await send("Input.dispatchDragEvent", { type: "drop", x: to.x, y: to.y, data });
  await mouse("mouseReleased", to.x, to.y);
  await send("Input.setInterceptDrags", { enabled: false });
  await sleep(600);
}

const steps: Record<string, unknown> = {};
await evaluate(`m.prepare(${JSON.stringify(PAGE_DROP_START)})`);
const tiles = await evaluate<{ png: { x: number; y: number }; text: { x: number; y: number } }>(
  "m.prepareDrop()",
);
await shot("browser-drop-before");
// The picture lands where the pointer is: after "Start".
await dragFile(tiles.png, await evaluate(`m.point(0, ${"Start".length})`));
steps.picture = (await read()).html;
await shot("browser-drop-picture");
// The text file becomes a link at the end of "End.".
await dragFile(tiles.text, await evaluate(`m.point(1, ${"End.".length})`));
steps.link = (await read()).html;
await shot("browser-drop-link");
// Clicking the link shows the file in Filer (its folder's window is the
// open Drop window) and runs nothing: a link may be anyone's.
const link = await evaluate<{ x: number; y: number }>(`m.point(1, ${"End.no".length})`);
await mouse("mouseMoved", link.x, link.y, false);
await mouse("mousePressed", link.x, link.y);
await mouse("mouseReleased", link.x, link.y);
await sleep(1500);
steps.opened = await evaluate<string[]>(
  "import('/sdk/system/apps.ts').then((apps) => [...apps.appWindows('text'), ...apps.appWindows('stickies')].map((w) => w.getTitle()))",
);
await shot("browser-drop-revealed");
console.log(JSON.stringify(steps, null, 2));
console.log(
  steps.link === PAGE_DROP_RESULT && (steps.opened as string[]).length === 0
    ? "PASS: the native journey's document, and the link launched nothing"
    : "FAIL",
);
ws.close();
