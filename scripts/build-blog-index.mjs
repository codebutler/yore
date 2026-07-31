#!/usr/bin/env node
// Generates js/apps/blog/posts.json — the catalog the Blog app reads to
// populate its post list and full-text search. Walks blog/*.md (dated post
// files only; skips README.md), parses YAML frontmatter + flattens each body
// to a lowercased `text` field via the shared posts.ts helpers, and writes
// a deterministic newest-first JSON index.
//
// No build step runs in CI for the site itself, so this is committed like
// the Help sdk-index: run `bun run build:blog-index` after adding/editing a
// post and commit the regenerated JSON. The script is deterministic (sorted)
// so re-running on a clean tree produces no diff. After merging parallel PRs
// that each added a post, regenerate once.

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  comparePostsNewestFirst,
  isBlogPostFilename,
  postMetaFromSource,
} from "../js/apps/blog/posts.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const BLOG_DIR = join(ROOT, "blog");
const OUT = join(ROOT, "js/apps/blog/posts.json");

const files = readdirSync(BLOG_DIR)
  .filter(isBlogPostFilename)
  .sort();

const posts = files
  .map((name) => postMetaFromSource(name, readFileSync(join(BLOG_DIR, name), "utf8")))
  .sort(comparePostsNewestFirst);

const json = JSON.stringify({ posts }, null, 2) + "\n";
writeFileSync(OUT, json);
console.log(`Wrote ${posts.length} posts → ${OUT}`);
