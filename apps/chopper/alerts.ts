// Typewriter alert bar. Queue of pending messages; each is rendered
// character-by-character into the bar's textContent. Old messages
// stay until the bar overflows ~80 chars, then get truncated from
// the left so the freshly-typed text always stays on screen.
//
// `onPush` (optional) fires synchronously on every push — used by the
// audio layer to play a "pip" chirp when a new alert arrives, BEFORE
// it starts typing out.

// The bar itself stays with the caller: createAlerts only ever WRITES
// text, so the seam is a `setText` callback rather than an element
// handle — which keeps this file free of any element plumbing.

const CHAR_INTERVAL_MS = 18;
const MAX_LEN = 80;
const PREFIX = ">> ";
const SEPARATOR = "  ..  ";

/** @param {((s: string) => void) | null} setText - writes the bar's text
 *  @param {{ onPush?: (text?: string) => void }} [opts] */
export function createAlerts(
  setText: ((s: string) => void) | null,
  { onPush }: { onPush?: (text?: string) => void } = {},
) {
  // Defensive: if the caller hands us no sink (e.g. template not yet
  // mounted, or a teardown race), return a noop API so callers can wire
  // push/tick unconditionally without null-guarding.
  if (!setText) {
    return {
      push(_text: string) {},
      tick(_now: number) {},
      clear() {},
    };
  }
  // Capture into a const so the null-guard narrowing survives into the
  // closures below (TS doesn't carry a parameter's narrowing into a
  // nested function).
  const write = setText;

  let queue: string[] = [];
  let typing: { acc: number; i: number; text: string } | null = null; // { text, i, acc }
  let visible = "";
  let lastT = performance.now();

  function push(text: string) {
    queue.push(String(text).toUpperCase());
    if (typeof onPush === "function") onPush(text);
  }

  function tick(now: number) {
    const dt = now - lastT;
    lastT = now;
    if (!typing && queue.length) {
      typing = { text: PREFIX + queue.shift(), i: 0, acc: 0 };
    }
    if (typing) {
      typing.acc += dt;
      while (typing.acc >= CHAR_INTERVAL_MS && typing.i < typing.text.length) {
        visible += typing.text[typing.i++];
        typing.acc -= CHAR_INTERVAL_MS;
      }
      if (typing.i >= typing.text.length) {
        typing = null;
        visible += SEPARATOR;
      }
      // Truncate from the LEFT so the freshest typed chars stay visible.
      if (visible.length > MAX_LEN) visible = visible.slice(-MAX_LEN);
      write(visible);
    }
  }

  function clear() {
    queue = [];
    typing = null;
    visible = "";
    write("");
  }

  return { push, tick, clear };
}
