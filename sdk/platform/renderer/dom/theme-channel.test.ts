import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { themeChannelVar, type ChannelToken } from "./theme-channel.ts";

// Every channel token must name a property sdk/platform/renderer/dom/styles/theme-colors.css defines; a
// miss lowers to an invalid colour and the paint silently disappears (the
// Warning token did, as `--c-warning` against the sheet's `--c-warn`).
test("every channel token names a property the theme sheet defines", () => {
  const sheet = readFileSync(new URL("./styles/theme-colors.css", import.meta.url), "utf8");
  const tokens: ChannelToken[] = [
    "accent",
    "foreground",
    "background",
    "warning",
    "success",
    "danger",
    "share",
  ];
  for (const token of tokens) expect(sheet).toContain(`${themeChannelVar(token)}:`);
});
