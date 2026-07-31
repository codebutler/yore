import { describe, expect, test } from "bun:test";
import {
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
  test("lowercases and strips markdown chrome while keeping code + link labels", () => {
    const text = searchableTextFromBody(`# Title

See [the PR](https://example.com) and ![wave](./a.png).

\`\`\`ts
const SharedArrayBuffer = 1;
\`\`\`

- **Bold** item
`);
    expect(text).toContain("title");
    expect(text).toContain("the pr");
    expect(text).toContain("const sharedarraybuffer = 1");
    expect(text).toContain("bold item");
    expect(text).not.toContain("https://example.com");
    expect(text).not.toContain("./a.png");
    expect(text).not.toContain("```");
  });
});

describe("postMetaFromSource", () => {
  test("builds a catalog row from filename + source", () => {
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
      text: "body mentions swiftshader.",
    });
  });

  test("falls back to slug date / title when frontmatter omits them", () => {
    const meta = postMetaFromSource("2026-01-02-no-meta.md", "# Hi\n");
    expect(meta.date).toBe("2026-01-02");
    expect(meta.title).toBe("2026-01-02-no-meta");
    expect(meta.text).toBe("hi");
  });
});

describe("comparePostsNewestFirst / filterPosts", () => {
  const posts: BlogPostMeta[] = [
    {
      slug: "2026-07-01-older",
      path: "blog/2026-07-01-older.md",
      title: "Older",
      date: "2026-07-01",
      tags: ["vfs"],
      summary: "about disks",
      text: "we fixed the sharedarraybuffer path under coop",
    },
    {
      slug: "2026-07-31-newer",
      path: "blog/2026-07-31-newer.md",
      title: "Newer Wine",
      date: "2026-07-31",
      tags: ["wine"],
      summary: "about pe files",
      text: "putty dialog layout was incomplete",
    },
  ];

  test("sorts by date then slug descending", () => {
    const sorted = posts.slice().sort(comparePostsNewestFirst);
    expect(sorted.map((p) => p.slug)).toEqual(["2026-07-31-newer", "2026-07-01-older"]);
  });

  test("filters across title, tags, summary", () => {
    expect(filterPosts(posts, "wine").map((p) => p.slug)).toEqual(["2026-07-31-newer"]);
    expect(filterPosts(posts, "disk").map((p) => p.slug)).toEqual(["2026-07-01-older"]);
    expect(filterPosts(posts, "  ").length).toBe(2);
  });

  test("full-text matches body-only terms and ranks meta hits first", () => {
    expect(filterPosts(posts, "sharedarraybuffer").map((p) => p.slug)).toEqual([
      "2026-07-01-older",
    ]);
    expect(filterPosts(posts, "putty").map((p) => p.slug)).toEqual(["2026-07-31-newer"]);
    // "wine" is a meta hit on newer; a body-only hit on older would follow.
    const withBodyWine: BlogPostMeta[] = [
      posts[0],
      { ...posts[1], text: "no body hit here" },
      {
        slug: "2026-06-01-misc",
        path: "blog/2026-06-01-misc.md",
        title: "Misc",
        date: "2026-06-01",
        tags: [],
        summary: "",
        text: "mentions wine in the body only",
      },
    ];
    expect(filterPosts(withBodyWine, "wine").map((p) => p.slug)).toEqual([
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
