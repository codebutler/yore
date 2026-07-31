# Blog

The in-desktop reader for the project's development narratives — the same
posts that live under `blog/` in the repo.

## Using it

- The **left list** shows every post, newest first. Click a row to read it.
- **Search** is full-text (inverted index via `js/fts.ts`): title, summary,
  tags, author, slug, and the post body. Bodies are fetched and indexed when
  the app opens (the list appears first; the status bar says “Indexing
  search…” briefly).
- **Back / Forward / Home** navigate like a browser. Home is the welcome page.

## Opening a specific post

Other apps (and aliases) can deep-link with the `blog:` URL scheme:

- `blog:` — open the welcome page
- `blog:2026-07-31-win2k-login-layout` — open that post by slug

Or call `loadAppModule("blog").then(m => m.show({ slug: "…" }))`.

## Where the posts come from

Posts are ordinary markdown files in `blog/YYYY-MM-DD-kebab-title.md` with
YAML frontmatter (title, date, tags, summary, …). The Blog app reads a
generated metadata catalog at `js/apps/blog/posts.json` — regenerate it with
`bun run build:blog-index` after adding or editing a post's frontmatter.
Full-text search fetches each `blog/*.md` body when the app starts and builds
an in-memory inverted index (shared `js/fts.ts` tokenizer/ranking).
