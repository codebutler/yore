// Nested pthread workers have no animation frame provider: an available
// requestAnimationFrame function can accept callbacks without ever firing.
// The game loop needs an independent clock when its owner is itself a worker.
// Documented classic-worker exception (#2267): this is the generated DOOM
// pthread runtime's entrypoint, not an engine host or a module worker.
self.requestAnimationFrame = (callback) => setTimeout(() => callback(performance.now()), 1000 / 60);
self.cancelAnimationFrame = (handle) => clearTimeout(handle);
/** @type {any} */ (self).importScripts(
  new URL("../../../vendor/doom/doom.js", self.location.href).href,
);
self.addEventListener("error", (event) => {
  self.postMessage({
    cmd: "callHandler",
    handler: "printErr",
    args: [event.error?.stack || event.message],
  });
});
