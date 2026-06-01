import { test, expect } from "bun:test";
import { makeEmotionInstance } from "./emotion-css.ts";
import { withActiveCss, activeCss } from "./active-emotion.ts";

// makeEmotionInstance needs a real ShadowRoot (createInstance writes a <style>
// into the container), which bun's headless realm doesn't provide. The DOM
// round-trip — a style object authored in a window scope resolving to a hashed
// class whose rule lands INSIDE the shadow root — is proven in the Playwright
// spec (Task 13). Under bun we assert the module surface + the active-css scope.
const hasDom =
  typeof document !== "undefined" && typeof (document as any).createElement === "function";

test("makeEmotionInstance is exported as a function", () => {
  expect(typeof makeEmotionInstance).toBe("function");
});

test("activeCss throws outside a window render scope", () => {
  expect(() => activeCss({ color: "red" })).toThrow();
});

test("withActiveCss installs and restores the active css resolver", () => {
  const fake = (s: object) => "fake-" + Object.keys(s).join("-");
  const cls = withActiveCss(fake, () => activeCss({ color: "red" }));
  expect(cls).toBe("fake-color");
  // restored after the scope
  expect(() => activeCss({ color: "red" })).toThrow();
});

test.if(hasDom)("returns a css() bound to a container that yields a class name", () => {
  const host = document.createElement("div");
  const root = host.attachShadow({ mode: "open" });
  const css = makeEmotionInstance(root);
  const cls = css({ color: "red" });
  expect(typeof cls).toBe("string");
  expect(cls.length).toBeGreaterThan(0);
});
