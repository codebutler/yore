import { describe, expect, test } from "bun:test";
import { markDirectoryUrls, markTemplateUrls } from "./vite-directory-urls.mjs";

describe("markDirectoryUrls", () => {
  test("marks directory URLs, including the site root", () => {
    expect(markDirectoryUrls('const SITE = new URL("../../", import.meta.url);')).toBe(
      'const SITE = new URL(/* @vite-ignore */ "../../", import.meta.url);',
    );
    expect(markDirectoryUrls("new URL('../../../css/', import.meta.url).href")).toBe(
      "new URL(/* @vite-ignore */ '../../../css/', import.meta.url).href",
    );
  });

  test("leaves file URLs to Vite", () => {
    expect(markDirectoryUrls('new URL("./vm-worker.ts", import.meta.url)')).toBeNull();
    expect(markDirectoryUrls('new URL("../x.wasm", import.meta.url)')).toBeNull();
  });

  test("leaves templates with substitutions and other bases alone", () => {
    expect(markDirectoryUrls("new URL(`./${dir}/`, import.meta.url)")).toBeNull();
    expect(markDirectoryUrls('new URL("../", base)')).toBeNull();
    expect(markDirectoryUrls("no urls here")).toBeNull();
  });

  test("marks every occurrence", () => {
    const code = 'a = new URL("../a/", import.meta.url)\nb = new URL("../b/", import.meta.url)';
    expect(markDirectoryUrls(code)?.match(/@vite-ignore/g)?.length).toBe(2);
  });
});

describe("markTemplateUrls", () => {
  test("marks a template with a substitution: Vite's glob misses paths with a slash", () => {
    expect(
      markTemplateUrls("const r = await fetch(new URL(`../../../${path}`, import.meta.url));"),
    ).toBe(
      "const r = await fetch(new URL(/* @vite-ignore */ `../../../${path}`, import.meta.url));",
    );
    expect(markTemplateUrls("new URL(`./samples/${file}`, import.meta.url).href")).toBe(
      "new URL(/* @vite-ignore */ `./samples/${file}`, import.meta.url).href",
    );
  });

  test("leaves plain literals and other bases alone", () => {
    expect(markTemplateUrls("new URL(`./x.wasm`, import.meta.url)")).toBeNull();
    expect(markTemplateUrls('new URL("./vm-worker.ts", import.meta.url)')).toBeNull();
    expect(markTemplateUrls("new URL(`${a}/b`, base)")).toBeNull();
  });
});
