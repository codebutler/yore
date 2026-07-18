import { expect, test } from "bun:test";
import { findBodyImageProblems } from "./lint-pr-body.mjs";

const A = "https://pub-a6b0cc090f6d4fccab5bd1f6ebfd59d8.r2.dev/aaaa.png";
const B = "https://pub-a6b0cc090f6d4fccab5bd1f6ebfd59d8.r2.dev/bbbb.png";

test("a labelled plain link passes", () => {
  expect(findBodyImageProblems(`See [screenshot](${A}).`)).toEqual([]);
});

test("before/after labelled links pass", () => {
  const body = `**Before:** [screenshot](${A})\n\n**After:** [screenshot](${B})\n`;
  expect(findBodyImageProblems(body)).toEqual([]);
});

test("an empty-label link (stripped-image artifact, PR #664/#689) is flagged", () => {
  const problems = findBodyImageProblems(`Result: [](${A})`);
  expect(problems.length).toBe(1);
  expect(problems[0]).toContain("Empty link label");
});

test("an attempted image embed is flagged (won't survive the write path)", () => {
  const problems = findBodyImageProblems(`![](${A})`);
  expect(problems.some((p) => p.includes("won't render"))).toBe(true);
});

test("backticked / fenced screenshot refs are flagged", () => {
  expect(findBodyImageProblems(`\`![](${A})\``).some((p) => p.includes("backticks"))).toBe(true);
  expect(findBodyImageProblems("```\n" + A + "\n```").some((p) => p.includes("fenced"))).toBe(true);
});

test("HTML <img>/<table> (PR #679/#685 shape) is flagged", () => {
  const body = `<table>\n<tr><td>\`<img src="${A}" width="440">\`</td></tr>\n</table>`;
  const problems = findBodyImageProblems(body);
  expect(problems.some((p) => p.includes("<img>"))).toBe(true);
  expect(problems.some((p) => p.includes("<table>"))).toBe(true);
});

test("a non-screenshot link is ignored", () => {
  expect(findBodyImageProblems("See [the session](https://claude.ai/code/session_x).")).toEqual([]);
});
