import { describe, expect, test } from "bun:test";
import { githubSlug, highlightCode, renderPage } from "./markdown.ts";

const same = (url: string): string => url;

describe("heading ids", () => {
  test.each([
    ["1. Goals & non-goals", "1-goals--non-goals"],
    ['12. Scribe "Dictionary" tab', "12-scribe-dictionary-tab"],
    ["2. Context — what we already have", "2-context--what-we-already-have"],
    ["snake_case and `code`", "snake_case-and-code"],
  ])("%s is GitHub's %s", (text, id) => {
    expect(githubSlug(text)).toBe(id);
  });

  test("a repeated heading is numbered", () => {
    const { html, marks } = renderPage("## Notes\n\na\n\n## Notes\n\nb\n\n## Notes-1\n\nc", {
      rewriteUrl: same,
    });
    expect(marks.map((m) => m.id)).toEqual(["notes", "notes-1", "notes-1-1"]);
    for (const { id } of marks) expect(html).toContain(`id="${id}"`);
  });

  test("a prefix keeps two documents on one page apart", () => {
    const { marks } = renderPage("## Notes\n\na", { rewriteUrl: same, idPrefix: "wren-" });
    expect(marks[0]?.id).toBe("wren-notes");
  });
});

describe("pages", () => {
  test("the first H1 is the title, H2s hang in the margin", () => {
    const page = renderPage("# Calc\n\nAdds.\n\n## Keys\n\nMany.\n\n### Inner\n\nMore.", {
      rewriteUrl: same,
    });
    expect(page.title).toBe("Calc");
    expect(page.html).not.toContain("<h1");
    expect(page.html).toContain(
      '<div class="side"><h2 id="keys"><a href="#keys">Keys</a></h2></div>',
    );
    expect(page.html).toContain('<h3 id="inner">Inner</h3>');
    expect(page.marks).toEqual([{ id: "keys", label: "Keys", level: 2 }]);
  });

  test("API members hang too, and the table that repeats them goes", () => {
    const page = renderPage(
      "# Files\n\n## Methods\n\n| Member | Summary |\n| --- | --- |\n| [read](#read) | Reads. |\n\n" +
        "### read\n\n```text\nread(path: string): string\n```\n\nReads.",
      { rewriteUrl: same, members: true },
    );
    expect(page.html).not.toContain("<table>");
    expect(page.html).toContain('<pre class="sig"><code>read(path: string): string</code></pre>');
    expect(page.marks.map((m) => m.label)).toEqual(["Methods", "read"]);
  });

  test("a table naming a member with no section of its own stays", () => {
    const page = renderPage(
      "## Methods\n\n| Member | Summary |\n| --- | --- |\n| read | Reads. |\n| write | Writes. |\n\n### read\n\nReads.",
      { rewriteUrl: same, members: true },
    );
    expect(page.html).toContain("write");
  });

  test("addresses in Markdown and in raw HTML are rewritten", () => {
    const { html } = renderPage(
      '[a](x.md) ![shot](s.png)\n\n<audio controls src="a.wav"></audio>\n\n`href="x.md"`',
      { rewriteUrl: (url) => `/yore/${url}` },
    );
    expect(html).toContain('href="/yore/x.md"');
    expect(html).toContain('<img loading="lazy" decoding="async" src="/yore/s.png" alt="shot">');
    expect(html).toContain('<audio preload="metadata" controls src="/yore/a.wav">');
    expect(html).toContain("<code>href=&quot;x.md&quot;</code>");
  });
});

test("listings are escaped, with keywords bold and comments grey", () => {
  expect(highlightCode('const a = "<if>"; // if so')).toBe(
    "<b>const</b> a = &quot;&lt;if&gt;&quot;; <i>// if so</i>",
  );
});
