// Optional Wren standard library — loaded into a VM at create time when
// `createVM({ stdlib: true })`. Default off so existing apps (slide,
// buzz, surf, spin) that register their own `__Host.call` methods stay
// unchanged.
//
// What ships:
//   Host.callJSON  — typed-arg variant of the foreign Host.call
//   JSON           — pure-Wren parser + stringifier (brandly/wren-json, MIT)
//   Ensure         — argument validators (wren-console, MIT)
//   Runtime        — version + capability metadata
//   VFS, Clipboard — generated from binding descriptors (stdlib/vfs.ts,
//                    stdlib/clipboard.ts; implementations in *.host.ts). See
//                    js/wren/bindings/ and docs/wren/SIGNATURES.md.
//   Dialog         — alert/confirm/prompt/show, openFile/saveFile,
//                    pickColor/pickFont (generated: stdlib/dialog.ts)
//   Font           — an immutable font value (generated: stdlib/font.ts)
//   Timer          — every/after a block (generated: stdlib/timer.ts)
//   Date           — Date.now(), the local date in one call (stdlib/date.ts)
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
// The hand-written Wren sources are static files under stdlib/, fetched once
// on first VM creation and cached; the generated classes are emitted from
// their descriptors and appended. There's no module loader on the C side, so all
// stdlib classes are interpreted into the VM's "main" module before the
// caller's source runs — concretely that means stdlib class names
// (Host, JSON, Ensure, Runtime, VFS, Dialog, Clipboard, Time, App, Bus,
// BusDispatch_, FolderAction, FolderActionHandle_) are reserved in any
// script that opts in.

import { hostSource } from "./host-source.ts";
import { dialogHost } from "./stdlib/dialog.host.ts";
import { dateHost } from "./stdlib/date.host.ts";
import { createTimers } from "./stdlib/timer.host.ts";
import { desktopEnvironment } from "../ui-environment.ts";
import * as registry from "../app-registry.ts";
import { activateWindow } from "../window-manager/index.ts";
import { restoreWindow } from "../window-actions.ts";
import { clampToViewport } from "../window-manager/index.ts";
import { frontmostAppWindow } from "../gui-app.ts";
import { on as busOn, emit as busEmit } from "../bus.ts";
import { createAppDispatcher } from "./app-dispatch.ts";
import { createBusBridge, BusError } from "./bus-bridge.ts";
import { PUBLIC_TOPICS, isPublicTopic, isEmittableByScript } from "../scripting/system-events.ts";
import { getVerbDecl, validateArgs, synthesizeAppClasses } from "../scripting/dictionary.ts";
import { safeJsonable } from "../scripting/safe-jsonable.ts";
import { createScriptPermissionGate } from "../scripting/permissions.ts";
import { STDLIB_FILES } from "./stdlib-files.ts";
import { readLocalStorage } from "../../sdk/platform/storage.ts";
import { bindHost, type HostBindings } from "./bindings/dispatch.ts";
import type { ServiceBinding } from "./bindings/define.ts";
import type { VMHosts } from "./types.ts";
import { bindingRuntimeSource, debugDump, emitWren } from "./bindings/emit-wren.ts";
import { STDLIB_SERVICES } from "./stdlib/services.ts";
import { vfsHost } from "./stdlib/vfs.host.ts";
import { clipboardHost } from "./stdlib/clipboard.host.ts";

