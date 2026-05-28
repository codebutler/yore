// Optional Wren standard library — loaded into a VM at create time when
// `createVM({ stdlib: true })`. Default off so existing apps (slide,
// buzz, surf, weave) that register their own `__Host.call` methods stay
// unchanged.
//
// What ships:
//   Host.callJSON  — typed-arg variant of the foreign Host.call
//   JSON           — pure-Wren parser + stringifier (brandly/wren-json, MIT)
//   Ensure         — argument validators (wren-console, MIT)
//   Runtime        — version + capability metadata
//   VFS            — read/write/list/stat/mkdir/moveToTrash, text-only
//   Dialog         — alert/confirm/prompt, suspends the fiber
//   Clipboard      — read/write
//   Time           — now (epoch ms), sleep (suspends the fiber)
//   App            — list/launch/activate/quit/show/hide/windows + tell —
//                    cross-app automation. See docs/cross-app-scripting.md.
//   Bus            — on/off/emit/onAny — subscribe to system events
//                    (window.*, vfs.*, app.changed) and broadcast to
//                    other scripts. Same doc.
//
// Every typed call funnels through Host.callJSON(name, arg) → the JS
// method registered under the same dotted name (e.g. "vfs.read") does
// JSON.parse(arg), does its work, returns JSON.stringify(result). The
// existing raw-string Host.call path is untouched.
//
// The Wren sources are static files under stdlib/, fetched once on first
// VM creation and cached. There's no module loader on the C side, so all
// stdlib classes are interpreted into the VM's "main" module before the
// caller's source runs — concretely that means stdlib class names
// (Host, JSON, Ensure, Runtime, VFS, Dialog, Clipboard, Time, App, Bus,
// BusDispatch_) are reserved in any script that opts in.

import { stat, readBlob, write, list, mkdir, moveToTrash } from "../vfs/index.js";
import { alertDialog, confirmDialog, promptDialog } from "../dialog.js";
import * as registry from "../app-registry.js";
import { activateWindow } from "../windows.js";
import { on as busOn, emit as busEmit } from "../bus.js";
import { createAppDispatcher, DispatchError } from "./app-dispatch.js";
import { createBusBridge, BusError } from "./bus-bridge.js";
import {
  PUBLIC_TOPICS,
  isPublicTopic,
  isEmittableByScript,
} from "../scripting/system-events.js";
import {
  getVerbDecl,
  validateArgs,
  synthesizeAppClasses,
} from "../scripting/dictionary.js";

const STDLIB_FILES = [
  "host.wren",
  "json.wren",
  "ensure.wren",
  "runtime.wren",
  "vfs.wren",
  "dialog.wren",
  "clipboard.wren",
  "time.wren",
  "app.wren",
  "bus.wren",
];

// Drop non-JSONable shapes (DOM nodes, functions, cycles) so a verb's
// return value can cross the Wren bridge without exploding. Replacer
// returns `undefined` for the offending values so JSON.stringify omits
// them.
function jsonReplacer(_key, value) {
  if (value == null) return value;
  if (value instanceof Element || value instanceof Node) return undefined;
  if (typeof value === "function") return undefined;
  if (typeof value === "bigint") return value.toString();
  return value;
}

function safeJsonable(value) {
  try {
    return JSON.parse(JSON.stringify(value, jsonReplacer));
  } catch {
    return null;
  }
}

