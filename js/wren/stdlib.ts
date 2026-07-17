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
//   VFS            — read/write (text) + readBlob/writeBin (binary, via
//                    Host.callBin) /list/stat/mkdir/moveToTrash
//   Dialog         — alert/confirm/prompt, suspends the fiber
//   Clipboard      — read/write
//   Time           — now (epoch ms), sleep (suspends the fiber)
//   App            — list/launch/activate/quit/show/hide/windows + tell —
//                    cross-app automation. See docs/cross-app-scripting.md.
//   Bus            — on/off/emit/onAny — subscribe to system events
//                    (window.*, vfs.*, app.changed) and broadcast to
//                    other scripts. Same doc.
//   FolderAction   — watch(path, handlers) — folder-action sugar over
//                    Bus.on("vfs.*") filtered by path prefix. Same doc.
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
// BusDispatch_, FolderAction, FolderActionHandle_) are reserved in any
// script that opts in.

import { stat, readBlob, write, list, mkdir, moveToTrash } from "../vfs/index.ts";
import { alertDialog, confirmDialog, promptDialog } from "../dialog.ts";
import * as registry from "../app-registry.ts";
import { activateWindow } from "../windows.ts";
import { restoreWindow } from "../window-actions.ts";
import { clampToViewport, frontmostWindow } from "../window-manager/index.ts";
import { on as busOn, emit as busEmit } from "../bus.ts";
import { createAppDispatcher } from "./app-dispatch.ts";
import { createBusBridge, BusError } from "./bus-bridge.ts";
import { PUBLIC_TOPICS, isPublicTopic, isEmittableByScript } from "../scripting/system-events.ts";
import { getVerbDecl, validateArgs, synthesizeAppClasses } from "../scripting/dictionary.ts";
import { safeJsonable } from "../scripting/safe-jsonable.ts";
import { createScriptPermissionGate } from "../scripting/permissions.ts";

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
  "folder-action.wren",
];

// Glue between the JS app-dispatcher and the host-call envelope. Each
// "app.*" method JSON-decodes its arg, runs the dispatch, and JSON-encodes
// either the result OR a {__appErr:{code,message}} envelope that App.wren
// translates into Fiber.abort.
function appMethods() {
  const dispatch = createAppDispatcher({
    registry,
    wm: { activateWindow, restoreWindow, frontmostWindow, clampToViewport },
    serialize: safeJsonable,
    dictionary: { getVerbDecl, validateArgs },
    // First-use "Allow scripts to control <App>?" prompt (issue #66).
    // One gate per VM, so an "Once" grant covers the rest of this run.
    checkPermission: createScriptPermissionGate().check,
  });

  const wrap = (fn: { (): Promise<{ id: string; label: any; kind: any; category: any; icon: any; isRunning: boolean; }[]>; (j: any): Promise<boolean>; (j: any): Promise<boolean>; (j: any): Promise<any>; (j: any): Promise<any>; (j: any): Promise<any>; (j: any): Promise<any>; (j: any): Promise<any>; (j: any): Promise<any>; (j: any): Promise<any>; (j: any): Promise<any>; (j: any): Promise<any>; (j: any): Promise<any>; (j: any): Promise<{ id: any; app: any; label: any; group: any; minimized: boolean; focused: boolean; bounds: number[]; }>; (j: any): Promise<any>; (j: any): Promise<{ id: any; app: any; label: any; group: any; minimized: boolean; focused: boolean; bounds: number[]; }>; (arg0: any): any; }) => async (json: any) => {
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
    "app.exists": wrap(async (j: string) => dispatch.exists(JSON.parse(j))),
    "app.isRunning": wrap(async (j: string) => dispatch.isRunning(JSON.parse(j))),
    "app.launch": wrap(async (j: string) => {
      await dispatch.launch(JSON.parse(j));
      return null;
    }),
    "app.activate": wrap(async (j: string) => {
      await dispatch.activate(JSON.parse(j));
      return null;
    }),
    "app.quit": wrap(async (j: string) => {
      await dispatch.quit(JSON.parse(j));
      return null;
    }),
    "app.kill": wrap(async (j: string) => {
      await dispatch.kill(JSON.parse(j));
      return null;
    }),
    "app.show": wrap(async (j: string) => {
      await dispatch.show(JSON.parse(j));
      return null;
    }),
    "app.hide": wrap(async (j: string) => {
      await dispatch.hide(JSON.parse(j));
      return null;
    }),
    "app.isVisible": wrap(async (j: string) => dispatch.isVisible(JSON.parse(j))),
    "app.windows": wrap(async (j: string) => dispatch.windows(JSON.parse(j))),
    "app.windowCount": wrap(async (j: string) => dispatch.windowCount(JSON.parse(j))),
    "app.tell": wrap(async (j: string) => {
      const { app, verb, args, opts } = JSON.parse(j);
      return await dispatch.tell(app, verb, args, opts ?? null);
    }),
    "window.get": wrap(async (j: string) => dispatch.getWindow(JSON.parse(j))),
    "window.act": wrap(async (j: string) => {
      const { ref, method } = JSON.parse(j);
      await dispatch.actOnWindow(ref, method);
      return null;
    }),
    "window.set": wrap(async (j: string) => {
      const { ref, prop, value } = JSON.parse(j);
      return await dispatch.setWindowProp(ref, prop, value);
    }),
  };
}

