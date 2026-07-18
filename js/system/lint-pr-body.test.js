import { expect, test } from "bun:test";
import { findBodyImageProblems } from "./lint-pr-body.mjs";

const A = "https://pub-a6b0cc090f6d4fccab5bd1f6ebfd59d8.r2.dev/aaaa.png";
const B = "https://pub-a6b0cc090f6d4fccab5bd1f6ebfd59d8.r2.dev/bbbb.png";

test("a correct bare-markdown image passes", () => {
  expect(findBodyImageProblems(`Here it is:\n\n![](${A})\n`)).toEqual([]);
});

test("a correct GFM pipe table of images passes", () => {
  const body = `Result:\n\n| Before | After |\n| --- | --- |\n| ![](${A}) | ![](${B}) |\n`;
  expect(findBodyImageProblems(body)).toEqual([]);
});

test("PR #689 shape — pipe-table cells missing the leading '!' are flagged", () => {
  const body = `| Before | After |\n| --- | --- |\n| [](${A}) | [](${B}) |\n`;
  const problems = findBodyImageProblems(body);
  expect(problems.length).toBe(2);
  expect(problems.every((p) => p.includes("Missing the leading"))).toBe(true);
});

test("PR #679 shape — backticked <img> cells in an HTML table are flagged", () => {
  const body = `<table>\n<tr><td>\`<img src="${A}" width="440">\`</td></tr>\n</table>`;
  const problems = findBodyImageProblems(body);
  expect(problems.some((p) => p.includes("backticks"))).toBe(true);
  expect(problems.some((p) => p.includes("<img>"))).toBe(true);
  expect(problems.some((p) => p.includes("<table>"))).toBe(true);
});

test("a screenshot inside a fenced block is flagged", () => {
  const body = "```\n![](" + A + ")\n```";
  expect(findBodyImageProblems(body).some((p) => p.includes("fenced"))).toBe(true);
});

test("a non-screenshot link is ignored", () => {
  expect(findBodyImageProblems("See [the session](https://claude.ai/code/session_x).")).toEqual([]);
});
