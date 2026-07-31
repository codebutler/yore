import { describe, expect, test } from "bun:test";
import { buildPostFtsIndex, indexingStatus, postsMatching } from "./store.ts";
import type { BlogPostMeta } from "./posts.ts";

const posts: BlogPostMeta[] = [
  {
    slug: "2026-07-01-a",
    path: "blog/2026-07-01-a.md",
    title: "A",
    date: "2026-07-01",
    tags: [],
    summary: "",
  },
  {
    slug: "2026-07-02-b",
    path: "blog/2026-07-02-b.md",
    title: "B",
    date: "2026-07-02",
    tags: [],
    summary: "",
  },
];

describe("buildPostFtsIndex", () => {
  test("indexes fetched bodies for token search", async () => {
    const sources: Record<string, string> = {
      "blog/2026-07-01-a.md": "---\ntitle: A\n---\n\nMentions xorriso in the body.\n",
      "blog/2026-07-02-b.md": "---\ntitle: B\n---\n\nQuiet post.\n",
    };
    const fts = await buildPostFtsIndex(posts, async (path) => sources[path]!);
    expect(postsMatching(posts, "xorriso", fts).map((p) => p.slug)).toEqual(["2026-07-01-a"]);
    expect(postsMatching(posts, "quiet", fts).map((p) => p.slug)).toEqual(["2026-07-02-b"]);
  });

  test("skips bodies whose fetch fails without throwing", async () => {
    const fts = await buildPostFtsIndex(posts, async (path) => {
      if (path.endsWith("-b.md")) throw new Error("gone");
      return "---\ntitle: A\n---\n\nHello futex.\n";
    });
    expect(postsMatching(posts, "futex", fts).map((p) => p.slug)).toEqual(["2026-07-01-a"]);
    // Failed body → no tokens from that file; query for a body-only term misses.
    expect(postsMatching(posts, "quiet", fts)).toEqual([]);
  });
});

describe("indexingStatus", () => {
  test("pluralizes", () => {
    expect(indexingStatus([])).toBe("Indexing search… 0 posts");
    expect(indexingStatus([posts[0]])).toBe("Indexing search… 1 post");
    expect(indexingStatus(posts)).toBe("Indexing search… 2 posts");
  });
});
