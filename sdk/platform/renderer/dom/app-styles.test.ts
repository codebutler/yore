import { expect, test } from "bun:test";

test("window body sheet keeps only paper scrollbars and leftover class hosts", async () => {
  const source = await Bun.file(new URL("./app-styles.ts", import.meta.url)).text();
  const css = source.slice(
    source.indexOf("const WINDOW_BODY_CSS = `"),
    source.indexOf("function buildWindowBodySheet"),
  );
  expect(css).toContain(':host-context(.yore-window[skin="paper"])');
  expect(css).toContain(".yore-toolbar");
  expect(css).toContain(".yore-statusbar");
  expect(css).not.toContain(".yore-body-inner");
  expect(css).not.toContain(".filter-btn");
  expect(css).not.toContain(".yore-scroll");
  expect(css).not.toContain(".file-grid");
  expect(css).not.toContain(".settling");
});
