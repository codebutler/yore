import { expect, test } from "bun:test";
import { HEADING_SIZES } from "../type-scale.ts";
import { Heading } from "./heading.ts";

test("a heading's level sets its size and weight from the type scale", () => {
  for (const level of [1, 2, 3, 4, 5, 6] as const) {
    const heading = new Heading(level, "Title");
    expect(heading.getLevel()).toBe(level);
    expect(heading.state.content.headingLevel).toBe(level);
    expect(heading.state.paint.typography?.size).toBe(HEADING_SIZES[level - 1]);
    expect(heading.state.paint.typography?.weight).toBe("bold");
  }
  expect(new Heading().getLevel()).toBe(2);
});

test("changing the level follows the scale unless size or weight were chosen", () => {
  const scaled = new Heading(1).level(4);
  expect(scaled.state.paint.typography?.size).toBe(16);
  expect(scaled.state.content.headingLevel).toBe(4);

  const sized = new Heading(1).size(40).weight("normal").level(3);
  expect(sized.state.paint.typography?.size).toBe(40);
  expect(sized.state.paint.typography?.weight).toBe("normal");
  expect(sized.getLevel()).toBe(3);
});
