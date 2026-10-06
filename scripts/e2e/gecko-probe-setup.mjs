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
  const instrument = (mod) => {
    if (!mod.Gecko || mod.Gecko.prototype.__probe) return;
    mod.Gecko.prototype.__probe = true;
    const init = mod.Gecko.prototype.init;
    mod.Gecko.prototype.init = async function (...args) {
      globalThis.geckoProbeEngine = this;
      globalThis.geckoProbeWheels = [];
      globalThis.geckoProbeCallbacks ??= [];
      for (const name of ["onPrompt", "onPicker", "onNewWindow", "onContextMenu"]) {
        const callback = this.opts[name];
        if (callback)
          this.opts[name] = (...values) => {
            globalThis.geckoProbeCallbacks.push({ name, values });
            return callback(...values);
          };
      }
      this.opts.env = { ...this.opts.env, ...env };
      // The engine checks presence, so even the string "0" disables its JIT.
      if (nojit) this.opts.env.GECKO_NOWASMJIT = "1";
      else delete this.opts.env.GECKO_NOWASMJIT;
      globalThis.geckoProbeStart = performance.now();
      const result = await init.apply(this, args);
      this.canvas.addEventListener("wheel", (event) => {
        globalThis.geckoProbeWheels.push({
          x: event.deltaX,
          y: event.deltaY,
          mode: event.deltaMode,
        });
      });
      globalThis.geckoProbeInitMs = performance.now() - geckoProbeStart;
      return result;
    };
  };
  // ensureDisc may remount and mint a new module URL. Instrument the module
  // before its consumer instantiates it, rather than observing a stale instance.
  const createURL = URL.createObjectURL.bind(URL);
  URL.createObjectURL = (blob) => {
    const url = createURL(blob);
    if (/javascript/.test(blob.type) && blob.size > 100000)
      import(url).then(instrument).catch(() => {});
    return url;
  };
  instrument(await import(await files.readURL(mount + "/gecko.js")));
  const { openApp } = await import("../../sdk/system/apps.ts");
  await openApp("surf", { url: "file:///Home/Documents/gecko-probe.html" });
  return true;
}
