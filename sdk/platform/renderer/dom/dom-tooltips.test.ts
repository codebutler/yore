import { expect, test } from "bun:test";
import { installDomTooltips } from "./dom-tooltips.ts";

test("tooltip installation is inert when the DOM is unavailable", () => {
  expect(() => installDomTooltips()).not.toThrow();
});
