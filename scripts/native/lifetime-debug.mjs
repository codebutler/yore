// Opt-in native process-lifetime diagnostics. Install before importing the
// desktop so a completed disposal can report the timers keeping Bun alive.
export function installLifetimeDebug() {
  const pending = new Map();
  for (const kind of ["Timeout", "Interval"]) {
    const schedule = globalThis[`set${kind}`];
    const clear = globalThis[`clear${kind}`];
    globalThis[`set${kind}`] = (callback, delay, ...args) => {
      const stack = new Error().stack;
      let handle;
      handle = schedule(() => {
        if (kind === "Timeout") pending.delete(handle);
        callback(...args);
      }, delay);
      pending.set(handle, { kind, delay, stack });
      return handle;
    };
    globalThis[`clear${kind}`] = (handle) => {
      pending.delete(handle);
      return clear(handle);
    };
  }
  return () => {
    console.log("[native-lifetime] resources", process.getActiveResourcesInfo?.());
    for (const [handle, record] of pending)
      if (handle.hasRef?.() !== false) console.log("[native-lifetime] timer", record);
  };
}
