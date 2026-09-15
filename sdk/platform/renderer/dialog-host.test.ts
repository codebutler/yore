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
