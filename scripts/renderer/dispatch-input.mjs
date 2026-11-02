// Raw CDP only for measured agent-browser 0.38.2 capability gaps:
// one `press` CLI call takes ~140–165 ms here, so it cannot deliver 70 ms
// typing; CLI wheel dispatch uses (0,0), missing the Skia scroller. Navigation,
// page inspection, tracing and screenshots remain agent-browser operations.
import { spawnSync } from "node:child_process";

const [
  session,
  kind,
  value,
  cadenceText = "70",
  xText = "500",
  yText = "400",
  waitForDriver,
  ticksText = "20",
  inFlightText = "1",
] = process.argv.slice(2);
if (!session || !["keys", "wheel"].includes(kind))
  throw new Error(
    "Usage: dispatch-input SESSION keys TEXT [MS] | wheel DELTA [MS X Y wait|now TICKS IN_FLIGHT]",
  );
const cadence = Number(cadenceText);
if (!Number.isFinite(cadence) || cadence < 0 || cadence > 1000) throw new Error("Invalid cadence");
const ticks = Number(ticksText);
if (!Number.isInteger(ticks) || ticks < 1 || ticks > 1000)
  throw new Error("Invalid wheel tick count");
const inFlight = Number(inFlightText);
if (!Number.isInteger(inFlight) || inFlight < 1 || inFlight > 8)
  throw new Error("Wheel input pipeline must contain 1–8 events");
const result = spawnSync(
  "bunx",
  ["agent-browser", "--session", session, "get", "cdp-url", "--json"],
  { encoding: "utf8" },
);
if (result.status) throw new Error(result.stderr || result.stdout);
const envelope = JSON.parse(result.stdout);
if (!envelope.success) throw new Error(envelope.error);
const base = String(envelope.data.cdpUrl ?? envelope.data.url)
  .replace(/^ws/, "http")
  .replace(/\/devtools\/.*$/, "");
const pages = await (await fetch(`${base}/json`)).json();
const page = pages.find((p) => p.type === "page" && /\?user=/.test(p.url));
if (!page) throw new Error("No Yore page in this agent-browser session");
const socket = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  socket.onopen = resolve;
  socket.onerror = reject;
});
let id = 0;
const send = (method, params) =>
  new Promise((resolve, reject) => {
    const sequence = ++id;
    const timer = setTimeout(() => {
      socket.removeEventListener("message", listener);
      reject(new Error("CDP input acknowledgement timed out"));
    }, 10000);
    function listener(message) {
      const response = JSON.parse(message.data);
      if (response.id !== sequence) return;
      clearTimeout(timer);
      socket.removeEventListener("message", listener);
      if (response.error) reject(new Error(response.error.message));
      else resolve(response.result);
    }
    socket.addEventListener("message", listener);
    socket.send(JSON.stringify({ id: sequence, method, params }));
  });
try {
  if (waitForDriver === "wait") {
    console.log("ready");
    await Bun.stdin.text();
  }
  let deadline = performance.now();
  const pending = [];
  let failure;
  const inputs = kind === "keys" ? [...value] : Array.from({ length: ticks });
  for (const key of inputs) {
    if (kind === "keys") {
      if (!/^[a-z]$/.test(key))
        throw new Error("This diagnostic accepts lowercase ASCII letters only");
      const params = {
        key,
        code: `Key${key.toUpperCase()}`,
        windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0),
      };
      await send("Input.dispatchKeyEvent", {
        type: "keyDown",
        text: key,
        unmodifiedText: key,
        ...params,
      });
      await send("Input.dispatchKeyEvent", { type: "keyUp", ...params });
    } else {
      const x = Number(xText),
        y = Number(yText),
        deltaY = Number(value);
      if (![x, y, deltaY].every(Number.isFinite)) throw new Error("Invalid wheel geometry");
      const params = { type: "mouseWheel", x, y, deltaX: 0, deltaY };
      if (inFlight === 1) await send("Input.dispatchMouseEvent", params);
      else {
        // A wheel ack can wait for two display intervals. Bound outstanding
        // commands while allowing actual 60 Hz input, then verify page cadence.
        if (pending.length >= inFlight) await pending.shift();
        if (failure) throw failure;
        pending.push(
          send("Input.dispatchMouseEvent", params).catch((error) => {
            failure ??= error;
          }),
        );
      }
    }
    deadline += cadence;
    await Bun.sleep(Math.max(0, deadline - performance.now()));
  }
  await Promise.all(pending);
  if (failure) throw failure;
} finally {
  socket.close();
}
