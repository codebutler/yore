/** @import {LifecycleProbe,LifecycleInstance} from "./lib/gecko-lifecycle-types.ts" */
// Evaluated only by the lifecycle probe, after provisioning and before Surf opens.
// Observe resource ownership without retaining the heap being tested for collection.
// surf-gecko-lifecycle-probe.mjs passes this whole expression to agent-browser
// eval, which awaits its completion value; preserve that returned Promise.
// eslint-disable-next-line typescript/no-floating-promises
new Promise((resolve) => {
  localStorage["yore.gecko.lifecycleDebug"] = "1";
  /** @type {LifecycleProbe} */
  const probe = {
    instances: [],
    workers: [],
    urls: new Set(),
    holdWasm: false,
    holdProvider: false,
    cleanupErrors: [],
    importEvents: [],
  };
  globalThis.lifecycleProbe = probe;
  /** @param {unknown} value @returns {value is Record<string,unknown>} */
  const isRecord = (value) => value !== null && typeof value === "object";
  /** @param {unknown} value @param {string} label @returns {Record<string,unknown>} */
  const record = (value, label) => {
    if (!isRecord(value)) throw new TypeError(`Missing lifecycle ${label} object`);
    return value;
  };
  /** @param {unknown} value @returns {value is (...args:unknown[])=>unknown} */
  const isCallable = (value) => typeof value === "function";
  /** @param {Record<string,unknown>} owner @param {string} name @param {unknown[]} args @returns {unknown} */
  const invoke = (owner, name, args) => {
    const method = owner[name];
    if (!isCallable(method)) throw new TypeError(`Missing lifecycle ${name} method`);
    return Reflect.apply(method, owner, args);
  };
  /** @param {unknown} value @returns {ArrayBufferLike|undefined} */
  const heapOf = (value) => {
    if (!isRecord(value) || value.HEAPU8 === undefined) return undefined;
    const view = value.HEAPU8;
    if (!ArrayBuffer.isView(view)) throw new TypeError("Lifecycle heap is not a memory view");
    return view.buffer;
  };
  const warn = console.warn.bind(console);
  /** @param {...unknown} args */
  console.warn = (...args) => {
    if (String(args[0]).includes("[gecko-lifecycle] cleanup failed"))
      probe.cleanupErrors.push(args.map(String).join(" "));
    warn(...args);
  };
  window.addEventListener("error", (event) => {
    if (event.message) probe.cleanupErrors.push(event.message);
  });
  window.addEventListener("unhandledrejection", (event) => {
    const reason = /** @type {unknown} */ (event.reason);
    probe.cleanupErrors.push(String(reason));
  });
  const NativeWorker = globalThis.Worker;
  globalThis.Worker = class extends NativeWorker {
    /** @param {string|URL} url @param {WorkerOptions} [options] */
    constructor(url, options) {
      super(url, options);
      /** @type {LifecycleProbe["workers"][number]} */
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
    const url = input instanceof Request ? input.url : String(input);
    if (
      probe.badWasm &&
      probe.instances.some(
        (r) => record(record(r.g.opts, "engine options").wasm, "wasm source").url === url,
      )
    ) {
      return Promise.resolve(new Response(new Uint8Array(8)));
    }
    if (
      probe.holdWasm &&
      probe.instances.some(
        (r) => record(record(r.g.opts, "engine options").wasm, "wasm source").url === url,
      )
    ) {
      probe.fetchHeld = true;
      return new Promise((_resolve, reject) => {
        const signal = options?.signal;
        const abort = () => {
          probe.fetchAborted = true;
          const reason = /** @type {unknown} */ (signal?.reason);
          reject(reason instanceof Error ? reason : new Error(String(reason), { cause: reason }));
        };
        if (signal?.aborted) abort();
        else signal?.addEventListener("abort", abort, { once: true });
      });
    }
    return fetch(input, options);
  };
  /** @param {unknown} mod */
  const instrument = (mod) => {
    if (!isRecord(mod) || typeof mod.Gecko !== "function") return;
    const prototype = record(Reflect.get(mod.Gecko, "prototype"), "Gecko prototype");
    if (prototype.__lifecycleProbe) return;
    prototype.__lifecycleProbe = true;
    const init = prototype.init;
    if (!isCallable(init)) throw new TypeError("Lifecycle engine has no init method");
    /** @this {Record<string,unknown>} @param {...unknown} args */
    prototype.init = async function (...args) {
      /** @type {LifecycleInstance} */
      const row = { g: this, sockets: [], ready: false, settled: false, script: null };
      const options = record(this.opts, "engine options");
      probe.instances.push(row);
      if (probe.holdProvider) {
        // Keep the external promise pending even after close. The provider
        // bridge must release its engine continuation without a host reply.
        probe.providerWork = new Promise(() => {});
        const wait = () => {
          probe.providerHeld = true;
          return probe.providerWork;
        };
        options.profile = Object.fromEntries(
          ["stat", "readFile", "writeFile", "readdir", "mkdir", "unlink", "rename"].map((name) => [
            name,
            wait,
          ]),
        );
      }
      const transport = options.tcpTransport;
      if (!isCallable(transport)) throw new TypeError("Lifecycle engine has no TCP transport");
      /** @param {unknown} host @param {unknown} port @param {Record<string,unknown>} callbacks */
      options.tcpTransport = (host, port, callbacks) => {
        const socketRecord = { closed: false, held: host === "pending.cleanup.test" };
        row.sockets.push(socketRecord);
        if (socketRecord.held)
          return {
            send() {},
            close() {
              socketRecord.closed = true;
            },
          };
        const handle = record(
          Reflect.apply(transport, undefined, [
            host,
            port,
            {
              ...callbacks,
              onEof() {
                socketRecord.closed = true;
                invoke(callbacks, "onEof", []);
              },
              /** @param {unknown} code */
              onError(code) {
                socketRecord.closed = true;
                invoke(callbacks, "onError", [code]);
              },
            },
          ]),
          "TCP transport handle",
        );
        return {
          /** @param {unknown} bytes */
          send: (bytes) => invoke(handle, "send", [bytes]),
          close() {
            socketRecord.closed = true;
            invoke(handle, "close", []);
          },
        };
      };
      try {
        const value = await Reflect.apply(init, this, args);
        row.ready = true;
        row.script =
          this.engineUrl || (isRecord(this.mod) ? this.mod.mainScriptUrlOrBlob : undefined);
        const heap = heapOf(this.mod);
        if (!heap) throw new TypeError("Lifecycle engine did not expose its initialized heap");
        row.heap = new WeakRef(heap);
        return value;
      } finally {
        row.settled = true;
      }
    };
    const destroy = prototype.destroy;
    if (!isCallable(destroy)) throw new TypeError("Lifecycle engine has no destroy method");
    /** @this {Record<string,unknown>} @param {...unknown} args */
    prototype.destroy = function (...args) {
      const row = probe.instances.find((r) => r.g === this);
      if (row) {
        row.destroyStartedAt = performance.now();
        row.script ||=
          this.engineUrl ||
          (isRecord(this.mod) ? this.mod.mainScriptUrlOrBlob : undefined) ||
          (isRecord(this.startingModule) ? this.startingModule.mainScriptUrlOrBlob : undefined);
        const heap = heapOf(this.mod) || heapOf(this.startingModule);
        // Memory growth can replace the SharedArrayBuffer wrapper. Check the
        // current heap at teardown, not an earlier wrapper already collected.
        if (heap) row.heap = new WeakRef(heap);
      }
      const result = Reflect.apply(destroy, this, args);
      if (row) row.destroyReturnedAt = performance.now();
      return result;
    };
  };
  const createURL = URL.createObjectURL.bind(URL),
    revokeURL = URL.revokeObjectURL.bind(URL);
  URL.createObjectURL = (blob) => {
    const url = createURL(blob);
    probe.urls.add(url);
    if (blob instanceof Blob && /javascript/.test(blob.type) && blob.size > 100000) {
      probe.importEvents.push({ stage: "blob", at: performance.now(), bytes: blob.size });
      console.info("[gecko-import-phase] blob", blob.size, performance.now());
      void import(url)
        .then((mod) => {
          probe.importEvents.push({ stage: "module", at: performance.now() });
          console.info("[gecko-import-phase] module", performance.now());
          instrument(mod);
          probe.importEvents.push({ stage: "instrumented", at: performance.now() });
          console.info("[gecko-import-phase] instrumented", performance.now());
        })
        .catch(
          /** @param {unknown} error */ (error) => {
            probe.importEvents.push({
              stage: "import failed",
              at: performance.now(),
              error: String(error),
            });
            console.info("[gecko-import-phase] failed", String(error), performance.now());
          },
        );
    }
    return url;
  };
  URL.revokeObjectURL = (url) => {
    probe.urls.delete(url);
    revokeURL(url);
  };
  probe.state = (i) => {
    const r = probe.instances.at(i);
    if (!r) throw new Error(`Missing lifecycle instance ${String(i)}`);
    const g = r.g;
    const script =
      r.script ||
      g.engineUrl ||
      (isRecord(g.mod) ? g.mod.mainScriptUrlOrBlob : undefined) ||
      (isRecord(g.startingModule) ? g.startingModule.mainScriptUrlOrBlob : undefined);
    const workers = probe.workers.filter((w) => w.url === script);
    return {
      workers: workers.length,
      aliveWorkers: workers.filter((w) => !w.terminated).length,
      lastWorkerTerminationAt: Math.max(0, ...workers.map((w) => w.terminatedAt || 0)),
      destroyStartedAt: r.destroyStartedAt || null,
      destroyReturnedAt: r.destroyReturnedAt || null,
      module: !!g.mod,
      startingModule: !!g.startingModule,
      scriptUrl: typeof script === "string" && probe.urls.has(script),
      sockets: r.sockets.filter((s) => !s.closed).length,
      queue: Array.isArray(g.queue)
        ? g.queue.length
        : (() => {
            throw new TypeError("Lifecycle engine queue is not an array");
          })(),
      destroyed: g.destroyed,
      settled: r.settled,
    };
  };
  // Let real Surf boot trigger the module import. Pre-importing the large
  // bundle in this setup task can block the browser driver's eval command.
  resolve(true);
});
