/** @import {LifecycleProbe,LifecycleInstance} from "./lib/gecko-lifecycle-types.ts" */
/** @import {GeckoWorkerMessage,GeckoSessionMessage,GeckoCommandOp} from "../../sdk/lib/gecko/internal/protocol.ts" */
// Evaluated only by the lifecycle probe, after provisioning and before Surf opens.
// Observes worker-hosted gecko-session resource ownership through the session
// Worker protocol without retaining engine heaps.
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

  const claimedCanvases = new WeakSet();
  const findSurfCanvas = () => {
    const found = [];
    for (const win of document.querySelectorAll('.yore-window[app="surf"]')) {
      const root = win.querySelector(".yore-window-body")?.shadowRoot;
      for (const canvas of root?.querySelectorAll("canvas") ?? []) {
        if (claimedCanvases.has(canvas)) continue;
        const r = canvas.getBoundingClientRect();
        const hit = root.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === canvas;
        found.push({ canvas, hit, area: r.width * r.height });
      }
    }
    found.sort((a, b) => Number(b.hit) - Number(a.hit) || b.area - a.area);
    const canvas = found.at(0)?.canvas ?? null;
    if (canvas) claimedCanvases.add(canvas);
    return canvas;
  };

  let probeCommandId = 2_000_000_000;
  const NativeWorker = globalThis.Worker;
  globalThis.Worker = class extends NativeWorker {
    /** @param {string|URL} url @param {WorkerOptions} [options] */
    constructor(url, options) {
      super(url, options);
      const urlText = String(url);
      /** @type {LifecycleProbe["workers"][number]} */
      const workerRow = { url: urlText, terminated: false, terminatedAt: null };
      probe.workers.push(workerRow);
      const terminate = this.terminate.bind(this);
      if (options?.name !== "gecko-session") {
        this.terminate = () => {
          workerRow.terminated = true;
          workerRow.terminatedAt = performance.now();
          terminate();
        };
        return;
      }

      const send = this.postMessage.bind(this);
      /** @type {Map<number,{resolve:(v:unknown)=>void,reject:(e:Error)=>void}>} */
      const pending = new Map();
      /** @type {Set<number>} */
      const activeCmds = new Set();
      /** @type {Map<number,{closed:boolean,held:boolean}>} */
      const socketsBySid = new Map();
      /** @type {Map<number,{closed:boolean,held:boolean}>} */
      const socketsByCall = new Map();
      let heldBoot = false;

      /** @param {GeckoCommandOp} op @param {...unknown} args */
      const command = (op, ...args) =>
        new Promise((res, rej) => {
          const id = probeCommandId++;
          pending.set(id, { resolve: res, reject: rej });
          activeCmds.add(id);
          send({ type: "cmd", id, op, args });
        });

      /** @type {Record<string,unknown>} */
      const g = {
        cmd: false,
        destroyed: false,
        loadSettled: false,
        canvas: null,
        queue: [],
        evalChrome: async (/** @type {string} */ js) => {
          const result = await command("eval", js);
          if (typeof result !== "string")
            throw new Error("Gecko lifecycle eval returned a non-string result");
          return result;
        },
        load: (/** @type {string} */ targetUrl) => command("load", targetUrl),
      };

      /** @type {LifecycleInstance} */
      const row = {
        g,
        sockets: [],
        ready: false,
        settled: false,
        script: urlText,
        audio: null,
      };
      probe.instances.push(row);

      const markDestroyed = () => {
        if (!row.destroyStartedAt) row.destroyStartedAt = performance.now();
        g.destroyed = true;
        row.settled = true;
        if (heldBoot) {
          heldBoot = false;
          probe.fetchAborted = true;
        }
        for (const s of row.sockets) s.closed = true;
        if (row.audio) row.audio.state = "closed";
        for (const [id, entry] of pending) {
          pending.delete(id);
          activeCmds.delete(id);
          entry.reject(new Error("Gecko session closed"));
        }
        activeCmds.clear();
        row.destroyReturnedAt = performance.now();
      };

      this.terminate = () => {
        workerRow.terminated = true;
        workerRow.terminatedAt = performance.now();
        markDestroyed();
        terminate();
      };

      /** @param {GeckoWorkerMessage|null|undefined} message @param {Transferable[]|StructuredSerializeOptions} [transfer] */
      this.postMessage = (message, transfer) => {
        const dispatch = (/** @type {GeckoWorkerMessage|null|undefined} */ next) => {
          if (transfer === undefined) send(next);
          else if (Array.isArray(transfer)) send(next, transfer);
          else send(next, transfer);
        };
        if (message?.type === "boot") {
          g.canvas = findSurfCanvas();
          if (probe.holdWasm) {
            heldBoot = true;
            probe.fetchHeld = true;
            return;
          }
          if (probe.badWasm) {
            dispatch({ ...message, wasm: new Blob([new Uint8Array(8)]) });
            return;
          }
        } else if (message?.type === "cmd") {
          activeCmds.add(message.id);
        } else if (message?.type === "reply" && socketsByCall.has(message.id)) {
          const rec = socketsByCall.get(message.id);
          socketsByCall.delete(message.id);
          if (rec && typeof message.value === "number") socketsBySid.set(message.value, rec);
          else if (rec) rec.closed = true;
        } else if (message?.type === "sock" && message.op === "close") {
          const rec = socketsBySid.get(message.sid);
          if (rec) {
            rec.closed = true;
            socketsBySid.delete(message.sid);
          }
        } else if (message?.type === "quit") {
          markDestroyed();
        }
        dispatch(message);
      };

      this.addEventListener(
        "message",
        /** @param {MessageEvent<GeckoSessionMessage|null|undefined>} event */
        (event) => {
          const data = event.data;
          if (!data || typeof data !== "object") return;
          if (data.type === "ready") {
            g.canvas ??= findSurfCanvas();
            g.cmd = true;
            row.ready = true;
            row.settled = true;
          } else if (data.type === "fatal") {
            row.settled = true;
            markDestroyed();
          } else if (data.type === "done") {
            activeCmds.delete(data.id);
            if (!pending.has(data.id) && data.error === undefined) {
              // First page load completion settles loadSettled.
              if (row.ready && !g.loadSettled) g.loadSettled = true;
            }
            if (pending.has(data.id)) {
              event.stopImmediatePropagation();
              const entry = pending.get(data.id);
              pending.delete(data.id);
              if (data.error !== undefined) entry?.reject(new Error(data.error));
              else entry?.resolve(data.value);
            }
          } else if (data.type === "audio-resume" || data.type === "audio-node") {
            row.audio ??= { state: "running" };
            row.audio.state = "running";
          } else if (data.type === "audio-close") {
            if (row.audio) row.audio.state = "closed";
          } else if (data.type === "call") {
            if (data.method === "profile" && probe.holdProvider) {
              probe.providerHeld = true;
              event.stopImmediatePropagation();
              return;
            }
            if (data.method === "connect") {
              const host = typeof data.args[0] === "string" ? data.args[0] : "";
              const held = host === "pending.cleanup.test";
              const rec = { closed: false, held };
              row.sockets.push(rec);
              socketsByCall.set(data.id, rec);
              if (held) {
                event.stopImmediatePropagation();
                return;
              }
            }
          } else if (data.type === "sock" && data.op === "close") {
            const rec = socketsBySid.get(data.sid);
            if (rec) {
              rec.closed = true;
              socketsBySid.delete(data.sid);
            }
          } else if (data.type === "quit-done") {
            markDestroyed();
          }
        },
      );

      Object.defineProperty(g, "activeQueueLength", {
        get: () => activeCmds.size,
      });
    }
  };

  const createURL = URL.createObjectURL.bind(URL);
  const revokeURL = URL.revokeObjectURL.bind(URL);
  URL.createObjectURL = (blob) => {
    const url = createURL(blob);
    probe.urls.add(url);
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
    const workers = probe.workers.filter((w) => w.url === r.script);
    const activeQueue = typeof g.activeQueueLength === "number" ? g.activeQueueLength : 0;
    return {
      workers: workers.length,
      aliveWorkers: workers.filter((w) => !w.terminated).length,
      lastWorkerTerminationAt: Math.max(0, ...workers.map((w) => w.terminatedAt || 0)),
      destroyStartedAt: r.destroyStartedAt || null,
      destroyReturnedAt: r.destroyReturnedAt || null,
      module: !g.destroyed && r.ready,
      startingModule: !g.destroyed && !r.settled,
      scriptUrl: typeof r.script === "string" && probe.urls.has(r.script),
      sockets: r.sockets.filter((s) => !s.closed).length,
      queue: activeQueue,
      destroyed: g.destroyed,
      settled: r.settled,
    };
  };
  resolve(true);
});
