# Blog posts — one per session, after wrapping up

When a session finishes a substantial piece of work, write it up as a blog post
under `blog/`. These are the narrative record of *how* the project got built —
the goal, the wrong turns, the bug that ate an afternoon, the lesson worth
keeping. They're the thing nobody writes and everybody wishes existed.

## The rule

- **One blog post per session.** A post covers one Claude Code session's arc,
  linked via the `session:` frontmatter. Don't split a session into several
  posts or merge several sessions into one — the session is the unit.
- **Write it when wrapping up** — after the work is done and (if it shipped) the
  PR is up/merged. It's part of finishing, like screenshots and CI.
- Use the **`session-blog-post` skill** — it reconstructs the arc from the
  session and drafts the file with correct frontmatter.
- Location + frontmatter + voice: `blog/README.md`. File name
  `blog/YYYY-MM-DD-kebab-title.md`.
- **Do NOT add the new post to any list/index in `blog/README.md`.** That
  file used to keep a hand-curated list of posts and it was removed on
  purpose — it caused constant merge conflicts across parallel branches/PRs.
  Just add the new post file; nothing else in `blog/README.md` needs editing.

## When to skip

Not every session earns a post. Skip when the work has no story:

- Trivial changes (a one-line fix, a typo, a version bump).
- Pure Q&A / investigation that didn't change anything.
- A session that's a small continuation of work already blogged — extend or
  cross-link the existing post instead of writing a thin new one.

If you're unsure whether a session is post-worthy, it probably is — the honest
"here's what went wrong" posts are more valuable than they feel while writing
them. But don't manufacture drama for a boring change; say there's no story and
move on.

## What makes a good one (short version)

The struggle is the content: wrong theories, self-inflicted bugs, the specific
realization that unblocked it. Be concrete (real names, numbers, snippets),
admit mistakes, end with transferable lessons. Keep secrets (tokens, private
data) out — link to where big assets live. Full guidance lives in the skill and
in `blog/README.md`.
