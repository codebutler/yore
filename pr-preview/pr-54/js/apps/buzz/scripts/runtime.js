// Per-script Wren VM wrapper. loadScript(name, source) creates a fresh,
// isolated VM, registers a host method table that the prelude calls into,
// runs the prelude + user source, and returns a handle with fire() +
// dispose(). Events are dispatched in two phases: the registry stashes
// the current event in this module via setEvent(), then calls
// script.fire("text") for each loaded script — the script's prelude
// __fire walks its handler list and any block that reads Chat.chan /
// Chat.nick / Chat.text picks up the stashed values via Host.call.

import { createVM } from "../../../wren/index.js";
import { current as currentIdentity } from "../../../identity.js";
import { sendChatMessage } from "../rooms.js";
import { PRELUDE } from "./prelude.js";
import { append as consoleAppend } from "./console.js";

// "Current event" — the event currently being dispatched. Set by the
// registry around each fire() call. All script VMs share this one slot
// because the JS event loop is single-threaded and we drive one event
// to completion across all subscribed scripts before moving on.
let _currentEvent = null;

export function setEvent(evt) {
  _currentEvent = evt;
}

export function clearEvent() {
  _currentEvent = null;
}

// "Current alias" — set by the registry around each runAlias() call.
// Carries the chan the user typed in and the parsed args; reads through
// Chat.chan / Chat.arg / Chat.argCount Host.call getters.
let _currentAlias = null;

export function setAlias(a) {
  _currentAlias = a;
}

export function clearAlias() {
  _currentAlias = null;
}

/**
 * @param {string} name script display name (used in log prefixes)
 * @param {string} source Wren source to run after the prelude
 */
export async function loadScript(name, source) {
  const aliases = new Set();

  const methods = {
    msg: async (a) => {
      const i = a.indexOf("\n");
      if (i < 0) return "";
      const chan = a.slice(0, i);
      const text = a.slice(i + 1);
      try {
        await sendChatMessage(chan, text);
      } catch (e) {
        console.warn(`[script:${name}] msg failed:`, e);
      }
      return "";
    },
    // No real CTCP-ACTION wire format in our protocol; render as "* text"
    // (italic) so /me-style scripts look distinct. mIRC convention.
    action: async (a) => {
      const i = a.indexOf("\n");
      if (i < 0) return "";
      const chan = a.slice(0, i);
      const text = a.slice(i + 1);
      try {
        await sendChatMessage(chan, "* " + text, { italic: true });
      } catch (e) {
        console.warn(`[script:${name}] action failed:`, e);
      }
      return "";
    },
    random: (a) => {
      const [lo, hi] = a.split("\n").map(Number);
      const min = Math.min(lo, hi);
      const max = Math.max(lo, hi);
      return String(min + Math.floor(Math.random() * (max - min + 1)));
    },
    print: (s) => {
      consoleAppend(name, String(s));
      return "";
    },
    registerAlias: (n) => {
      aliases.add(n);
      return "";
    },
    me: () => currentIdentity()?.screenName ?? "",
    // chan reads from whichever dispatch slot is active (event or alias)
    chan: () => _currentEvent?.chan ?? _currentAlias?.chan ?? "",
    nick: () => _currentEvent?.nick ?? "",
    text: () => _currentEvent?.text ?? "",
    arg: (i) => _currentAlias?.args?.[Number(i)] ?? "",
    argCount: () => String(_currentAlias?.args?.length ?? 0),
  };

  const vm = await createVM({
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
    fire: (event) => vm.interpret(`Chat.dispatch_("${event}")`),
    runAlias: (aliasName) => vm.interpret(`Chat.runAlias_("${aliasName}")`),
    dispose: () => vm.dispose(),
  };
}
