// Optional agent-browser --init-script. Operation timings only: do not score
// frame pacing with this wrapper installed. All times use the page clock.
(() => {
  const samples = { idle: [], posts: [], tasks: [] };
  globalThis.yoreLayoutPreloadDiagnostics = samples;
  const idle = window.requestIdleCallback;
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
  const post = Worker.prototype.postMessage;
  const workers = new WeakMap();
  let nextWorker = 0;
  Worker.prototype.postMessage = function (...args) {
    const message = args[0];
    if (message?.type !== "init" || !message.fonts) return post.apply(this, args);
    if (!workers.has(this)) workers.set(this, nextWorker++);
    const seen = new Set();
    const bytes = (value) => {
      if (!value || typeof value !== "object" || seen.has(value)) return 0;
      seen.add(value);
      if (value instanceof ArrayBuffer) return value.byteLength;
      if (ArrayBuffer.isView(value)) return bytes(value.buffer);
      return Object.values(value).reduce((sum, child) => sum + bytes(child), 0);
    };
    const fontBytes = bytes(message.fonts);
    const start = performance.now();
    try {
      return post.apply(this, args);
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
