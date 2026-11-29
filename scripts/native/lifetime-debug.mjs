// Opt-in native process-lifetime diagnostics. Install before importing the
// desktop so a completed disposal can report the timers keeping Bun alive.
export function installLifetimeDebug() {
  /** @type {Map<ReturnType<typeof setTimeout>,{kind:string,delay:number|undefined,stack:string|undefined}>} */
  const pending = new Map();
  for (const kind of /** @type {const} */ (["Timeout", "Interval"])) {
    const schedule = globalThis[kind === "Timeout" ? "setTimeout" : "setInterval"];
    const clear = globalThis[kind === "Timeout" ? "clearTimeout" : "clearInterval"];
    /** @param {(...args:unknown[])=>void} callback @param {number} [delay] @param {unknown[]} args */
    const trackedSchedule = (callback, delay, ...args) => {
      const stack = new Error().stack;
      /** @type {ReturnType<typeof setTimeout>|undefined} */
      let handle;
      handle = schedule(() => {
        if (kind === "Timeout" && handle !== undefined) pending.delete(handle);
        callback(...args);
      }, delay);
      pending.set(handle, { kind, delay, stack });
      return handle;
    };
    /** @param {ReturnType<typeof setTimeout>} handle */
    const trackedClear = (handle) => {
      pending.delete(handle);
      clear(handle);
    };
    if (
      !Reflect.set(globalThis, `set${kind}`, trackedSchedule) ||
      !Reflect.set(globalThis, `clear${kind}`, trackedClear)
    )
      throw new TypeError(`Cannot install ${kind} lifetime diagnostics`);
  }
  return () => {
    console.log("[native-lifetime] resources", process.getActiveResourcesInfo());
    for (const [handle, record] of pending)
      if (handle.hasRef()) console.log("[native-lifetime] timer", record);
  };
}
