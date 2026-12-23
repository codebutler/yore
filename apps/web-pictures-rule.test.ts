// A document somebody else wrote loads nothing from the web until the user
// asks for it: whoever shows one in a MarkdownView or a WebView puts the
// view's own `pictureBar()` above it. A view that shows something else is
// listed here with what that is.

import { expect, test } from "bun:test";
import { Glob } from "bun";

const root = new URL("../", import.meta.url).pathname;
const MAKES = /\bnew (?:MarkdownView|WebView)\(/g;

const SHOWS: Readonly<Record<string, string>> = {
  "apps/help/view.ts": "Yore's own help",
  "apps/omnia/content.ts": "the encyclopedia's disc",
  "apps/omnia/reader-host.ts": "the encyclopedia's disc",
  "apps/spin/view.ts": "the site the user is writing, run as a site",
  "shell/file-manager/quick-look.ts": "pages that come with Yore",
};

test("a view of a document says whose it is, or has the bar", async () => {
  const without: string[] = [];
  for (const pattern of ["apps/**/*.{ts,tsx}", "shell/**/*.{ts,tsx}"])
    for await (const path of new Glob(pattern).scan({ cwd: root })) {
      if (path.includes(".test.")) continue;
      const text = await Bun.file(root + path).text();
      const made = text.match(MAKES)?.length ?? 0;
      if (made > (text.match(/\.pictureBar\(\)/g)?.length ?? 0)) without.push(path);
    }
  expect(without.sort()).toEqual(Object.keys(SHOWS).sort());
});

test("Beacon's posts have it, its preview of the user's own post does not need it", async () => {
  const text = await Bun.file(`${root}apps/beacon/beacon.wap`).text();
  const views = [...text.matchAll(/type: (?:MarkdownView|WebView)\n\s+name: (\w+)/g)].map(
    ([, name]) => name ?? "",
  );
  expect(views.sort()).toEqual(["articleDoc", "articleFrame", "previewDoc", "previewFrame"]);
  for (const name of ["articleDoc", "articleFrame"]) {
    expect(text).toContain(`${name}.pictureBar()`);
    expect(text).toContain(`${name}.documentFrom(key, name).document(`);
  }
});
