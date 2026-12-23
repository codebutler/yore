import { expect, test } from "bun:test";
import { isPageNavigation } from "./navigation.ts";

// What Surf's Gecko sends to http://local.<zone>, as recorded. It sends no
// Sec-Fetch header to a plain http address.
const PAGE = { "upgrade-insecure-requests": "1", priority: "u=0, i" };
const FRAME = { "upgrade-insecure-requests": "1", priority: "u=4" };
const IMAGE = { accept: "image/avif,image/webp,image/*;q=0.8,*/*;q=0.5", priority: "u=5, i" };
const STYLE = { accept: "text/css,*/*;q=0.1", priority: "u=2" };
const SCRIPT = { accept: "*/*" };
const FETCH = { accept: "text/html", priority: "u=4" };

test("only a page of its own in the tab is a navigation", () => {
  expect(isPageNavigation(PAGE)).toBe(true);
  for (const headers of [FRAME, IMAGE, STYLE, SCRIPT, FETCH, {}])
    expect(isPageNavigation(headers)).toBe(false);
  // An engine that sends no priority.
  expect(isPageNavigation({ "upgrade-insecure-requests": "1" })).toBe(true);
});

test("Sec-Fetch decides where it is sent", () => {
  const sent = (dest: string, mode: string) => ({
    ...PAGE,
    "sec-fetch-dest": dest,
    "sec-fetch-mode": mode,
  });
  expect(isPageNavigation(sent("document", "navigate"))).toBe(true);
  expect(isPageNavigation(sent("iframe", "navigate"))).toBe(false);
  expect(isPageNavigation(sent("image", "no-cors"))).toBe(false);
  expect(isPageNavigation({ ...PAGE, "sec-fetch-dest": "document" })).toBe(false);
});
