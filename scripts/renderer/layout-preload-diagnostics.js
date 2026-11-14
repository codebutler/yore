// Optional agent-browser --init-script. Operation timings only: do not score
// frame pacing with this wrapper installed. All times use the page clock.
(() => {
  /** @type {{idle:{start:number,duration:number}[],tasks:{start:number,duration:number}[],posts:{worker:number|undefined,start:number,duration:number,fontBytes:number,keys:string[],caller:string|undefined}[]}} */
  const samples = { idle: [], posts: [], tasks: [] };
  globalThis.yoreLayoutPreloadDiagnostics = samples;
  /** @type {Partial<Pick<Window,"requestIdleCallback">>} */
  const capabilities = window;
  // Forward idle.call(this,...); this init-script instrumentation ends on navigation.
  const idle = capabilities.requestIdleCallback;
  if (idle)
    window.requestIdleCallback = function (callback, options) {
      return idle.call(
        this,
        (deadline) => {
          const start = performance.now();
          try {
            callback(deadline);
          } finally {
            if (samples.idle.length < 100)
              samples.idle.push({ start, duration: performance.now() - start });
          }
        },
        options,
      );
    };
  // Forward post.apply(this,args); this init-script instrumentation ends on navigation.
  // oxlint-disable-next-line typescript/unbound-method
  const post = Worker.prototype.postMessage;
  /** @type {WeakMap<Worker,number>} */
  const workers = new WeakMap();
  let nextWorker = 0;
  Worker.prototype.postMessage = function (...args) {
    const message = /** @type {unknown} */ (args[0]);
    if (
      message === null ||
      typeof message !== "object" ||
      !("type" in message) ||
      message.type !== "init" ||
      !("fonts" in message) ||
      !message.fonts
    ) {
      post.apply(this, args);
      return;
    }
    if (!workers.has(this)) workers.set(this, nextWorker++);
    /** @type {Set<object>} */
    const seen = new Set();
    /** @param {unknown} value @returns {number} */
    const bytes = (value) => {
      if (!value || typeof value !== "object" || seen.has(value)) return 0;
      seen.add(value);
      if (value instanceof ArrayBuffer) return value.byteLength;
      if (ArrayBuffer.isView(value)) return bytes(value.buffer);
      return Object.values(value).reduce(
        (/** @type {number} */ sum, /** @type {unknown} */ child) => sum + bytes(child),
        0,
      );
    };
    const fontBytes = bytes(message.fonts);
    const start = performance.now();
    try {
      post.apply(this, args);
      return;
    } finally {
      if (samples.posts.length < 100)
        samples.posts.push({
          worker: workers.get(this),
          start,
          duration: performance.now() - start,
          fontBytes,
          keys: Object.keys(message),
          caller: new Error().stack,
        });
    }
  };
  if (PerformanceObserver.supportedEntryTypes.includes("longtask"))
    new PerformanceObserver((list) => {
      for (const task of list.getEntries())
        if (samples.tasks.length < 100)
          samples.tasks.push({ start: task.startTime, duration: task.duration });
    }).observe({ type: "longtask", buffered: true });
})();
