// Nested pthread workers have no animation frame provider: an available
// requestAnimationFrame function can accept callbacks without ever firing.
// The game loop needs an independent clock when its owner is itself a worker.
self.requestAnimationFrame = (callback) =>
  setTimeout(() => {
    callback(performance.now());
  }, 1000 / 60);
self.cancelAnimationFrame = (handle) => {
  clearTimeout(handle);
};
/** @type {{ importScripts(...urls: string[]): void }} */ (
  /** @type {unknown} */ (self)
).importScripts(new URL("../../../vendor/doom/doom.js", self.location.href).href);
self.addEventListener("error", (event) => {
  /** @type {unknown} */
  const failure = event.error;
  const stack =
    failure !== null && typeof failure === "object" && "stack" in failure
      ? failure.stack
      : undefined;
  self.postMessage({
    cmd: "callHandler",
    handler: "printErr",
    args: [stack || event.message],
  });
});
