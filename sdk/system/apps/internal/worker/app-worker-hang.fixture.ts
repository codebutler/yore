// An HMR replacement whose show cannot finish. Main must keep the old frame
// visible and end this worker after the bounded staging wait.
export function create() {
  return { show: () => new Promise<never>(() => {}) };
}
