#!/usr/bin/env node
// Generates blog/feed.xml — an Atom 1.0 feed Beacon's RSS/Atom backend
// reads as the built-in "Development Blog" subscription. Walks blog/*.md
// (dated post files only; skips README.md), parses YAML frontmatter via the
// shared sdk/lib/blog/posts.ts helpers, and writes a deterministic newest-first
// feed. Each entry's body lives in the markdown file; the XML points at it
// with `<content type="text/markdown" src="…"/>` (RFC 4287 §4.1.3.2).
//
// No build step runs in CI for the site itself. A `rebuild-catalogs` job on
// main regenerates this file after merge — do not commit it from a PR (that
// is how parallel posts conflict). `bun run build:blog-feed` still exists
// for local inspection. The script is deterministic (sorted, no build
// timestamps) so re-running on a clean tree produces no diff.

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  comparePostsNewestFirst,
  isBlogPostFilename,
  postMetaFromSource,
} from "../sdk/lib/blog/posts.ts";
import { buildBlogFeedXml } from "../sdk/lib/blog/feed.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const BLOG_DIR = join(ROOT, "blog");
const OUT = join(ROOT, "blog/feed.xml");

const files = readdirSync(BLOG_DIR).filter(isBlogPostFilename).sort();

const posts = files
  .map((name) => postMetaFromSource(name, readFileSync(join(BLOG_DIR, name), "utf8")))
  .sort(comparePostsNewestFirst);

writeFileSync(OUT, buildBlogFeedXml(posts));
console.log(`Wrote ${String(posts.length)} posts → ${OUT}`);
