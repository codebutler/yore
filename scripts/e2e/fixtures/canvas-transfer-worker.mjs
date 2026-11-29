// One-frame transfer oracle for retained-canvas; the real worker owns its context.
addEventListener("message", (/** @type {MessageEvent<unknown>} */ event) => {
  const payload = event.data;
  if (
    !payload ||
    typeof payload !== "object" ||
    !("canvas" in payload) ||
    !(payload.canvas instanceof OffscreenCanvas)
  )
    throw new Error("Fixture received no transferred canvas");
  const context = payload.canvas.getContext("2d");
  if (!context) throw new Error("Transferred canvas has no 2d context");
  context.fillStyle = "rgb(90, 80, 70)";
  context.fillRect(0, 0, 8, 8);
  postMessage({ pixel: [...context.getImageData(4, 4, 1, 1).data] });
});
