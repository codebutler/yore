import { describe, expect, test } from "bun:test";
import {
  buildBlogFtsIndex,
  comparePostsNewestFirst,
  filterPosts,
  isBlogPostFilename,
  parseFrontmatter,
  parseSimpleYaml,
  postMetaFromSource,
  resolveRelative,
  rewriteBlogAssetUrls,
  searchableTextFromBody,
  welcomeMarkdown,
  type BlogPostMeta,
} from "./posts.ts";

describe("isBlogPostFilename", () => {
  test("accepts dated kebab slugs", () => {
    expect(isBlogPostFilename("2026-07-31-win2k-login-layout.md")).toBe(true);
  });
  test("rejects README and assets", () => {
    expect(isBlogPostFilename("README.md")).toBe(false);
    expect(isBlogPostFilename("assets")).toBe(false);
    expect(isBlogPostFilename("2026-07-31.md")).toBe(false);
  });
});

describe("parseFrontmatter / parseSimpleYaml", () => {
  test("parses quoted fields, inline tags, and folded summary", () => {
    const src = `---
title: "Hello world"
date: 2026-07-31
author: Claude (Cursor) with Eric
session: https://example.com/session
pr: https://github.com/codebutler/pc/pull/1
tags: [wasm, toolkit, "shadow-dom"]
summary: >
  One line about the work
  that wraps in the source.
---

# Body

Hello.
`;
    const { meta, body } = parseFrontmatter(src);
    expect(meta.title).toBe("Hello world");
    expect(meta.date).toBe("2026-07-31");
    expect(meta.author).toBe("Claude (Cursor) with Eric");
    expect(meta.tags).toEqual(["wasm", "toolkit", "shadow-dom"]);
    expect(meta.summary).toBe("One line about the work that wraps in the source.");
    expect(body.trimStart().startsWith("# Body")).toBe(true);
  });

  test("missing frontmatter returns empty meta + full body", () => {
    const { meta, body } = parseFrontmatter("# Just a page\n");
    expect(meta).toEqual({});
    expect(body).toBe("# Just a page\n");
  });

  test("block list tags", () => {
    const meta = parseSimpleYaml(`tags:\n  - one\n  - two\n`);
    expect(meta.tags).toEqual(["one", "two"]);
  });
});

describe("searchableTextFromBody", () => {
  test("strips markdown chrome while keeping code + link labels", () => {
    const text = searchableTextFromBody(`# Title

See [the PR](https://example.com) and ![wave](./a.png).

\`\`\`ts
const SharedArrayBuffer = 1;
\`\`\`

- **Bold** item
`);
    expect(text.toLowerCase()).toContain("title");
    expect(text.toLowerCase()).toContain("the pr");
    expect(text).toContain("const SharedArrayBuffer = 1");
    expect(text.toLowerCase()).toContain("bold item");
    expect(text).not.toContain("https://example.com");
    expect(text).not.toContain("./a.png");
    expect(text).not.toContain("```");
  });
});

describe("postMetaFromSource", () => {
  test("builds a metadata-only catalog row from filename + source", () => {
    const meta = postMetaFromSource(
      "2026-07-31-example.md",
      `---
title: Example
date: 2026-07-31
tags: [a]
summary: "A short blurb."
---

Body mentions SwiftShader.
`,
    );
    expect(meta).toEqual({
      slug: "2026-07-31-example",
      path: "blog/2026-07-31-example.md",
      title: "Example",
      date: "2026-07-31",
      author: undefined,
      session: undefined,
      pr: undefined,
      tags: ["a"],
      summary: "A short blurb.",
    });
  });

  test("falls back to slug date / title when frontmatter omits them", () => {
    const meta = postMetaFromSource("2026-01-02-no-meta.md", "# Hi\n");
    expect(meta.date).toBe("2026-01-02");
    expect(meta.title).toBe("2026-01-02-no-meta");
  });
});

describe("comparePostsNewestFirst / filterPosts / FTS", () => {
  const posts: BlogPostMeta[] = [
    {
      slug: "2026-07-01-older",
      path: "blog/2026-07-01-older.md",
      title: "Older",
      date: "2026-07-01",
      tags: ["vfs"],
      summary: "about disks",
    },
    {
      slug: "2026-07-31-newer",
      path: "blog/2026-07-31-newer.md",
      title: "Newer Wine",
      date: "2026-07-31",
      tags: ["wine"],
      summary: "about pe files",
    },
  ];

  test("sorts by date then slug descending", () => {
    const sorted = posts.slice().sort(comparePostsNewestFirst);
    expect(sorted.map((p) => p.slug)).toEqual(["2026-07-31-newer", "2026-07-01-older"]);
  });

  test("metadata fallback filters across title, tags, summary", () => {
    expect(filterPosts(posts, "wine").map((p) => p.slug)).toEqual(["2026-07-31-newer"]);
    expect(filterPosts(posts, "disk").map((p) => p.slug)).toEqual(["2026-07-01-older"]);
    expect(filterPosts(posts, "  ").length).toBe(2);
  });

  test("inverted index finds body-only terms and ranks title hits first", () => {
    const bodies = new Map([
      ["2026-07-01-older", "we fixed the SharedArrayBuffer path under coop"],
      ["2026-07-31-newer", "putty dialog layout was incomplete"],
    ]);
    const fts = buildBlogFtsIndex(posts, bodies);
    expect(filterPosts(posts, "sharedarraybuffer", fts).map((p) => p.slug)).toEqual([
      "2026-07-01-older",
    ]);
    expect(filterPosts(posts, "putty", fts).map((p) => p.slug)).toEqual(["2026-07-31-newer"]);
    // Title "Newer Wine" ranks above a body-only mention of wine.
    const withBodyWine = [
      ...posts,
      {
        slug: "2026-06-01-misc",
        path: "blog/2026-06-01-misc.md",
        title: "Misc",
        date: "2026-06-01",
        tags: [] as string[],
        summary: "",
      },
    ];
    const fts2 = buildBlogFtsIndex(
      withBodyWine,
      new Map([...bodies, ["2026-06-01-misc", "mentions wine in the body only"]]),
    );
    expect(filterPosts(withBodyWine, "wine", fts2).map((p) => p.slug)).toEqual([
      "2026-07-31-newer",
      "2026-06-01-misc",
    ]);
  });
});

describe("rewriteBlogAssetUrls / resolveRelative", () => {
  test("resolves ./assets against the post directory", () => {
    expect(resolveRelative("blog/", "./assets/foo/a.png")).toBe("blog/assets/foo/a.png");
    expect(resolveRelative("blog/", "assets/foo/a.png")).toBe("blog/assets/foo/a.png");
  });

  test("rewrites relative src/href; leaves schemes alone", () => {
    const html = [
      `<img src="./assets/x/a.png">`,
      `<audio controls src="./assets/x/a.wav"></audio>`,
      `<a href="https://example.com">x</a>`,
      `<a href="#anchor">y</a>`,
    ].join("");
    const out = rewriteBlogAssetUrls(html, "blog/2026-07-08-post.md");
    expect(out).toContain(`src="blog/assets/x/a.png"`);
    expect(out).toContain(`src="blog/assets/x/a.wav"`);
    expect(out).toContain(`href="https://example.com"`);
    expect(out).toContain(`href="#anchor"`);
  });
});

describe("welcomeMarkdown", () => {
  test("pluralizes post count", () => {
    expect(welcomeMarkdown(0)).toContain("**0** posts");
    expect(welcomeMarkdown(1)).toContain("**1** post");
    expect(welcomeMarkdown(2)).toContain("**2** posts");
  });
});
