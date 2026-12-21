import { expect, test } from "bun:test";
import { BASE_CSS, SCROLLBAR_CSS } from "./base-styles.ts";

test("hosted window presence is projected on the frame, not selected by CSS", () => {
  expect(BASE_CSS).not.toContain(".yore-window.fade-in.visible");
  expect(BASE_CSS).not.toContain("--yore-presence-alpha");
});

test("custom scrollbars include the semantic thin WebKit variant", () => {
  expect(SCROLLBAR_CSS).toContain('[data-yore-scrollbar="thin"]::-webkit-scrollbar');
  expect(SCROLLBAR_CSS).toContain("width: 10px;");
  expect(SCROLLBAR_CSS).toContain(
    '[data-yore-scrollbar="thin"]::-webkit-scrollbar-button:vertical:end:increment',
  );
  // `none` is inline `scrollbar-width: none`, which needs no WebKit rule.
  expect(SCROLLBAR_CSS).not.toContain('[data-yore-scrollbar="none"]');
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

test("mobile scrollbars use 6px gutters and hide chevron buttons in light and shadow DOM", () => {
  expect(SCROLLBAR_CSS).toContain("html.mobile ::-webkit-scrollbar");
  expect(SCROLLBAR_CSS).toContain(":host-context(html.mobile) ::-webkit-scrollbar");
  expect(SCROLLBAR_CSS).toContain("width: 6px;");
  expect(SCROLLBAR_CSS).toContain("display: none;");
});
