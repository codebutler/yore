import { expect, test } from "bun:test";
import { supportsTextSelection } from "./text-selection.ts";

test.each(["text", "search", "url", "tel", "password", "textarea"])(
  "%s supports native text selection",
  (type) => {
    expect(supportsTextSelection(type)).toBe(true);
  },
);

test.each([
  "color",
  "number",
  "date",
  "datetime-local",
  "month",
  "week",
  "time",
  "range",
  "checkbox",
  "radio",
  "email",
  "file",
  "hidden",
  "button",
  "submit",
  "reset",
  "image",
])("%s must not receive native text selection calls", (type) => {
  expect(supportsTextSelection(type)).toBe(false);
});
