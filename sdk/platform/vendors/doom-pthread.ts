// Nested pthread workers have no animation frame provider: an available
// requestAnimationFrame function can accept callbacks without ever firing.
// The game loop needs an independent clock when its owner is itself a worker.
// This TypeScript entrypoint is served through the service worker, but the
// generated DOOM pthread runtime still loads it as a classic script. Keep it
// free of runtime imports and exports.
self.requestAnimationFrame = (callback) => setTimeout(() => callback(performance.now()), 1000 / 60);
self.cancelAnimationFrame = (handle) => clearTimeout(handle);
(self as typeof self & { importScripts(...urls: string[]): void }).importScripts(
  new URL("../../../vendor/doom/doom.js", self.location.href).href,
);
self.addEventListener("error", (event) => {
  self.postMessage({
    cmd: "callHandler",
    handler: "printErr",
    args: [event.error?.stack || event.message],
  });
});
