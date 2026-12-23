/** @import {PackageEntry} from "../../sdk/system/packages/internal/registry.ts" */
/** @typedef {{version:PackageEntry["version"],image:Pick<PackageEntry,"url"|"bytes"|"sha256">}} GeckoProbePointer */
/** @typedef {{pointer:GeckoProbePointer,isoUrl?:string,fixture:string,reverse?:boolean,nojit?:boolean,glTrace?:boolean,chromeTrace?:boolean,env?:Record<string,string>,installOnly?:boolean}} GeckoProbeSetup */
/** @import {GeckoWorkerMessage,GeckoSessionMessage,GeckoCommandOp} from "../../sdk/lib/gecko/internal/protocol.ts" */
/** @import {GeckoProbeEngine} from "./lib/gecko-probe-types.ts" */
// Browser-side provisioning for surf-gecko-probe.mjs. Never imported by the app.
/** Install only inside the diagnostic engine worker, before native GL creation.
 * Kept self-contained because the worker wrapper serializes this function. */
export function traceGeckoWorkerGl() {
  /** @param {...unknown} values */
  const traceLog = (...values) => {
    postMessage({ geckoGlTrace: values });
  };
  traceLog("worker initialized", typeof OffscreenCanvas);
  const offscreenAvailable = /** @type {unknown} */ (Reflect.get(globalThis, "OffscreenCanvas"));
  if (!offscreenAvailable) return;
  /** @param {unknown} value @returns {object} */
  const objectKey = (value) => {
    if (value === null || (typeof value !== "object" && typeof value !== "function"))
      throw new TypeError("Invalid GL trace object handle");
    return value;
  };
  /** @template T @param {WeakMap<object,T>} map @param {unknown} key */
  const readWeak = (map, key) =>
    key !== null && (typeof key === "object" || typeof key === "function")
      ? map.get(key)
      : undefined;
  /** @param {WeakSet<object>} set @param {unknown} key */
  const hasWeak = (set, key) =>
    key !== null && (typeof key === "object" || typeof key === "function") && set.has(key);
  /** @param {ArrayBufferView} view @param {unknown} offset @returns {unknown[]} */
  const sample = (view, offset) => {
    if (!("subarray" in view) || typeof view.subarray !== "function")
      throw new TypeError("GL trace upload view has no subarray method");
    const start = offset || 0;
    if (typeof start !== "number" && typeof start !== "string" && typeof start !== "boolean")
      throw new TypeError("GL trace upload offset is not numeric");
    const end = typeof start === "string" ? start + "16" : Number(start) + 16;
    const values = /** @type {unknown} */ (Reflect.apply(view.subarray, view, [start, end]));
    if (
      values === null ||
      typeof values !== "object" ||
      !(Symbol.iterator in values) ||
      typeof values[Symbol.iterator] !== "function"
    )
      throw new TypeError("GL trace upload slice is not iterable");
    return Array.from(/** @type {Iterable<unknown>} */ (values));
  };
  // Native factory capture is forwarded with the original canvas receiver.
  // eslint-disable-next-line typescript/unbound-method
  const create = OffscreenCanvas.prototype.getContext;
  /** @this {OffscreenCanvas} @param {Parameters<OffscreenCanvas["getContext"]>} args */
  OffscreenCanvas.prototype.getContext = function (...args) {
    const ctx = create.apply(this, args);
    if (!ctx || !args[0].startsWith("webgl")) return ctx;
    if (!(ctx instanceof WebGLRenderingContext || ctx instanceof WebGL2RenderingContext))
      return ctx;
    const marked = /** @type {unknown} */ (Reflect.get(ctx, "__geckoTrace"));
    if (marked) return ctx;
    if (!Reflect.set(ctx, "__geckoTrace", true))
      throw new TypeError("Cannot mark traced GL context");
    traceLog("context created", args[0]);
    const getError = ctx.getError.bind(ctx);
    /** @type {Set<number>} */
    const errors = new Set();
    /** @type {WeakMap<object,unknown>} */
    const uniforms = new WeakMap();
    /** @type {WeakSet<object>} */
    const canvasTextures = new WeakSet();
    /** @type {WeakMap<object,unknown>} */
    const programSwizzles = new WeakMap();
    /** @type {WeakMap<object,(string|null)[]>} */
    const programShaders = new WeakMap();
    /** @type {Set<string>} */
    const seenDraws = new Set();
    /** @type {object|undefined} */
    let program;
    let drawLogs = 0;
    let colorLogs = 0;
    let uploadLogs = 0;
    /** @type {Set<string>} */
    const names = new Set();
    /** @type {unknown} */
    let prototype = Object.getPrototypeOf(ctx);
    while (prototype !== null && typeof prototype === "object") {
      for (const name of Object.getOwnPropertyNames(prototype)) names.add(name);
      prototype = Object.getPrototypeOf(prototype);
    }
    for (const name of names) {
      if (name === "constructor" || name === "getError") continue;
      const method = /** @type {unknown} */ (Reflect.get(ctx, name));
      if (typeof method !== "function") continue;
      /** @param {...unknown} values */
      const intercepted = function (...values) {
        const result = /** @type {unknown} */ (Reflect.apply(method, ctx, values));
        if (name === "useProgram")
          program = typeof values[0] === "object" && values[0] !== null ? values[0] : undefined;
        if (name === "attachShader") {
          const owner = objectKey(values[0]);
          const shader = values[1];
          if (!(shader instanceof WebGLShader))
            throw new TypeError("GL trace received an invalid shader handle");
          const sources = programShaders.get(owner) || [];
          const source = ctx.getShaderSource(shader);
          sources.push(source);
          programShaders.set(owner, sources);
        }
        if (name === "getUniformLocation" && result) uniforms.set(objectKey(result), values[1]);
        if (name === "uniform1i" && readWeak(uniforms, values[0]) === "uColor0Swizzle")
          programSwizzles.set(objectKey(program), values[1]);
        if (name === "texSubImage2D" && values[4] === 240 && values[5] === 160)
          canvasTextures.add(objectKey(ctx.getParameter(32873)));
        if (
          name.startsWith("draw") &&
          hasWeak(canvasTextures, ctx.getParameter(32873)) &&
          drawLogs++ < 300
        ) {
          const detail = JSON.stringify({
            name,
            swizzle: program ? programSwizzles.get(program) : undefined,
            shaders: (program ? programShaders.get(program) || [] : []).map((source) => {
              if (source === null) throw new TypeError("GL trace received no shader source");
              return {
                header: source.slice(0, 250),
                swizzles: source
                  .split("\n")
                  .filter(
                    (line) =>
                      line.includes("swizzleColor0") ||
                      line.includes("uColor0Swizzle") ||
                      line.includes("// shader"),
                  ),
              };
            }),
          });
          if (!seenDraws.has(detail)) {
            seenDraws.add(detail);
            traceLog("canvas draw", detail);
          }
        }
        if (
          name === "uniform1i" &&
          readWeak(uniforms, values[0]) === "uColor0Swizzle" &&
          colorLogs++ < 80
        )
          traceLog("color swizzle", values[1]);
        if (
          (name === "texImage2D" || name === "texSubImage2D") &&
          values[6] === 6408 &&
          typeof values[4] === "number" &&
          values[4] >= 160 &&
          uploadLogs++ < 20
        )
          traceLog(
            "color upload",
            name,
            JSON.stringify(
              values.map((v, i) =>
                ArrayBuffer.isView(v)
                  ? {
                      bytes: v.byteLength,
                      start: sample(v, values[i + 1]),
                    }
                  : typeof v === "object"
                    ? // Native handle descriptions deliberately retain the original String coercion.
                      // eslint-disable-next-line typescript/no-base-to-string
                      String(v)
                    : v,
              ),
            ),
          );
        const error = getError();
        if (error) {
          errors.add(error);
          traceLog(args[0], name, JSON.stringify(values), error, new Error().stack);
        }
        return result;
      };
      if (!Reflect.set(ctx, name, intercepted))
        throw new TypeError(`Cannot intercept GL method ${name}`);
    }
    ctx.getError = () => {
      const error = errors.values().next().value;
      if (error) {
        errors.delete(error);
        return error;
      }
      return getError();
    };
    return ctx;
  };
}

