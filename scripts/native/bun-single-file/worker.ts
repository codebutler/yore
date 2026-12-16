// The single-file probe's worker: an extra `bun build --compile` entry point,
// so it runs from $bunfs like the main module.
declare const self: Worker;
self.onmessage = (event: MessageEvent<number>) => {
  self.postMessage({ doubled: event.data * 2, url: import.meta.url });
};
