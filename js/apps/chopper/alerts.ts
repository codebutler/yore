// Typewriter alert bar. Queue of pending messages; each is rendered
// character-by-character into the bar's textContent. Old messages
// stay until the bar overflows ~80 chars, then get truncated from
// the left so the freshly-typed text always stays on screen.
//
// `onPush` (optional) fires synchronously on every push — used by the
// audio layer to play a "pip" chirp when a new alert arrives, BEFORE
// it starts typing out.

const CHAR_INTERVAL_MS = 18;
const MAX_LEN = 80;
const PREFIX = ">> ";
const SEPARATOR = "  ..  ";

/** @param {unknown} barEl — opaque handle to the alert bar element
 *  @param {{ onPush?: (text?: string) => void; setText?: (text: string) => void }} [opts] */
export function createAlerts(
  barEl: unknown,
  {
    onPush,
    setText,
  }: {
    onPush?: (text?: string) => void;
    setText?: (text: string) => void;
  } = {},
) {
  // Defensive: if the caller hands us a missing element (e.g. template
  // not yet mounted, or a teardown race), return a noop API so callers
  // can wire push/tick unconditionally without null-guarding.
  if (!barEl || !setText) {
    return {
      push(_text: string) {},
      tick(_now: number) {},
      clear() {},
    };
  }

  const setTextFn = setText as (text: string) => void;
  let queue: string[] = [];
  let typing: { acc: number; i: number; text: string } | null = null;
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
      setTextFn(visible);
    }
  }

  function clear() {
    queue = [];
    typing = null;
    visible = "";
    setTextFn("");
  }

  return { push, tick, clear };
}
