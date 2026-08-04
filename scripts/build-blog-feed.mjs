#!/usr/bin/env node
// Generates blog/feed.xml — the RSS 2.0 feed Beacon's RSS backend reads as
// the built-in "Development Blog" subscription. Walks blog/*.md (dated post
// files only; skips README.md), parses YAML frontmatter via the shared
// js/blog/posts.ts helpers, renders each post's markdown to HTML at build
// time, and writes a deterministic newest-first feed with full content in
// content:encoded.
//
// No build step runs in CI for the site itself, so this is committed like
// the Help sdk-index: run `bun run build:blog-feed` after adding/editing a
// post and commit the regenerated XML. The script is deterministic (sorted,
// no build timestamps) so re-running on a clean tree produces no diff.
// After merging parallel PRs that each added a post, regenerate once.

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  comparePostsNewestFirst,
  isBlogPostFilename,
  parseFrontmatter,
  postMetaFromSource,
} from "../js/blog/posts.ts";
import { buildBlogFeedXml } from "../js/blog/feed.ts";
import { mdToHtml } from "../js/markdown.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const BLOG_DIR = join(ROOT, "blog");
const OUT = join(ROOT, "blog/feed.xml");

const files = readdirSync(BLOG_DIR).filter(isBlogPostFilename).sort();

const bodyBySlug = new Map();
const posts = files
  .map((name) => {
    const source = readFileSync(join(BLOG_DIR, name), "utf8");
    const meta = postMetaFromSource(name, source);
    bodyBySlug.set(meta.slug, parseFrontmatter(source).body);
    return meta;
  })
  .sort(comparePostsNewestFirst);

writeFileSync(OUT, buildBlogFeedXml(posts, bodyBySlug, mdToHtml));
console.log(`Wrote ${posts.length} posts → ${OUT}`);
