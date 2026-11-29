// A real transport boundary can receive a malformed payload despite its contract.
self.onmessage = () => {
  self.postMessage({ type: "result", id: 1, ok: true, snapshot: {} });
};
