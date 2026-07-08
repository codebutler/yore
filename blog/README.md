# blog

Development narratives — one post per substantial piece of work. These are the
story *behind* a change: the goal, the dead ends, the bug that ate a day, what
we'd tell the next person. Not API docs (those live in `docs/` and the code),
not commit messages — the human-readable arc.

## Convention

- One file per post: `blog/YYYY-MM-DD-kebab-title.md`.
- **One post per session.** A post covers a single Claude Code session's work
  (see `.claude/rules/blog-posts.md`), linked via the `session` frontmatter.
- Frontmatter (YAML):
  ```yaml
  ---
  title: "…"
  date: YYYY-MM-DD
  author: …                 # who did the work (e.g. "Claude (Claude Code) with Eric")
  session: https://claude.ai/code/session_…   # the Claude Code session
  pr: https://github.com/codebutler/pc/pull/…  # optional, if it shipped as a PR
  tags: [reverse-engineering, wasm, …]
  summary: >
    One or two sentences for an index / social card.
  ---
  ```
- Write it like a post, not a report: lead with the hook, keep the narrative,
  admit the mistakes, end with what you learned. The `session-blog-post` skill
  drafts one from a session transcript.

## Posts

- [Resurrecting MacinTalk](./2026-07-08-resurrecting-macintalk.md) — bringing
  the real 1994 Mac voices into Butler by emulating the 68k synthesizer.