/** @param {GeckoProbeSetup} options */
export async function setup({
  pointer,
  isoUrl,
  fixture,
  reverse,
  nojit,
  glTrace,
  chromeTrace,
  env,
  installOnly = false,
}) {
  if (chromeTrace) localStorage["yore.gecko.chromeDebug"] = "1";
  if (glTrace) {
    // Diagnostic-only native GL tracing in engine workers. Preserve each
    // observed error for the guest's getError rather than consuming it.
    const trace = traceGeckoWorkerGl;
    const OriginalWorker = globalThis.Worker;
    globalThis.Worker = class extends OriginalWorker {
      /** @param {string|URL} url @param {WorkerOptions} [options] */
      constructor(url, options) {
        const load =
          options?.type === "module"
            ? `await import(${JSON.stringify(String(url))});`
            : `importScripts(${JSON.stringify(String(url))});`;
        const wrapper = URL.createObjectURL(
          new Blob([`(${trace.toString()})();\n`, load], {
            type: "text/javascript",
          }),
        );
        super(wrapper, options);
        this.addEventListener(
          "message",
          /** @param {MessageEvent<unknown>} event */
          (event) => {
            const data = event.data;
            if (
              data === null ||
              typeof data !== "object" ||
              !("geckoGlTrace" in data) ||
              !Array.isArray(data.geckoGlTrace)
            )
              return;
            event.stopImmediatePropagation();
            /** @type {unknown[]} */
            const values = data.geckoGlTrace;
            console.warn("[gecko-gl-trace]", ...values);
          },
        );
      }
    };
  }
  const originalFetch = globalThis.fetch.bind(globalThis);
  globalThis.fetch = (input, init) =>
    (input instanceof Request ? input.url : String(input)).endsWith("/packages/gecko/latest.json")
      ? Promise.resolve(
          new Response(JSON.stringify(pointer), {
            headers: { "Content-Type": "application/json" },
          }),
        )
      : originalFetch(input, init);
  const { installCore } = await import("../../sdk/system/packages/internal/install.ts");
  const { verifyBytes } = await import("../../sdk/system/packages/internal/verify.ts");
  const files = await import("../../sdk/system/files.ts");
  const { mountIso, ejectBySourceId } =
    await import("../../sdk/system/files/internal/iso-mount.ts");
  /** @param {string} path */
  const mkdirp = async (path) => {
    let current = "";
    for (const part of path.split("/").filter(Boolean)) {
      current += "/" + part;
      if (!(await files.stat(current))) await files.mkdir(current);
    }
  };
  const mount = await installCore(
    {
      pkgId: "gecko",
      title: "Gecko Engine",
      isoName: "gecko.iso",
      volumeName: "Gecko Engine",
      version: pointer.version,
      ...pointer.image,
      url: isoUrl || pointer.image.url,
    },
    {
      stat: files.stat,
      write: files.write,
      mkdirp,
      mountIso,
      unmountExisting: ejectBySourceId,
      verify: verifyBytes,
      ui: {
        chooseComponents: (o) => Promise.resolve(o.components.map((c) => c.pkgId)),
        begin: () => ({ signal: new AbortController().signal }),
        progress: () => {},
        fail: () => Promise.resolve("cancel"),
        confirmUpdate: () => Promise.resolve("update"),
        finish: () => Promise.resolve(),
      },
    },
  );
  if (!mount) throw new Error("Gecko candidate installation failed");
  if (reverse)
    fixture = fixture.replace(
      "new URLSearchParams(location.search).get('order') === '2,1'",
      "true",
    );
  await files.writeText("/Home/Documents/gecko-probe.html", fixture);
  await files.writeText(
    "/Home/Documents/gecko-next.html",
    "<!doctype html><title>Gecko next page</title><h1>Navigation passed</h1>",
  );
  await files.writeText(
    "/Home/Documents/gecko-payload.js",
    `window.geckoPayload = ${JSON.stringify({
      marker: "Surf café 🌊",
      body: "0123456789".repeat(3277),
    })};`,
  );
  // A normal-update/reload probe only seeds the old disc. Reload clears the
  // channel override above before the real installer checks the live channel.
  if (installOnly) return true;
  instrumentGeckoSessions({ env, nojit });
  const { openApp } = await import("../../sdk/system/apps.ts");
  await openApp("surf", { url: "file:///Home/Documents/gecko-probe.html" });
  return true;
}

