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

test("sheet genie drives the parent slide on the mesh clock", async () => {
  const source = await Bun.file(new URL("./dialog-host.ts", import.meta.url)).text();
  const appear = source.slice(
    source.indexOf("const appear ="),
    source.indexOf("const performDismiss"),
  );
  const dismiss = source.slice(source.indexOf("const performDismiss"));
  expect(appear).toContain("onFrame:");
  expect(appear).toContain("easeOutCubic(raw)");
  expect(appear).toContain("onBeforeFinish");
  expect(appear).toContain("genieOwnsSlide = true");
  expect(dismiss).toContain("onFrame:");
  expect(dismiss).toContain("easeInCubic(raw)");
  expect(dismiss).toContain("onBeforeFinish");
  const primed = appear.slice(appear.indexOf("onPrimed"), appear.indexOf("onFrame"));
  expect(primed).not.toContain("slideFrame");
  const dismissPrimed = dismiss.slice(dismiss.indexOf("onPrimed"), dismiss.indexOf("onFrame"));
  expect(dismissPrimed).not.toContain("slideFrame");
});

test("sheet parent close slide is the time-reverse of the open ease", async () => {
  const source = await Bun.file(new URL("./dialog-host.ts", import.meta.url)).text();
  expect(source).toContain("function easeOutCubic");
  expect(source).toContain("function easeInCubic");
  const openSlide = source.slice(
    source.indexOf("const startParentSlide"),
    source.indexOf("const appear ="),
  );
  const dismiss = source.slice(source.indexOf("const performDismiss"));
  expect(openSlide).toContain("slideFrame(parent");
  expect(openSlide).not.toContain("easeInCubic");
  expect(dismiss).toContain("easeInCubic");
  const easeOutCubic = (t: number) => 1 - (1 - t) ** 3;
  const easeInCubic = (t: number) => t * t * t;
  for (const t of [0, 0.25, 0.5, 0.75, 1]) {
    expect(easeInCubic(t)).toBeCloseTo(1 - easeOutCubic(1 - t));
  }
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
