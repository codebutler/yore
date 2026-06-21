// Per-script Wren VM wrapper. loadScript(name, source) creates a fresh,
// isolated VM with the pc stdlib (so scripts get JSON, VFS, Dialog, App,
// Bus, … for free), registers the Pager-specific "chat.*" host methods the
// prelude calls into, runs the prelude + user source, and returns a handle
// with runAlias() + dispose(). Chat events are NOT dispatched here — the
// prelude's Chat.on subscribes via the stdlib Bus bridge to the pager.*
// topics rooms.js emits, and the bridge delivers each payload directly to
// the handler closure inside the VM.

import { createVM } from "../../../wren/index.js";
import { current as currentIdentity } from "../../../identity.js";
import { requestAttention } from "../../../window-actions.js";
import { beep } from "../../../audio.js";
import { sendChatMessage, localEcho } from "../rooms.js";
import { PRELUDE } from "./prelude.js";
import { append as consoleAppend } from "./console.js";

// Outbound rate limit: cap per-script Chat.msg + Chat.action calls.
// A runaway script that does Chat.on("text") { Chat.msg(...) } at full
// tilt would otherwise flood the channel and trip our peers' flood
// kicks. 5 sends in a sliding 2-second window is comfortable for
// normal use (a quiz bot answering instantly), aggressive for spam.
const SEND_WINDOW_MS = 2000;
const SEND_BUDGET = 5;

function shouldRateLimit(times) {
  const now = Date.now();
  while (times.length > 0 && now - times[0] > SEND_WINDOW_MS) times.shift();
  if (times.length >= SEND_BUDGET) return true;
  times.push(now);
  return false;
}

function flashChannel(chan) {
  // Channel windows are named "#slug" (the title mountWindow stamps).
  const name = chan.startsWith("#") ? chan : "#" + chan;
  const win = document.querySelector(`cb-window[app="pager"][name="${CSS.escape(name)}"]`);
  if (win) requestAttention(/** @type {HTMLElement} */ (win));
}

// Embed a JS value as a Wren string literal carrying its JSON encoding
// (the same double-stringify + \%-escape the bus bridge uses — Wren
// interpolates %(...) inside string literals, and alias args are
// user-typed text).
function wrenJsonLiteral(value) {
  return wrenStr(JSON.stringify(value));
}

// Embed a JS string as a plain Wren string literal.
function wrenStr(s) {
  return JSON.stringify(s).replace(/%/g, "\\%");
}

/**
 * @param {string} name script display name (used in log prefixes)
 * @param {string} source Wren source to run after the prelude
 */
export async function loadScript(name, source) {
  const aliases = new Set();
  const sendTimes = []; // sliding window for shouldRateLimit

  // Pager-specific host methods, on the stdlib Host.callJSON envelope:
  // each receives a JSON-encoded arg string and returns a JSON-encoded
  // result string.
  const methods = {
    "chat.msg": async (json) => {
      const { chan, text } = JSON.parse(json);
      if (shouldRateLimit(sendTimes)) {
        consoleAppend(name, "rate-limited (msg dropped)", true);
        return "null";
      }
      try {
        await sendChatMessage(chan, text);
      } catch (e) {
        console.warn(`[script:${name}] msg failed:`, e);
      }
      return "null";
    },
    // No real CTCP-ACTION wire format in our protocol; render as "* text"
    // (italic) so /me-style scripts look distinct. mIRC convention.
    "chat.action": async (json) => {
      const { chan, text } = JSON.parse(json);
      if (shouldRateLimit(sendTimes)) {
        consoleAppend(name, "rate-limited (action dropped)", true);
        return "null";
      }
      try {
        await sendChatMessage(chan, "* " + text, { italic: true });
      } catch (e) {
        console.warn(`[script:${name}] action failed:`, e);
      }
      return "null";
    },
    // Local-only line (mIRC /echo) — never hits the wire, so no rate limit.
    "chat.echo": async (json) => {
      const { chan, text } = JSON.parse(json);
      try {
        await localEcho(chan, text);
      } catch (e) {
        console.warn(`[script:${name}] echo failed:`, e);
      }
      return "null";
    },
    "chat.beep": () => {
      beep();
      return "null";
    },
    "chat.flash": (json) => {
      flashChannel(JSON.parse(json));
      return "null";
    },
    "chat.random": (json) => {
      const { lo, hi } = JSON.parse(json);
      const min = Math.min(lo, hi);
      const max = Math.max(lo, hi);
      return JSON.stringify(min + Math.floor(Math.random() * (max - min + 1)));
    },
    "chat.registerAlias": (json) => {
      aliases.add(JSON.parse(json));
      return "null";
    },
    "chat.me": () => JSON.stringify(currentIdentity()?.screenName ?? ""),
  };

  const vm = await createVM({
    stdlib: true,
    methods,
    write: (s) => {
      const trimmed = s.replace(/\n$/, "");
      if (trimmed) consoleAppend(name, trimmed);
    },
    onError: (_type, module, line, message) => {
      consoleAppend(name, `${module}:${line}: ${message}`, true);
    },
  });

  await vm.interpret(PRELUDE);
  await vm.interpret(source);

  return {
    name,
    vm,
    aliases,
    runAlias: (aliasName, chan, args) =>
      vm.interpret(`Chat.runAlias_(${wrenStr(aliasName)}, ${wrenJsonLiteral({ chan, args })})`),
    dispose: () => vm.dispose(),
  };
}
