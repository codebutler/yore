// Find in browser Page over raw CDP: Cmd+F, type a word, screenshot the marks.
// The Skia half is scripts/native/page-clipboard-gpu.test.ts.
//   bun docs/repros/page-find-browser.ts <agent-browser session> <screenshot dir>
import { $ } from "bun";

const [session, shots] = process.argv.slice(2);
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
  new Promise<unknown>((resolve) => {
    const id = ++sequence;
    ws.addEventListener("message", function on(message) {
      const data = JSON.parse(String(message.data));
      if (data.id !== id) return;
      ws.removeEventListener("message", on);
      resolve(data);
    });
    ws.send(JSON.stringify({ id, method, params }));
  });
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
await send("Runtime.evaluate", {
  expression: `import('/docs/repros/page-editing.mjs').then((m) => m.prepare(${JSON.stringify(
    "<p>Copy <b>this bold</b> word.</p><p>Find the fox, the other fox.</p>",
  )}))`,
  awaitPromise: true,
});
await sleep(600);
const f = { key: "f", code: "KeyF", windowsVirtualKeyCode: 70, modifiers: 4 };
await send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...f });
await send("Input.dispatchKeyEvent", { type: "keyUp", ...f });
await sleep(300);
await send("Input.insertText", { text: "fox" });
await sleep(400);
await $`bunx agent-browser --session ${session} screenshot ${shots}/browser-find.png`.quiet();
ws.close();
