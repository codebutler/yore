// @ts-nocheck
import { test, expect } from "bun:test";
import { sanitizeForSam } from "./sam.js";

// sanitizeForSam prepares model text for SAM's reciter, which throws on a
// bare "*" and mangles assorted symbols. It must keep the spoken words.

test("strips asterisk markers but keeps the stage-direction words", () => {
  expect(sanitizeForSam("*poke* hello")).toBe("poke hello");
  expect(sanitizeForSam("At your service. *adjusts monocle*")).toBe(
    "At your service. adjusts monocle",
  );
});

test("collapses whitespace and trims", () => {
  expect(sanitizeForSam("  hello   world \n there ")).toBe("hello world there");
});

test("drops symbols the SAM reciter chokes on", () => {
  expect(sanitizeForSam("run `code` <tag> #1 ~x^2")).toBe("run code tag 1 x 2");
});

test("empty / marker-only input yields an empty string (caller skips audio)", () => {
  expect(sanitizeForSam("")).toBe("");
  expect(sanitizeForSam("   \n  ")).toBe("");
  expect(sanitizeForSam("***")).toBe("");
});

test("keeps digits and basic punctuation SAM can pronounce", () => {
  expect(sanitizeForSam("The year is 2003, friend!")).toBe("The year is 2003, friend!");
});
