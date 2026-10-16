// Browser-side provisioning for surf-gecko-probe.mjs. Never imported by the app.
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
    const trace = function () {
      const traceLog = (...values) => postMessage({ geckoGlTrace: values });
      traceLog("worker initialized", typeof OffscreenCanvas);
      if (!globalThis.OffscreenCanvas) return;
      const create = OffscreenCanvas.prototype.getContext;
      OffscreenCanvas.prototype.getContext = function (...args) {
        const ctx = create.apply(this, args);
        if (!ctx || !String(args[0]).startsWith("webgl") || ctx.__geckoTrace) return ctx;
        ctx.__geckoTrace = true;
        traceLog("context created", args[0]);
        const getError = ctx.getError.bind(ctx);
        const errors = new Set();
        const uniforms = new WeakMap();
        const canvasTextures = new WeakSet();
        const programSwizzles = new WeakMap();
        const programShaders = new WeakMap();
        const seenDraws = new Set();
        let program;
        let drawLogs = 0;
        let colorLogs = 0;
        let uploadLogs = 0;
        const names = new Set();
        for (let proto = Object.getPrototypeOf(ctx); proto; proto = Object.getPrototypeOf(proto)) {
          for (const name of Object.getOwnPropertyNames(proto)) names.add(name);
        }
        for (const name of names) {
          if (name === "constructor" || name === "getError" || typeof ctx[name] !== "function")
            continue;
          const method = ctx[name].bind(ctx);
          ctx[name] = function (...values) {
            const result = method(...values);
            if (name === "useProgram") program = values[0];
            if (name === "attachShader") {
              const sources = programShaders.get(values[0]) || [];
              sources.push(ctx.getShaderSource(values[1]));
              programShaders.set(values[0], sources);
            }
            if (name === "getUniformLocation" && result) uniforms.set(result, values[1]);
            if (name === "uniform1i" && uniforms.get(values[0]) === "uColor0Swizzle")
              programSwizzles.set(program, values[1]);
            if (name === "texSubImage2D" && values[4] === 240 && values[5] === 160)
              canvasTextures.add(ctx.getParameter(32873));
            if (
              name.startsWith("draw") &&
              canvasTextures.has(ctx.getParameter(32873)) &&
              drawLogs++ < 300
            ) {
              const detail = JSON.stringify({
                name,
                swizzle: programSwizzles.get(program),
                shaders: (programShaders.get(program) || []).map((source) => ({
                  header: source.slice(0, 250),
                  swizzles: source
                    .split("\n")
                    .filter(
                      (line) =>
                        line.includes("swizzleColor0") ||
                        line.includes("uColor0Swizzle") ||
                        line.includes("// shader"),
                    ),
                })),
              });
              if (!seenDraws.has(detail)) {
                seenDraws.add(detail);
                traceLog("canvas draw", detail);
              }
            }
            if (
              name === "uniform1i" &&
              uniforms.get(values[0]) === "uColor0Swizzle" &&
              colorLogs++ < 80
            )
              traceLog("color swizzle", values[1]);
            if (
              (name === "texImage2D" || name === "texSubImage2D") &&
              values[6] === 6408 &&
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
                          start: Array.from(
                            v.subarray(values[i + 1] || 0, (values[i + 1] || 0) + 16),
                          ),
                        }
                      : typeof v === "object"
                        ? String(v)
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
    };
    const OriginalWorker = globalThis.Worker;
    globalThis.Worker = class extends OriginalWorker {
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
        this.addEventListener("message", (event) => {
          if (!event.data?.geckoGlTrace) return;
          event.stopImmediatePropagation();
          console.warn("[gecko-gl-trace]", ...event.data.geckoGlTrace);
        });
      }
    };
  }
  const originalFetch = globalThis.fetch.bind(globalThis);
  globalThis.fetch = (input, init) =>
    String(input?.url || input).endsWith("/packages/gecko/latest.json")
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
        chooseComponents: async (o) => o.components.map((c) => c.pkgId),
        begin: () => ({ signal: new AbortController().signal }),
        progress: () => {},
        fail: async () => "cancel",
        confirmUpdate: async () => "update",
        finish: async () => {},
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
    "/Home/Documents/gecko-payload.json",
    JSON.stringify({
      marker: "Surf café 🌊",
      body: "0123456789".repeat(3277),
    }),
  );
  // A normal-update/reload probe only seeds the old disc. Reload clears the
  // channel override above before the real installer checks the live channel.
  if (installOnly) return true;
  instrumentSessions({ env, nojit });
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
function instrumentSessions({ env, nojit }) {
  if (globalThis.Worker.__geckoProbe) return;
  const Base = globalThis.Worker;
  const claimed = new WeakSet();
  globalThis.geckoProbeCallbacks ??= [];
  globalThis.geckoProbeWheels = [];
  globalThis.geckoProbeEngines = [];
  // Every socket the engine opens through the session, as the page sees it:
  // connect requests and their answers, bytes each way, and closes.
  globalThis.geckoProbeSockets = [];
  const socketLog = (entry) =>
    globalThis.geckoProbeSockets.push({ t: Math.round(performance.now()), ...entry });
  // The first bytes of each chunk, as Latin-1 text: enough to read an HTTP head.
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
    const canvas = found[0]?.canvas ?? null;
    if (canvas) claimed.add(canvas);
    return canvas;
  };
  const attach = (worker) => {
    const pending = new Map();
    const send = worker.postMessage.bind(worker);
    const command = (op, ...args) =>
      new Promise((resolve, reject) => {
        const id = probeCommand++;
        pending.set(id, { resolve, reject });
        send({ type: "cmd", id, op, args });
      });
    const engine = {
      cmd: false,
      destroyed: false,
      worker,
      canvas: null,
      opts: { env: {} },
      scopes: [],
      evalChrome: (js) => command("eval", js),
      load: (url) => command("load", url),
      save: (url, options) => command("save", url, options),
      setTheme: (theme) => command("theme", theme),
    };
    const connects = new Map();
    worker.postMessage = (message, transfer) => {
      if (message?.type === "reply" && connects.has(message.id)) {
        const request = connects.get(message.id);
        connects.delete(message.id);
        socketLog({ op: "connected", ...request, sid: message.value, error: message.error });
      } else if (message?.type === "sock")
        socketLog({
          op: `in-${message.op}`,
          sid: message.sid,
          bytes: message.bytes?.byteLength,
          head: head(message.bytes),
          error: message.error,
        });
      if (message?.type === "boot") {
        const merged = { ...message.env, ...env };
        // The engine checks presence, so even the string "0" disables its JIT.
        if (nojit) merged.GECKO_NOWASMJIT = "1";
        else delete merged.GECKO_NOWASMJIT;
        message = { ...message, env: merged };
        engine.opts.env = merged;
        engine.canvas = surfCanvas();
        globalThis.geckoProbeStart = performance.now();
      } else if (message?.type === "scopes") engine.scopes = message.scopes;
      else if (message?.type === "input" && message.kind === "wheel")
        globalThis.geckoProbeWheels.push({
          x: message.deltaX ?? 0,
          y: message.deltaY,
          mode: message.deltaMode ?? 0,
        });
      else if (message?.type === "quit") engine.destroyed = true;
      return transfer === undefined ? send(message) : send(message, transfer);
    };
    worker.addEventListener("message", (event) => {
      const data = event.data;
      if (data?.type === "done" && pending.has(data.id)) {
        event.stopImmediatePropagation();
        const { resolve, reject } = pending.get(data.id);
        pending.delete(data.id);
        if (data.error !== undefined) reject(new Error(data.error));
        else resolve(data.value);
      } else if (data?.type === "ready") {
        engine.canvas ??= surfCanvas();
        engine.cmd = true;
        globalThis.geckoProbeInitMs = performance.now() - globalThis.geckoProbeStart;
      } else if (data?.type === "call") {
        globalThis.geckoProbeCallbacks.push({ name: data.method, values: data.args });
        if (data.method === "connect") {
          const [host, port, scope] = data.args;
          connects.set(data.id, { host, port, scope });
          socketLog({ op: "connect", host, port, scope });
        }
      } else if (data?.type === "sock") {
        socketLog({
          op: `out-${data.op}`,
          sid: data.sid,
          bytes: data.bytes?.byteLength,
          head: head(data.bytes),
        });
      } else if (data?.type === "quit-done") engine.destroyed = true;
    });
    if (globalThis.geckoProbeEngine)
      globalThis.geckoProbePreviousEngine = globalThis.geckoProbeEngine;
    globalThis.geckoProbeEngine = engine;
    globalThis.geckoProbeEngines.push(engine);
  };
  globalThis.Worker = class extends Base {
    constructor(url, options) {
      super(url, options);
      if (options?.name === "gecko-session") attach(this);
    }
  };
  globalThis.Worker.__geckoProbe = true;
}
