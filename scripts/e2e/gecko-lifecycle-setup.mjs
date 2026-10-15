// Evaluated only by the lifecycle probe, after provisioning and before Surf opens.
// Observe resource ownership without retaining the heap being tested for collection.
(async () => {
  localStorage["yore.gecko.lifecycleDebug"] = "1";
  const probe = (globalThis.lifecycleProbe = {
    instances: [],
    workers: [],
    urls: new Set(),
    holdWasm: false,
    holdProvider: false,
    cleanupErrors: [],
    importEvents: [],
  });
  const warn = console.warn.bind(console);
  console.warn = (...args) => {
    if (String(args[0]).includes("[gecko-lifecycle] cleanup failed"))
      probe.cleanupErrors.push(args.map(String).join(" "));
    warn(...args);
  };
  addEventListener("error", (event) => {
    if (event.message) probe.cleanupErrors.push(event.message);
  });
  addEventListener("unhandledrejection", (event) => {
    probe.cleanupErrors.push(String(event.reason));
  });
  const NativeWorker = globalThis.Worker;
  globalThis.Worker = class extends NativeWorker {
    constructor(url, options) {
      super(url, options);
      const row = { url: String(url), terminated: false, terminatedAt: null };
      probe.workers.push(row);
      const terminate = this.terminate.bind(this);
      this.terminate = () => {
        row.terminated = true;
        row.terminatedAt = performance.now();
        terminate();
      };
    }
  };
  const fetch = globalThis.fetch.bind(globalThis);
  globalThis.fetch = (input, options) => {
    const url = String(input?.url || input);
    if (probe.badWasm && probe.instances.some((r) => r.g.opts.wasm.url === url)) {
      return Promise.resolve(new Response(new Uint8Array(8)));
    }
    if (probe.holdWasm && probe.instances.some((r) => r.g.opts.wasm.url === url)) {
      probe.fetchHeld = true;
      return new Promise((_resolve, reject) => {
        const abort = () => {
          probe.fetchAborted = true;
          reject(options.signal.reason);
        };
        if (options?.signal?.aborted) abort();
        else options?.signal?.addEventListener("abort", abort, { once: true });
      });
    }
    return fetch(input, options);
  };
  const instrument = (mod) => {
    if (!mod.Gecko || mod.Gecko.prototype.__lifecycleProbe) return;
    mod.Gecko.prototype.__lifecycleProbe = true;
    const init = mod.Gecko.prototype.init;
    mod.Gecko.prototype.init = async function (...args) {
      const row = { g: this, sockets: [], ready: false, settled: false, script: null };
      probe.instances.push(row);
      if (probe.holdProvider) {
        // Keep the external promise pending even after close. The provider
        // bridge must release its engine continuation without a host reply.
        probe.providerWork = new Promise(() => {});
        const wait = () => {
          probe.providerHeld = true;
          return probe.providerWork;
        };
        this.opts.profile = Object.fromEntries(
          ["stat", "readFile", "writeFile", "readdir", "mkdir", "unlink", "rename"].map((name) => [
            name,
            wait,
          ]),
        );
      }
      const transport = this.opts.tcpTransport;
      this.opts.tcpTransport = (host, port, callbacks) => {
        const record = { closed: false, held: host === "pending.cleanup.test" };
        row.sockets.push(record);
        if (record.held)
          return {
            send() {},
            close() {
              record.closed = true;
            },
          };
        const handle = transport(host, port, {
          ...callbacks,
          onEof() {
            record.closed = true;
            callbacks.onEof();
          },
          onError(code) {
            record.closed = true;
            callbacks.onError(code);
          },
        });
        return {
          send: (bytes) => handle.send(bytes),
          close() {
            record.closed = true;
            handle.close();
          },
        };
      };
      try {
        const value = await init.apply(this, args);
        row.ready = true;
        row.script = this.engineUrl || this.mod?.mainScriptUrlOrBlob;
        row.heap = new WeakRef(this.mod.HEAPU8.buffer);
        return value;
      } finally {
        row.settled = true;
      }
    };
    const destroy = mod.Gecko.prototype.destroy;
    mod.Gecko.prototype.destroy = function (...args) {
      const row = probe.instances.find((r) => r.g === this);
      if (row) {
        row.destroyStartedAt = performance.now();
        row.script ||=
          this.engineUrl ||
          this.mod?.mainScriptUrlOrBlob ||
          this.startingModule?.mainScriptUrlOrBlob;
        const heap = this.mod?.HEAPU8?.buffer || this.startingModule?.HEAPU8?.buffer;
        // Memory growth can replace the SharedArrayBuffer wrapper. Check the
        // current heap at teardown, not an earlier wrapper already collected.
        if (heap) row.heap = new WeakRef(heap);
      }
      const result = destroy.apply(this, args);
      if (row) row.destroyReturnedAt = performance.now();
      return result;
    };
  };
  const createURL = URL.createObjectURL.bind(URL),
    revokeURL = URL.revokeObjectURL.bind(URL);
  URL.createObjectURL = (blob) => {
    const url = createURL(blob);
    probe.urls.add(url);
    if (/javascript/.test(blob.type) && blob.size > 100000) {
      probe.importEvents.push({ stage: "blob", at: performance.now(), bytes: blob.size });
      console.info("[gecko-import-phase] blob", blob.size, performance.now());
      import(url)
        .then((mod) => {
          probe.importEvents.push({ stage: "module", at: performance.now() });
          console.info("[gecko-import-phase] module", performance.now());
          instrument(mod);
          probe.importEvents.push({ stage: "instrumented", at: performance.now() });
          console.info("[gecko-import-phase] instrumented", performance.now());
        })
        .catch((error) => {
          probe.importEvents.push({
            stage: "import failed",
            at: performance.now(),
            error: String(error),
          });
          console.info("[gecko-import-phase] failed", String(error), performance.now());
        });
    }
    return url;
  };
  URL.revokeObjectURL = (url) => {
    probe.urls.delete(url);
    revokeURL(url);
  };
  probe.state = (i) => {
    const r = probe.instances[i],
      g = r.g;
    const script =
      r.script ||
      g.engineUrl ||
      g.mod?.mainScriptUrlOrBlob ||
      g.startingModule?.mainScriptUrlOrBlob;
    const workers = probe.workers.filter((w) => w.url === script);
    return {
      workers: workers.length,
      aliveWorkers: workers.filter((w) => !w.terminated).length,
      lastWorkerTerminationAt: Math.max(0, ...workers.map((w) => w.terminatedAt || 0)),
      destroyStartedAt: r.destroyStartedAt || null,
      destroyReturnedAt: r.destroyReturnedAt || null,
      module: !!g.mod,
      startingModule: !!g.startingModule,
      scriptUrl: probe.urls.has(script),
      sockets: r.sockets.filter((s) => !s.closed).length,
      queue: g.queue.length,
      destroyed: g.destroyed,
      settled: r.settled,
    };
  };
  // Let real Surf boot trigger the module import. Pre-importing the large
  // bundle in this setup task can block the browser driver's eval command.
  return true;
})();
