// The editing journey in browser Page, through raw CDP input on an
// agent-browser session (mouse click counts, IME and key chords are not
// expressible through agent-browser itself). The Skia half is
// scripts/native/page-editing-gpu.test.ts; both must end in the same document.
//
//   bunx agent-browser --session <s> open "http://localhost:<port>/?user=E&saver=0&welcome=0"
//   bun docs/repros/page-editing-browser.ts <session> <screenshot dir>
import { $ } from "bun";

const [session, shots] = process.argv.slice(2);
if (!session) throw new Error("Usage: bun docs/repros/page-editing-browser.ts <session> [dir]");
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
const ALT = 1,
  META = 4,
  SHIFT = 8;
const codes: Record<string, number> = {
  ArrowLeft: 37,
  ArrowUp: 38,
  ArrowRight: 39,
  ArrowDown: 40,
  Backspace: 8,
  Escape: 27,
  Enter: 13,
  z: 90,
};
const key = async (name: string, modifiers = 0) => {
  const params = { key: name, code: name, windowsVirtualKeyCode: codes[name], modifiers };
  await send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...params });
  await send("Input.dispatchKeyEvent", { type: "keyUp", ...params });
  await sleep(60);
};
const mouse = async (type: string, x: number, y: number, clickCount = 1, modifiers = 0) => {
  await send("Input.dispatchMouseEvent", {
    type,
    x,
    y,
    button: type === "mouseMoved" ? "none" : "left",
    buttons: type === "mousePressed" ? 1 : 0,
    clickCount,
    modifiers,
  });
};
const click = async (at: { x: number; y: number }, count = 1) => {
  for (let n = 1; n <= count; n++) {
    await mouse("mousePressed", at.x, at.y, n);
    await mouse("mouseReleased", at.x, at.y, n);
  }
  await sleep(150);
};
const read = () => evaluate<{ html: string; selected: string }>("m.read()");
const shot = async (name: string) => {
  if (!shots) return;
  await sleep(300);
  await $`bunx agent-browser --session ${session} screenshot ${shots}/${name}.png`.quiet();
};
const steps: Record<string, unknown> = {};

await evaluate(
  `m.prepare(${JSON.stringify("<h1>Native editing</h1><p>The quick brown fox.</p><p>Last paragraph.</p>")})`,
);
await sleep(500);
await click(await evaluate(`m.point(2, ${"Last paragraph".length})`));
await send("Input.insertText", { text: " typed" });
steps.typed = (await read()).html;
await send("Input.imeSetComposition", { text: "にほ", selectionStart: 2, selectionEnd: 2 });
await shot("browser-editing-ime");
await send("Input.insertText", { text: "日本" });
steps.composed = (await read()).html;
await key("ArrowLeft", ALT | SHIFT);
steps.word = (await read()).selected;
await key("ArrowLeft", ALT | SHIFT);
steps.words = (await read()).selected;
await key("Backspace");
await key("Enter");
await send("Input.insertText", { text: "New line" });
steps.lines = (await read()).html;
await shot("browser-editing-typed");
await key("ArrowUp");
await key("ArrowLeft", META);
await key("ArrowRight", META | SHIFT);
steps.line = (await read()).selected;
await click(await evaluate(`m.point(1, ${"The qu".length})`), 2);
steps.double = (await read()).selected;
await sleep(600);
const from = await evaluate<{ x: number; y: number }>(`m.point(1, ${"The quick ".length})`);
const to = await evaluate<{ x: number; y: number }>(`m.point(2, 4)`);
await mouse("mouseMoved", from.x, from.y);
await mouse("mousePressed", from.x, from.y);
for (let step = 1; step <= 8; step++)
  await mouse(
    "mouseMoved",
    from.x + ((to.x - from.x) * step) / 8,
    from.y + ((to.y - from.y) * step) / 8,
  );
await mouse("mouseReleased", to.x, to.y);
await sleep(150);
steps.drag = (await read()).selected;
await shot("browser-editing-drag");
await key("z", META);
steps.undo = (await read()).html;

// Text drag and drop, as scripts/native/page-drag-gpu.test.ts drives it: a
// press on the selection that moves drags it; Option copies.
await evaluate(`m.prepare(${JSON.stringify("<p>one <b>two</b> three</p><p>last</p>")})`);
await sleep(500);
const drag = async (to: { x: number; y: number }, modifiers = 0, escape = false) => {
  await sleep(600);
  const inside = await evaluate<{ x: number; y: number }>(`m.point(0, 5)`);
  await click(inside, 2);
  await sleep(600);
  await mouse("mouseMoved", inside.x, inside.y);
  await mouse("mousePressed", inside.x, inside.y);
  for (let step = 1; step <= 8; step++)
    await mouse(
      "mouseMoved",
      inside.x + ((to.x - inside.x) * step) / 8,
      inside.y + ((to.y - inside.y) * step) / 8,
    );
  if (escape) await key("Escape");
  await mouse("mouseReleased", to.x, to.y, 1, modifiers);
  await sleep(300);
};
const last = await evaluate<{ x: number; y: number }>(`m.point(1, 4)`);
await drag(last);
steps.dropped = await read();
await shot("browser-drag-dropped");
await key("z", META);
steps.dropUndone = (await read()).html;
await drag(await evaluate<{ x: number; y: number }>(`m.point(0, 0)`), ALT);
steps.dropCopied = (await read()).html;
await evaluate(`m.prepare(${JSON.stringify("<p>one <b>two</b> three</p><p>last</p>")})`);
await sleep(500);
await drag(await evaluate<{ x: number; y: number }>(`m.point(1, 4)`), 0, true);
steps.dropEscaped = (await read()).html;
console.log(JSON.stringify(steps, null, 2));
ws.close();
