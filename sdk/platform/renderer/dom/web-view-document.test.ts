import { expect, test } from "bun:test";
import { withDesktopWebChrome } from "./web-view-document.ts";

test("desktop chrome keeps authored HTML and embeds the renderer scrollbar face", () => {
  const html = "<html><head><title>Preview</title></head><body><p>Page</p></body></html>";
  const out = withDesktopWebChrome(html);
  expect(out).toContain(
    '<head><link rel="stylesheet" href="sdk/platform/renderer/dom/styles/theme-colors.css">',
  );
  expect(out).toContain("::-webkit-scrollbar");
  expect(out).toContain("<title>Preview</title></head><body><p>Page</p>");
  expect(withDesktopWebChrome("<p>Fragment</p>")).toMatch(/^<head>/);
});