// Surf runs Gecko in a worker engine session (sdk/lib/gecko/session.ts), so
// the probes reach the engine through that session's own worker protocol: a
// probe command is an ordinary `cmd` message with an id the session never
// mints, and the session's `call` requests (prompts, pickers, saves) are
// recorded as they pass. Nothing in the session knows a probe is attached.
// `globalThis.geckoProbeEngine` keeps the shape the probes were written
// against: evalChrome/load/save/setTheme, `cmd` once the engine is up, the
// page canvas for coordinates, and `destroyed` after the worker quits.
let probeCommand = 1_000_000_000;
/** @param {{env?:Record<string,string>,nojit?:boolean}} options */
export function instrumentGeckoSessions({ env, nojit }) {
  const instrumented = /** @type {unknown} */ (Reflect.get(globalThis.Worker, "__geckoProbe"));
  if (instrumented) return;
  const Base = globalThis.Worker;
  const claimed = new WeakSet();
  const callbacks = (globalThis.geckoProbeCallbacks ??= []);
  globalThis.geckoProbeWheels = [];
  globalThis.geckoProbeEngines = [];
  // Every socket the engine opens through the session, as the page sees it:
  // connect requests and their answers, bytes each way, and closes.
  globalThis.geckoProbeSockets = [];
  /** @param {Record<string,unknown>} entry */
  const socketLog = (entry) => {
    globalThis.geckoProbeSockets.push({ t: Math.round(performance.now()), ...entry });
  };
  // The first bytes of each chunk, as Latin-1 text: enough to read an HTTP head.
  /** @param {Uint8Array|undefined} bytes */
  const head = (bytes) =>
    bytes ? String.fromCharCode(...bytes.subarray(0, Math.min(bytes.byteLength, 240))) : undefined;
  // The placeholder canvas the session transferred: an unclaimed canvas in a
  // Surf window body that takes pointer input at its centre (the popup layer
  // above it does not). Used only for its on-screen position.
  const surfCanvas = () => {
    const found = [];
    for (const win of document.querySelectorAll('.yore-window[app="surf"]')) {
      const root = win.querySelector(".yore-window-body")?.shadowRoot;
      for (const canvas of root?.querySelectorAll("canvas") ?? []) {
        if (claimed.has(canvas)) continue;
        const r = canvas.getBoundingClientRect();
        const hit = root.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === canvas;
        found.push({ canvas, hit, area: r.width * r.height });
      }
    }
    found.sort((a, b) => Number(b.hit) - Number(a.hit) || b.area - a.area);
    const canvas = found.at(0)?.canvas ?? null;
    if (canvas) claimed.add(canvas);
    return canvas;
  };
  /** @param {Worker} worker */
  const attach = (worker) => {
    /** @type {Map<number,{resolve:(value:unknown)=>void,reject:(reason:Error)=>void}>} */
    const pending = new Map();
    const send = worker.postMessage.bind(worker);
    /** @param {GeckoCommandOp} op @param {...unknown} args @returns {Promise<unknown>} */
    const command = (op, ...args) =>
      new Promise((resolve, reject) => {
        const id = probeCommand++;
        pending.set(id, { resolve, reject });
        send({ type: "cmd", id, op, args });
      });
    /** @type {GeckoProbeEngine} */
    const engine = {
      cmd: false,
      destroyed: false,
      displayPaced: false,
      presents: 0,
      resizes: 0,
      pickers: new Set(),
      worker,
      canvas: null,
      opts: { env: {} },
      scopes: [],
      evalChrome: async (js) => {
        const result = await command("eval", js);
        if (typeof result !== "string") throw new Error("Gecko eval returned a non-string result");
        return result;
      },
      load: (url) => command("load", url),
      resize: (width, height) => command("resize", width, height),
      save: (url, options) => command("save", url, options),
      setTheme: (theme) => command("theme", theme),
    };
    /** @type {Map<number,{host:unknown,port:unknown,scope:unknown}>} */
    const connects = new Map();
    /** @type {Set<number>} */
    const pickerCalls = new Set();
    /** @type {Map<number,number>} */
    const pickerReads = new Map();
    /** @param {unknown} value */
    const trackPickerReply = (value) => {
      if (!value || typeof value !== "object") return;
      const record = /** @type {Record<string,unknown>} */ (value);
      /** @param {unknown} list */
      const collect = (list) => {
        if (!Array.isArray(list)) return;
        for (const item of list) {
          if (!item || typeof item !== "object") continue;
          const src = /** @type {Record<string,unknown>} */ (item).source;
          if (src && typeof src === "object" && "remote" in src) {
            const remote = /** @type {{remote:unknown}} */ (src).remote;
            if (typeof remote === "number") engine.pickers.add(remote);
          }
        }
      };
      collect(record.files);
      if (record.directory && typeof record.directory === "object")
        collect(/** @type {Record<string,unknown>} */ (record.directory).files);
    };
    /** The fixed gecko-session worker exchanges the SDK maintained protocol.
     * @param {GeckoWorkerMessage|null|undefined} message @param {Transferable[]|StructuredSerializeOptions} [transfer] */
    worker.postMessage = (message, transfer) => {
      const dispatch = (/** @type {GeckoWorkerMessage|null|undefined} */ next) => {
        if (transfer === undefined) send(next);
        else if (Array.isArray(transfer)) send(next, transfer);
        else send(next, transfer);
      };
      if (message?.type === "reply" && pickerCalls.has(message.id)) {
        pickerCalls.delete(message.id);
        trackPickerReply(message.value);
      }
      if (message?.type === "reply" && pickerReads.has(message.id)) {
        const replyMessage = message;
        const callIndex = pickerReads.get(replyMessage.id);
        pickerReads.delete(replyMessage.id);
        const stats =
          /** @type {{calls:number,maxReplyBytes:number,maxActive:number,active:number}|undefined} */ (
            Reflect.get(globalThis, "streamProbeStats")
          );
        const delayMs = Number(Reflect.get(globalThis, "streamProbeDelayMs") ?? 0);
        const failAt = Number(Reflect.get(globalThis, "streamProbeFailAtCall") ?? 0);
        const finish = () => {
          /** @type {GeckoWorkerMessage} */
          let outgoing = replyMessage;
          if (failAt && callIndex === failAt) {
            outgoing = {
              type: "reply",
              id: replyMessage.id,
              error: "Injected stream read failure",
            };
          } else if (stats && replyMessage.value instanceof Uint8Array) {
            stats.maxReplyBytes = Math.max(stats.maxReplyBytes, replyMessage.value.byteLength);
          }
          if (stats) stats.active = Math.max(0, stats.active - 1);
          dispatch(outgoing);
        };
        if (delayMs > 0) setTimeout(finish, delayMs);
        else finish();
        return;
      }
      if (message?.type === "reply" && connects.has(message.id)) {
        const request = connects.get(message.id);
        connects.delete(message.id);
        socketLog({ op: "connected", ...request, sid: message.value, error: message.error });
      } else if (message?.type === "sock")
        socketLog({
          op: `in-${message.op}`,
          sid: message.sid,
          bytes: "bytes" in message ? message.bytes.byteLength : undefined,
          head: head("bytes" in message ? message.bytes : undefined),
          error: "error" in message ? message.error : undefined,
        });
      if (message?.type === "boot") {
        const merged = { ...message.env, ...env };
        // The engine checks presence, so even the string "0" disables its JIT.
        if (nojit) merged.GECKO_NOWASMJIT = "1";
        else delete merged.GECKO_NOWASMJIT;
        message = { ...message, env: merged };
        engine.opts.env = merged;
        engine.displayPaced = message.displayPaced;
        engine.canvas = surfCanvas();
        globalThis.geckoProbeStart = performance.now();
      } else if (message?.type === "cmd" && message.op === "resize") {
        engine.resizes++;
      } else if (message?.type === "scopes") engine.scopes = message.scopes;
      else if (message?.type === "input" && message.kind === "wheel")
        globalThis.geckoProbeWheels.push({
          x: message.deltaX ?? 0,
          y: message.deltaY,
          mode: message.deltaMode ?? 0,
        });
      else if (message?.type === "quit") {
        engine.destroyed = true;
        engine.pickers.clear();
      }
      dispatch(message);
    };
    worker.addEventListener(
      "message",
      /** @param {MessageEvent<GeckoSessionMessage|null|undefined>} event */
      (event) => {
        const data = event.data;
        if (data?.type === "done" && pending.has(data.id)) {
          event.stopImmediatePropagation();
          const completion = pending.get(data.id);
          if (!completion) return;
          const { resolve, reject } = completion;
          pending.delete(data.id);
          if (data.error !== undefined) reject(new Error(data.error));
          else resolve(data.value);
        } else if (data?.type === "frame") {
          engine.presents++;
        } else if (data?.type === "ready") {
          engine.canvas ??= surfCanvas();
          engine.cmd = true;
          globalThis.geckoProbeInitMs = performance.now() - globalThis.geckoProbeStart;
        } else if (data?.type === "event") {
          if (data.event.name === "context-menu")
            callbacks.push({ name: "onContextMenu", values: [data.event.info] });
        } else if (data?.type === "call") {
          callbacks.push({ name: data.method, values: data.args });
          if (data.method === "picker") pickerCalls.add(data.id);
          else if (data.method === "picker-close") engine.pickers.delete(Number(data.args[0]));
          else if (data.method === "picker-read") {
            const stats =
              /** @type {{calls:number,maxReplyBytes:number,maxActive:number,active:number}|undefined} */ (
                Reflect.get(globalThis, "streamProbeStats")
              );
            if (stats) {
              stats.calls++;
              stats.active++;
              stats.maxActive = Math.max(stats.maxActive, stats.active);
              pickerReads.set(data.id, stats.calls);
            }
          } else if (data.method === "connect") {
            const [host, port, scope] = data.args;
            connects.set(data.id, { host, port, scope });
            socketLog({ op: "connect", host, port, scope });
          }
        } else if (data?.type === "sock") {
          socketLog({
            op: `out-${data.op}`,
            sid: data.sid,
            bytes: "bytes" in data ? data.bytes.byteLength : undefined,
            head: head("bytes" in data ? data.bytes : undefined),
          });
        } else if (data?.type === "quit-done") {
          engine.destroyed = true;
          engine.pickers.clear();
        }
      },
    );
    if (globalThis.geckoProbeEngine)
      globalThis.geckoProbePreviousEngine = globalThis.geckoProbeEngine;
    globalThis.geckoProbeEngine = engine;
    globalThis.geckoProbeEngines.push(engine);
  };
  globalThis.Worker = class extends Base {
    /** @param {string|URL} url @param {WorkerOptions} [options] */
    constructor(url, options) {
      super(url, options);
      if (options?.name === "gecko-session") attach(this);
    }
  };
  if (!Reflect.set(globalThis.Worker, "__geckoProbe", true))
    throw new Error("Could not mark the Gecko probe Worker wrapper");
}
