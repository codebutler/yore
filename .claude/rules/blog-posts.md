# Blog posts — one per session, after wrapping up

When a session finishes a substantial piece of work, write it up as a blog post
under `blog/`. These are the narrative record of *how* the project got built —
the goal, the wrong turns, the bug that ate an afternoon, the lesson worth
keeping. They're the thing nobody writes and everybody wishes existed.

## The rule

- **One blog post per session.** A post covers one Claude Code session's arc,
  linked via the `session:` frontmatter. Don't split a session into several
  posts or merge several sessions into one — the session is the unit.
- **The blog post is part of the SAME PR as the code change — not a follow-up,
  not a separate branch.** Write the post before opening the PR (or add it as
  another commit on the same branch before the PR is considered done), so it
  ships in the same diff as the work it describes.
  - **Do NOT wait until the PR merges to write the post.** By the time a PR
    merges, the feature branch is gone/stale — there's no clean place left to
    commit the post, and "I'll do it after merge" is how posts silently never
    get written.
  - **Do NOT open a separate branch or PR for the blog post.** One branch, one
    PR, one commit history: code + narrative together.
- **Write it when wrapping up** — after the work is done, before pushing/opening
  the PR. It's part of finishing, like screenshots and CI, not an afterward.
- Use the **`session-blog-post` skill** — it reconstructs the arc from the
  session and drafts the file with correct frontmatter.
- Location + frontmatter + voice: `blog/README.md`. File name
  `blog/YYYY-MM-DD-kebab-title.md`. Frontmatter `date:` is a full UTC
  instant (`YYYY-MM-DDTHH:mm:ssZ`), not date-only — same-day posts sort by
  time in the Blog app.
- **Do NOT add the new post to any list/index in `blog/README.md`.** That
  file used to keep a hand-curated list of posts and it was removed on
  purpose — it caused constant merge conflicts across parallel branches/PRs.
  Just add the new post file; nothing else in `blog/README.md` needs editing.
- **Do NOT regenerate or commit `blog/feed.xml`.** A dedicated `rebuild-catalogs`
  job on `main` rebuilds the Atom catalog after merge (and cancels any
  in-flight rebuild so a burst of merges only writes once). Committing the XML
  on a feature branch is how parallel PRs conflict. Body-only edits do not
  change the feed either way.
- **NEVER quote Eric's prompts or messages.** No blockquoted user turns, no
  `Eric said "…"`, no `**Eric: "…"**` headers, and no italicised restatement
  standing in for a quote (`*we own this Toolbox — can't we …*`) — an
  italic paraphrase in his voice is a quote wearing a hat. His side of a
  working session is not material for publication, however good the line is.
  Write the same beat in the narrator's voice instead: *the first fix was
  rejected as a workaround*, *review pushed back on the bespoke protocol*,
  *a course-correction landed after the first pass*. Naming him as the source
  of a decision is fine (`the direction came from Eric`); reproducing his
  words is not. Quoting **code, commits, tool output, error text, file
  comments, and issue/PR prose** is unaffected — those are artifacts, not
  conversation.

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
