# Blog

The in-desktop reader for the project's development narratives — the same
posts that live under `blog/` in the repo.

## Using it

- The **left list** shows every post, newest first. Click a row to read it.
- **Search** is full-text: title, summary, tags, author, slug, and the post body.
- **Back / Forward / Home** navigate like a browser. Home is the welcome page.

## Opening a specific post

Other apps (and aliases) can deep-link with the `blog:` URL scheme:

- `blog:` — open the welcome page
- `blog:2026-07-31-win2k-login-layout` — open that post by slug

Or call `loadAppModule("blog").then(m => m.show({ slug: "…" }))`.

## Where the posts come from

Posts are ordinary markdown files in `blog/YYYY-MM-DD-kebab-title.md` with
YAML frontmatter (title, date, tags, summary, …). The Blog app reads a
generated catalog at `js/apps/blog/posts.json` (metadata plus a plain-text
body field used for search) — regenerate it with `bun run build:blog-index`
after adding or editing a post.