let cachedSource: string = null;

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
function busMethods(vmRef: { vm: { interpret: (arg0: string) => Promise<number>; }; disposers: (() => void)[]; }) {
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

  const wrap = (fn: { (j: any): Promise<any>; (j: any): Promise<any>; (): Promise<any>; (j: any): Promise<any>; (j: any): Promise<any>; (arg0: any): any; }) => async (json: any) => {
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
    "bus.on": wrap(async (j: string) => {
      const { topic, id } = JSON.parse(j);
      bridge.on(topic, id);
      return null;
    }),
    "bus.off": wrap(async (j: string) => {
      bridge.off(JSON.parse(j));
      return null;
    }),
    "bus.offAll": wrap(async () => {
      bridge.offAll();
      return null;
    }),
    "bus.emit": wrap(async (j: string) => {
      const { topic, payload } = JSON.parse(j);
      bridge.emit(topic, payload);
      return null;
    }),
    "bus.onAny": wrap(async (j: string) => {
      const { id } = JSON.parse(j);
      bridge.onAny(id);
      return null;
    }),
  };
}

// Each method receives a string (the JSON-encoded arg from Host.callJSON)
// and returns a string (the JSON-encoded result Wren will parse). VFS.read
// goes through readBlob().text() — text records only; binary records ride
// the callBin path (stdlibBinMethods below) as raw bytes.
//
// `opts.vmRef` is required for the Bus namespace (subscriptions need a
// per-VM cleanup hook on dispose); appMethods doesn't need it.
export function stdlibMethods(opts = {}) {
  return {
    ...appMethods(),
    ...busMethods(opts.vmRef),

    "vfs.read": async (json: string) => {
      const path = JSON.parse(json);
      const blob = await readBlob(path);
      return JSON.stringify(await blob.text());
    },
    "vfs.write": async (json: string) => {
      const { path, body } = JSON.parse(json);
      const entry = await write(path, { type: "txt", creator: "script", body });
      return JSON.stringify({ path: entry.path, id: entry.id });
    },
    "vfs.list": async (json: string) => {
      const path = JSON.parse(json);
      const entries = await list(path);
      return JSON.stringify(
        entries.map((e) => ({ path: e.path, name: e.name, type: e.type, id: e.id })),
      );
    },
    "vfs.stat": async (json: string) => {
      const path = JSON.parse(json);
      const s = await stat(path).catch(() => null);
      return JSON.stringify(s ? { path: s.path, type: s.type, id: s.id } : null);
    },
    "vfs.exists": async (json: string) => {
      const path = JSON.parse(json);
      const s = await stat(path).catch(() => null);
      return JSON.stringify(!!s);
    },
    "vfs.mkdir": async (json: string) => {
      const path = JSON.parse(json);
      await mkdir(path);
      return JSON.stringify(null);
    },
    "vfs.moveToTrash": async (json: string) => {
      const path = JSON.parse(json);
      await moveToTrash(path);
      return JSON.stringify(null);
    },

    "dialog.alert": async (json: string) => {
      const { message, title } = JSON.parse(json);
      await alertDialog(message, title ? { title } : undefined);
      return JSON.stringify(null);
    },
    "dialog.confirm": async (json: string) => {
      const { message, title } = JSON.parse(json);
      const ok = await confirmDialog(message, title ? { title } : undefined);
      return JSON.stringify(!!ok);
    },
    "dialog.prompt": async (json: string) => {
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
    "clipboard.write": async (json: string) => {
      const text = JSON.parse(json);
      await navigator.clipboard.writeText(String(text));
      return JSON.stringify(null);
    },

    "time.now": async () => JSON.stringify(Date.now()),
    "time.sleep": async (json: string) => {
      const ms = JSON.parse(json);
      await new Promise((r) => setTimeout(r, Math.max(0, Number(ms) || 0)));
      return JSON.stringify(null);
    },
  };
}

const MIME_BY_EXT = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  mid: "audio/midi",
  midi: "audio/midi",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  mp4: "video/mp4",
  webm: "video/webm",
  pdf: "application/pdf",
};

function mimeForPath(path: string) {
  const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase();
  return (ext && MIME_BY_EXT[ext]) || "application/octet-stream";
}

// Binary host methods — the Host.callBin side of the bridge. Each receives
// the arg as a Uint8Array and returns Uint8Array | string | null (strings
// are UTF-8 encoded by the bridge). See js/wren/stdlib/vfs.wren for the
// writeBin wire format (JSON path + "\n" + raw bytes).
export function stdlibBinMethods() {
  const td = new TextDecoder();
  return {
    "vfs.readBlob": async (bytes: AllowSharedBufferSource) => {
      const path = td.decode(bytes);
      const blob = await readBlob(path);
      return new Uint8Array(await blob.arrayBuffer());
    },
    "vfs.writeBin": async (bytes: { indexOf: (arg0: number) => any; subarray: (arg0: number, arg1: any) => AllowSharedBufferSource; slice: (arg0: any) => any; }) => {
      const nl = bytes.indexOf(0x0a);
      if (nl < 0) throw new Error("vfs.writeBin: malformed payload (no header separator)");
      const path = JSON.parse(td.decode(bytes.subarray(0, nl)));
      const body = bytes.slice(nl + 1);
      const mime = mimeForPath(path);
      const entry = await write(path, {
        type: "file",
        creator: "script",
        blob: new Blob([body], { type: mime }),
        mime,
        size: body.byteLength,
      });
      return JSON.stringify({ path: entry.path, id: entry.id });
    },
  };
}
