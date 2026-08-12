#!/usr/bin/env node
// Generates blog/feed.xml — an Atom 1.0 feed Beacon's RSS/Atom backend
// reads as the built-in "Development Blog" subscription. Walks blog/*.md
// (dated post files only; skips README.md), parses YAML frontmatter via the
// shared js/blog/posts.ts helpers, and writes a deterministic newest-first
// feed. Each entry's body lives in the markdown file; the XML points at it
// with `<content type="text/markdown" src="…"/>` (RFC 4287 §4.1.3.2).
//
// No build step runs in CI for the site itself, so this is committed like
// the Help sdk-index: run `bun run build:blog-feed` after adding a post
// (or changing its frontmatter) and commit the regenerated XML. Editing a
// post's body alone does not change the feed. The script is deterministic
// (sorted, no build timestamps) so re-running on a clean tree produces no
// diff. After merging parallel PRs that each added a post, regenerate once.

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  comparePostsNewestFirst,
  isBlogPostFilename,
  postMetaFromSource,
} from "../js/blog/posts.ts";
import { buildBlogFeedXml } from "../js/blog/feed.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const BLOG_DIR = join(ROOT, "blog");
const OUT = join(ROOT, "blog/feed.xml");

const files = readdirSync(BLOG_DIR).filter(isBlogPostFilename).sort();

const posts = files
  .map((name) => postMetaFromSource(name, readFileSync(join(BLOG_DIR, name), "utf8")))
  .sort(comparePostsNewestFirst);

writeFileSync(OUT, buildBlogFeedXml(posts));
console.log(`Wrote ${posts.length} posts → ${OUT}`);