// Glue between the JS app-dispatcher and the host-call envelope. Each
// "app.*" method JSON-decodes its arg, runs the dispatch, and JSON-encodes
// either the result OR a {__appErr:{code,message}} envelope that App.wren
// translates into Fiber.abort.
function appMethods() {
  const dispatch = createAppDispatcher({
    registry,
    wm: {
      activateWindow,
      restoreWindow,
      frontmostWindow: frontmostAppWindow,
      clampToViewport,
    },
    serialize: safeJsonable,
    dictionary: { getVerbDecl, validateArgs },
    // First-use "Allow scripts to control <App>?" prompt (issue #66).
    // One gate per VM, so an "Once" grant covers the rest of this run.
    checkPermission: createScriptPermissionGate().check,
  });

  const wrap = (fn: (json: string) => Promise<unknown>) => async (json: string) => {
    try {
      const result = await fn(json);
      return JSON.stringify(result == null ? null : result);
    } catch (e) {
      // Any error with a `.code` string property (DispatchError, BusError,
      // ValidationError) surfaces that code; otherwise UNKNOWN.
      const err = e as { code?: unknown; message?: unknown } | null | undefined;
      const code = typeof err?.code === "string" ? err.code : "UNKNOWN";
      const message = err && err.message ? String(err.message) : String(e);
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

let cachedSource: string | null = null;

/** `localStorage["yore.wren.bindingsDebug"]="1"` dumps the generated binding
 *  source, numbered, when the stdlib is first assembled. */
const bindingsDebug = () => readLocalStorage("yore.wren.bindingsDebug") === "1";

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
  // The descriptor-generated services (VFS, Clipboard) and the binding
  // runtime they call back through.
  const generated = bindingRuntimeSource() + emitWren(STDLIB_SERVICES);
  if (bindingsDebug()) console.debug(`[wren-bindings]\n${debugDump(generated)}`);
  parts.push(generated);
  // Append synthesized per-app classes — one class per manifest with a
  // `verbs:` block. Boot-time collision detection lives inside
  // synthesizeAppClasses (loud failure beats silent stomp, decision §16.4).
  parts.push(synthesizeAppClasses(registry.APPS));
  cachedSource = hostSource(true) + "\n" + parts.join("\n");
  return cachedSource;
}

/** The modules a stdlib VM may import, by name. */
export async function loadStdlibModules(): Promise<Record<string, string>> {
  return {};
}

// Glue between the JS bus-bridge and the host-call envelope. Same
// wrap/error pattern as appMethods; per-VM cleanup hangs off vmRef.disposers
// so Bus.on subscriptions get released on vm.dispose().
// The per-VM handle createVM threads through (vm is filled in after the
// VM's closures exist — see js/wren/index.ts).
type VmRefLike = {
  vm: { interpret: (src: string) => Promise<number> } | null;
  /** Interpret stdlib glue as library code (no user-line offset). */
  interpretLibrary: ((src: string) => Promise<number>) | null;
  disposers: Array<() => void>;
};

function busMethods(
  vmRef: VmRefLike | undefined,
): Record<string, (json: string) => Promise<string>> {
  if (!vmRef) {
    // Legacy `stdlibMethods()` callers (none today) won't get the Bus
    // namespace. Bus.on from Wren would fail with UNKNOWN host method,
    // which the existing call() bridge translates to "" — not ideal but
    // safe. Modern callers pass vmRef.
    return {};
  }

  const bridge = createBusBridge({
    // Filled in by createVM before any script can run.
    vmInterpret: (src) => vmRef.interpretLibrary!(src),
    // bus.ts's emit is typed against the union of internal payloads; the
    // bridge's script-facing payloads are sanitized unknowns.
    bus: { on: busOn, emit: busEmit as (topic: string, payload: unknown) => void },
    isPublic: isPublicTopic,
    isEmittable: isEmittableByScript,
    sanitize: safeJsonable,
  });
  bridge.setPublicTopicsIterable(() => Object.keys(PUBLIC_TOPICS));

  vmRef.disposers.push(() => bridge.dispose());

  const wrap = (fn: (json: string) => Promise<unknown>) => async (json: string) => {
    try {
      const result = await fn(json);
      return JSON.stringify(result == null ? null : result);
    } catch (e) {
      const code = e instanceof BusError ? e.code : "UNKNOWN";
      const err = e as { message?: unknown } | null | undefined;
      const message = err && err.message ? String(err.message) : String(e);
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

// The hand-written host methods. Each receives a string (the JSON-encoded arg
// from Host.callJSON) and returns a string (the JSON-encoded result Wren will
// parse). The generated services' methods come from `stdlibBindings`.
//
// `opts.vmRef` is required for the Bus namespace (subscriptions need a
// per-VM cleanup hook on dispose); appMethods doesn't need it.
export function stdlibMethods(opts: { vmRef?: VmRefLike } = {}) {
  return {
    ...appMethods(),
    ...busMethods(opts.vmRef),

    "time.now": async () => JSON.stringify(Date.now()),
    "time.sleep": async (json: string) => {
      const ms = JSON.parse(json);
      await new Promise((r) => setTimeout(r, Math.max(0, Number(ms) || 0)));
      return JSON.stringify(null);
    },
  };
}

/** The descriptor-generated services' host methods for one VM (JSON and
 *  binary), from the same descriptors `loadStdlibSource` emits the Wren
 *  classes from. Disposed with the VM. */
export function stdlibBindings(opts: { vmRef?: VmRefLike; hosts?: VMHosts } = {}): HostBindings {
  const vmRef = opts.vmRef;
  const own = opts.hosts?.bindings ?? [];
  const replaced = new Set(own.map((b) => b.desc.name));
  const timers = createTimers({
    setTimeout: (fn, ms) => setTimeout(fn, ms) as unknown as number,
    clearTimeout: (id) => clearTimeout(id),
  });
  const defaults: readonly ServiceBinding[] = [
    vfsHost,
    clipboardHost,
    // Script dialogs stay centered screen modals: a Wren script runs from
    // a droplet, the scripting subsystem or an editor's Run, and the
    // stdlib has no window to attribute the question to.
    dialogHost({ parent: () => null, environment: desktopEnvironment }),
    timers.binding,
    dateHost(),
  ];
  const bindings = bindHost([...defaults.filter((b) => !replaced.has(b.desc.name)), ...own], {
    ...(vmRef ? { interpretLibrary: (src: string) => vmRef.interpretLibrary!(src) } : {}),
    ...(opts.hosts?.callbacks ? { callbacks: opts.hosts.callbacks } : {}),
    ...(opts.hosts?.classes ? { classes: opts.hosts.classes } : {}),
    ...(opts.hosts?.instances ? { instances: opts.hosts.instances } : {}),
    onWarn: (e) => console.warn("[wren-bindings] callback failed:", e),
  });
  vmRef?.disposers.push(() => {
    timers.cancelAll();
    bindings.dispose();
  });
  return bindings;
}
