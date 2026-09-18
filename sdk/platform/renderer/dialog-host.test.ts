import { expect, test } from "bun:test";

test("sheet open holds composite alpha at 0 until the genie overlay is primed", async () => {
  const source = await Bun.file(new URL("./dialog-host.ts", import.meta.url)).text();
  expect(source).toContain('nativeFrame.style.setProperty("--yore-win-alpha", "0")');
  expect(source).toContain("setWindowHostAlpha(nativeFrame, 0)");
  expect(source).toContain("holdLiveHidden()");
  expect(source).not.toContain('nativeFrame.classList.remove("fade-in")');
  const appear = source.slice(source.indexOf("const appear ="));
  const primed = appear.slice(0, appear.indexOf("onFinish"));
  expect(primed).not.toContain("setWindowHostSkipped(nativeFrame, true)");
  expect(primed).not.toContain("setWindowHostAlpha(nativeFrame, 1)");
});

test("sheet pin loop only writes frame geometry when the glue actually moved", async () => {
  const source = await Bun.file(new URL("./dialog-host.ts", import.meta.url)).text();
  const pin = source.slice(source.indexOf("const pin = () => {"), source.indexOf("pin();"));
  // setFrame requests a host paint unconditionally; an unguarded write per
  // animation frame kept the sheet, its parent and the screen composite
  // repainting for as long as the sheet was open.
  expect(pin).toContain("if (changed) {");
  expect(pin).toContain("frame.setFrame({ left, top, zIndex });");
  expect(pin.indexOf("if (changed) {")).toBeLessThan(
    pin.indexOf("frame.setFrame({ left, top, zIndex });"),
  );
  expect(pin.indexOf("if (changed) {")).toBeLessThan(pin.indexOf("dim.style.left ="));
});
