import { expect, test } from "bun:test";
import { installDomStyles } from "./dom-styles.ts";
import { createStyleSheetResource, registerStyleRule } from "./stylesheets.ts";

test("browser stylesheet installation stays inert in a headless runtime", () => {
  const resource = createStyleSheetResource("headless-dom-styles");
  registerStyleRule(resource, ".headless { display: block; }");

  expect(() => installDomStyles()).not.toThrow();
});
