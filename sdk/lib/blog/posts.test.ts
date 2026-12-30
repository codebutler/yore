import { describe, expect, test } from "bun:test";
import {
  comparePostsNewestFirst,
  formatBlogDate,
  isBlogPostFilename,
  normalizeBlogDate,
  parseFrontmatter,
  parseSimpleYaml,
  postMetaFromSource,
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

describe("normalizeBlogDate / formatBlogDate", () => {
  test("date-only becomes midnight UTC", () => {
    expect(normalizeBlogDate("2026-07-31")).toBe("2026-07-31T00:00:00Z");
    expect(formatBlogDate("2026-07-31")).toBe("2026-07-31");
  });

  test("offsets convert to UTC seconds", () => {
    expect(normalizeBlogDate("2026-07-30T23:56:10-04:00")).toBe("2026-07-31T03:56:10Z");
    expect(normalizeBlogDate("2026-07-31T03:56:10Z")).toBe("2026-07-31T03:56:10Z");
    expect(formatBlogDate("2026-07-31T03:56:10Z")).toBe("2026-07-31");
  });

  test("display day prefers the slug prefix over the UTC instant", () => {
    expect(formatBlogDate("2026-07-31T03:22:26Z", "2026-07-28-compiz-wobbly-burn")).toBe(
      "2026-07-28",
    );
  });
});

describe("parseFrontmatter / parseSimpleYaml", () => {
  test("parses quoted fields, inline tags, and folded summary", () => {
    const src = `---
title: "Hello world"
date: 2026-07-31T03:56:10Z
author: Claude (Cursor) with Eric
session: https://example.com/session
pr: https://github.com/codebutler/yore/pull/1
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
    expect(meta.date).toBe("2026-07-31T03:56:10Z");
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

describe("postMetaFromSource", () => {
  test("builds a metadata-only catalog row from filename + source", () => {
    const meta = postMetaFromSource(
      "2026-07-31-example.md",
      `---
title: Example
date: 2026-07-31T12:34:56Z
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
      date: "2026-07-31T12:34:56Z",
      author: undefined,
      session: undefined,
      pr: undefined,
      tags: ["a"],
      summary: "A short blurb.",
    });
  });

  test("normalizes date-only frontmatter to midnight UTC", () => {
    const meta = postMetaFromSource(
      "2026-07-31-example.md",
      `---
title: Example
date: 2026-07-31
tags: []
summary: ""
---
`,
    );
    expect(meta.date).toBe("2026-07-31T00:00:00Z");
  });

  test("falls back to slug date / title when frontmatter omits them", () => {
    const meta = postMetaFromSource("2026-01-02-no-meta.md", "# Hi\n");
    expect(meta.date).toBe("2026-01-02T00:00:00Z");
    expect(meta.title).toBe("2026-01-02-no-meta");
  });
});

describe("comparePostsNewestFirst", () => {
  const posts: BlogPostMeta[] = [
    {
      slug: "2026-07-01-older",
      path: "blog/2026-07-01-older.md",
      title: "Older",
      date: "2026-07-01T00:00:00Z",
      tags: ["vfs"],
      summary: "about disks",
    },
    {
      slug: "2026-07-31-newer",
      path: "blog/2026-07-31-newer.md",
      title: "Newer Wine",
      date: "2026-07-31T12:00:00Z",
      tags: ["wine"],
      summary: "about pe files",
    },
  ];

  test("sorts by instant then slug descending", () => {
    const sorted = posts.slice().sort(comparePostsNewestFirst);
    expect(sorted.map((p) => p.slug)).toEqual(["2026-07-31-newer", "2026-07-01-older"]);
  });

  test("same calendar day orders by time, not slug", () => {
    const sameDay: BlogPostMeta[] = [
      {
        slug: "2026-07-31-zzz-later-slug",
        path: "blog/2026-07-31-zzz-later-slug.md",
        title: "Earlier",
        date: "2026-07-31T01:00:00Z",
        tags: [],
        summary: "",
      },
      {
        slug: "2026-07-31-aaa-earlier-slug",
        path: "blog/2026-07-31-aaa-earlier-slug.md",
        title: "Later",
        date: "2026-07-31T09:00:00Z",
        tags: [],
        summary: "",
      },
    ];
    const sorted = sameDay.slice().sort(comparePostsNewestFirst);
    expect(sorted.map((p) => p.slug)).toEqual([
      "2026-07-31-aaa-earlier-slug",
      "2026-07-31-zzz-later-slug",
    ]);
  });

  test("slug day clusters beat a later UTC instant on another label", () => {
    const mixed: BlogPostMeta[] = [
      {
        slug: "2026-07-28-older-label",
        path: "blog/2026-07-28-older-label.md",
        title: "Older label, late commit",
        date: "2026-07-31T03:22:26Z",
        tags: [],
        summary: "",
      },
      {
        slug: "2026-07-31-same-day",
        path: "blog/2026-07-31-same-day.md",
        title: "Same day",
        date: "2026-07-31T03:00:00Z",
        tags: [],
        summary: "",
      },
    ];
    const sorted = mixed.slice().sort(comparePostsNewestFirst);
    expect(sorted.map((p) => p.slug)).toEqual(["2026-07-31-same-day", "2026-07-28-older-label"]);
  });
});

test("frontmatter retains native coercion for null and scalar input", () => {
  expect(parseFrontmatter(null)).toEqual({ meta: {}, body: "" });
  expect(parseFrontmatter(12)).toEqual({ meta: {}, body: "12" });
  expect(parseFrontmatter(Symbol("frontmatter"))).toEqual({
    meta: {},
    body: "Symbol(frontmatter)",
  });
});