// Glue between the JS app-dispatcher and the host-call envelope. Each
// "app.*" method JSON-decodes its arg, runs the dispatch, and JSON-encodes
// either the result OR a {__appErr:{code,message}} envelope that App.wren
// translates into Fiber.abort.
function appMethods() {
  const dispatch = createAppDispatcher({
    registry,
    wm: { activateWindow },
    serialize: safeJsonable,
    dictionary: { getVerbDecl, validateArgs },
  });

  const wrap = (fn) => async (json) => {
    try {
      const result = await fn(json);
      return JSON.stringify(result == null ? null : result);
    } catch (e) {
      // Any error with a `.code` string property (DispatchError, BusError,
      // ValidationError) surfaces that code; otherwise UNKNOWN.
      const code = typeof e?.code === "string" ? e.code : "UNKNOWN";
      const message = e && e.message ? String(e.message) : String(e);
      return JSON.stringify({ __appErr: { code, message } });
    }
  };

  return {
    "app.list": wrap(async () => dispatch.listApps()),
    "app.exists": wrap(async (j) => dispatch.exists(JSON.parse(j))),
    "app.isRunning": wrap(async (j) => dispatch.isRunning(JSON.parse(j))),
    "app.launch": wrap(async (j) => {
      await dispatch.launch(JSON.parse(j));
      return null;
    }),
    "app.activate": wrap(async (j) => {
      await dispatch.activate(JSON.parse(j));
      return null;
    }),
    "app.quit": wrap(async (j) => {
      await dispatch.quit(JSON.parse(j));
      return null;
    }),
    "app.kill": wrap(async (j) => {
      dispatch.kill(JSON.parse(j));
      return null;
    }),
    "app.show": wrap(async (j) => {
      await dispatch.show(JSON.parse(j));
      return null;
    }),
    "app.hide": wrap(async (j) => {
      await dispatch.hide(JSON.parse(j));
      return null;
    }),
    "app.isVisible": wrap(async (j) => dispatch.isVisible(JSON.parse(j))),
    "app.windows": wrap(async (j) => dispatch.windows(JSON.parse(j))),
    "app.windowCount": wrap(async (j) => dispatch.windowCount(JSON.parse(j))),
    "app.tell": wrap(async (j) => {
      const { app, verb, args } = JSON.parse(j);
      return await dispatch.tell(app, verb, args);
    }),
    "window.get": wrap(async (j) => dispatch.getWindow(JSON.parse(j))),
    "window.act": wrap(async (j) => {
      const { ref, method } = JSON.parse(j);
      await dispatch.actOnWindow(ref, method);
      return null;
    }),
  };
}

let cachedSource = null;

export async function loadStdlibSource() {
  if (cachedSource) return cachedSource;
  const base = new URL("./stdlib/", import.meta.url);
  const parts = await Promise.all(
    STDLIB_FILES.map((f) =>
      fetch(new URL(f, base)).then((r) => {
        if (!r.ok) throw new Error(`wren stdlib: ${f} ${r.status}`);
        return r.text();
      }),
    ),
  );
  // Append synthesized per-app classes — one class per manifest with a
  // `verbs:` block. Boot-time collision detection lives inside
  // synthesizeAppClasses (loud failure beats silent stomp, decision §16.4).
  parts.push(synthesizeAppClasses(registry.APPS));
  cachedSource = parts.join("\n");
  return cachedSource;
}

// Glue between the JS bus-bridge and the host-call envelope. Same
// wrap/error pattern as appMethods; per-VM cleanup hangs off vmRef.disposers
// so Bus.on subscriptions get released on vm.dispose().
function busMethods(vmRef) {
  if (!vmRef) {
    // Legacy `stdlibMethods()` callers (none today) won't get the Bus
    // namespace. Bus.on from Wren would fail with UNKNOWN host method,
    // which the existing call() bridge translates to "" — not ideal but
    // safe. Modern callers pass vmRef.
    return {};
  }

  const bridge = createBusBridge({
    vmInterpret: (src) => vmRef.vm.interpret(src),
    bus: { on: busOn, emit: busEmit },
    isPublic: isPublicTopic,
    isEmittable: isEmittableByScript,
    sanitize: safeJsonable,
  });
  bridge.setPublicTopicsIterable(() => Object.keys(PUBLIC_TOPICS));

  vmRef.disposers.push(() => bridge.dispose());

  const wrap = (fn) => async (json) => {
    try {
      const result = await fn(json);
      return JSON.stringify(result == null ? null : result);
    } catch (e) {
      const code = e instanceof BusError ? e.code : "UNKNOWN";
      const message = e && e.message ? String(e.message) : String(e);
      return JSON.stringify({ __appErr: { code, message } });
    }
  };

  return {
    "bus.on": wrap(async (j) => {
      const { topic, id } = JSON.parse(j);
      bridge.on(topic, id);
      return null;
    }),
    "bus.off": wrap(async (j) => {
      bridge.off(JSON.parse(j));
      return null;
    }),
    "bus.offAll": wrap(async () => {
      bridge.offAll();
      return null;
    }),
    "bus.emit": wrap(async (j) => {
      const { topic, payload } = JSON.parse(j);
      bridge.emit(topic, payload);
      return null;
    }),
    "bus.onAny": wrap(async (j) => {
      const { id } = JSON.parse(j);
      bridge.onAny(id);
      return null;
    }),
  };
}

