// Per-script Wren VM wrapper. loadScript(name, source) creates a fresh,
// isolated VM, registers a host method table that the prelude calls into,
// runs the prelude + user source, and returns a handle with a dispose().
// Step 1 surface: Chat.msg + Sys.print only. Events, aliases, and the
// identifier getters layer on in subsequent steps.

import { createVM } from "../../../wren/index.js";
import { sendChatMessage } from "../rooms.js";
import { PRELUDE } from "./prelude.js";

/**
 * @param {string} name script display name (used in log prefixes)
 * @param {string} source Wren source to run after the prelude
 */
export async function loadScript(name, source) {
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
    print: (s) => {
      console.log(`[script:${name}]`, s);
      return "";
    },
  };

  const vm = await createVM({
    methods,
    write: (s) => {
      const trimmed = s.replace(/\n$/, "");
      if (trimmed) console.log(`[script:${name}]`, trimmed);
    },
    onError: (_type, module, line, message) => {
      console.error(`[script:${name}] ${module}:${line}: ${message}`);
    },
  });

  await vm.interpret(PRELUDE);
  await vm.interpret(source);

  return {
    name,
    vm,
    dispose: () => vm.dispose(),
  };
}
