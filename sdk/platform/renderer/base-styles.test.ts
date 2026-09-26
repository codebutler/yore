import { expect, test } from "bun:test";
import { SCROLLBAR_CSS } from "./base-styles.ts";

test("custom scrollbars include semantic thin and hidden WebKit variants", () => {
  expect(SCROLLBAR_CSS).toContain('[data-yore-scrollbar="thin"]::-webkit-scrollbar');
  expect(SCROLLBAR_CSS).toContain("width: 10px;");
  expect(SCROLLBAR_CSS).toContain(
    '[data-yore-scrollbar="thin"]::-webkit-scrollbar-button:vertical:end:increment',
  );
  expect(SCROLLBAR_CSS).toContain('[data-yore-scrollbar="none"]::-webkit-scrollbar');
  expect(SCROLLBAR_CSS).toContain("var(--scrollbar-arrow-up)");
  expect(SCROLLBAR_CSS).toContain("var(--scrollbar-arrow-down)");
});

test("a thin scrollbar scope reaches its box and every scroller inside it", () => {
  expect(SCROLLBAR_CSS).toContain('[data-yore-scrollbars="thin"]::-webkit-scrollbar,');
  expect(SCROLLBAR_CSS).toContain('[data-yore-scrollbars="thin"] ::-webkit-scrollbar {');
  expect(SCROLLBAR_CSS).toContain(
    '[data-yore-scrollbars="thin"] ::-webkit-scrollbar-button:vertical:end:increment',
  );
  expect(SCROLLBAR_CSS).toContain(
    '[data-yore-scrollbars="thin"] ::-webkit-scrollbar-button:horizontal:end:increment',
  );
});
