import { describe, expect, test } from "bun:test";
import { classifyGroads } from "./build-groads-edition.ts";

describe("build-groads-edition", () => {
  test("maps gROADS v1 FCLASS to Atlas transport classes and minzoom", () => {
    expect(classifyGroads(1)).toEqual({ cls: "P", minzoom: 3 });
    expect(classifyGroads(2)).toEqual({ cls: "P", minzoom: 3 });
    expect(classifyGroads(3)).toEqual({ cls: "S", minzoom: 5 });
    expect(classifyGroads(4)).toEqual({ cls: "O", minzoom: 6 });
    expect(classifyGroads(0)).toEqual({ cls: "O", minzoom: 6 });
    expect(classifyGroads(5)).toEqual({ cls: "O", minzoom: 8 });
    expect(classifyGroads(6)).toEqual({ cls: "O", minzoom: 8 });
  });
});