// Each method receives a string (the JSON-encoded arg from Host.callJSON)
// and returns a string (the JSON-encoded result Wren will parse). For VFS
// reads we always go through readBlob().text() — binary records would
// stringify as base64 garbage. See FUTURE.md for the planned callBin path.
//
// `opts.vmRef` is required for the Bus namespace (subscriptions need a
// per-VM cleanup hook on dispose); appMethods doesn't need it.
export function stdlibMethods(opts = {}) {
  return {
    ...appMethods(),
    ...busMethods(opts.vmRef),

    "vfs.read": async (json) => {
      const path = JSON.parse(json);
      const blob = await readBlob(path);
      return JSON.stringify(await blob.text());
    },
    "vfs.write": async (json) => {
      const { path, body } = JSON.parse(json);
      const entry = await write(path, { type: "txt", creator: "script", body });
      return JSON.stringify({ path: entry.path, id: entry.id });
    },
    "vfs.list": async (json) => {
      const path = JSON.parse(json);
      const entries = await list(path);
      return JSON.stringify(
        entries.map((e) => ({ path: e.path, name: e.name, type: e.type, id: e.id })),
      );
    },
    "vfs.stat": async (json) => {
      const path = JSON.parse(json);
      const s = await stat(path).catch(() => null);
      return JSON.stringify(s ? { path: s.path, type: s.type, id: s.id } : null);
    },
    "vfs.exists": async (json) => {
      const path = JSON.parse(json);
      const s = await stat(path).catch(() => null);
      return JSON.stringify(!!s);
    },
    "vfs.mkdir": async (json) => {
      const path = JSON.parse(json);
      await mkdir(path);
      return JSON.stringify(null);
    },
    "vfs.moveToTrash": async (json) => {
      const path = JSON.parse(json);
      await moveToTrash(path);
      return JSON.stringify(null);
    },

    "dialog.alert": async (json) => {
      const { message, title } = JSON.parse(json);
      await alertDialog(message, title ? { title } : undefined);
      return JSON.stringify(null);
    },
    "dialog.confirm": async (json) => {
      const { message, title } = JSON.parse(json);
      const ok = await confirmDialog(message, title ? { title } : undefined);
      return JSON.stringify(!!ok);
    },
    "dialog.prompt": async (json) => {
      const { message, default: def, title } = JSON.parse(json);
      const opts = {};
      if (def != null) opts.defaultValue = def;
      if (title) opts.title = title;
      const r = await promptDialog(message, Object.keys(opts).length ? opts : undefined);
      return JSON.stringify(r);
    },

    "clipboard.read": async () => {
      const t = await navigator.clipboard.readText();
      return JSON.stringify(t);
    },
    "clipboard.write": async (json) => {
      const text = JSON.parse(json);
      await navigator.clipboard.writeText(String(text));
      return JSON.stringify(null);
    },

    "time.now": async () => JSON.stringify(Date.now()),
    "time.sleep": async (json) => {
      const ms = JSON.parse(json);
      await new Promise((r) => setTimeout(r, Math.max(0, Number(ms) || 0)));
      return JSON.stringify(null);
    },
  };
}
