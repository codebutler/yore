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
  date: YYYY-MM-DDTHH:mm:ssZ   # full UTC instant — same-day posts sort by time
  author: …                 # who did the work (e.g. "Claude (Claude Code) with Eric")
  session: https://claude.ai/code/session_…   # the Claude Code session
  pr: https://github.com/codebutler/yore/pull/…  # optional, if it shipped as a PR
  tags: [reverse-engineering, wasm, …]
  summary: >
    One or two sentences for an index / social card.
  ---
  ```
  The filename still uses the calendar day (`blog/YYYY-MM-DD-kebab-title.md`).
  The frontmatter `date` must be a **full UTC timestamp** so the Blog app can
  order posts written on the same day. Date-only values still parse (as
  midnight UTC) but new posts should always include the time — use
  `date -u +%Y-%m-%dT%H:%M:%SZ` (or the equivalent) when drafting.
- Write it like a post, not a report: lead with the hook, keep the narrative,
  admit the mistakes, end with what you learned. The `session-blog-post` skill
  drafts one from a session transcript.

## Media (images + audio + video)

Show the work, don't just describe it — a screenshot, a chart, a waveform, an
actual audio clip. Media makes these posts.

- **Store as committed files** under `blog/assets/<post-slug>/` (mirror the post
  filename without the date is fine, or use the full slug). Group by kind if
  there's a lot: `assets/<slug>/audio/…`. Reference with **relative paths**.
  This matches the repo's existing binary-asset convention (`.screenshots/`),
  keeps the markdown readable, and lets a reviewer see the media in the PR.
  Binaries in history are fine — keep them reasonably small (downsize giant
  PNGs; short audio clips, not whole sessions).
  - *Exception:* a tiny inline diagram may be an inline `<svg>` or a
    `data:image/…;base64,…` URI when a separate file would be overkill. Don't
    do this for photos/screenshots/audio — those are files.
- **Images:** `![alt text](./assets/<slug>/foo.png)`. Always write real alt text.
- **Audio:** link it (`[Zarvox](./assets/<slug>/audio/zarvox.wav)` — clickable
  everywhere, incl. GitHub's markdown view) **and** add an
  `<audio controls src="…"></audio>` element for renderers that allow inline
  HTML (a static-site build). GitHub's own markdown sanitizer strips `<audio>`,
  so the plain link is the reliable fallback — include both.
- **Video:** same idea — a relative link plus an optional `<video controls>`.

Media can come from **anywhere**, not just this session's transcript or a PR's
committed screenshots:
- screenshots the PR committed under `.screenshots/<branch>/` (copy or reference);
- files the user shared or the assistant produced during the session
  (Playwright captures, generated charts/diagrams, rendered output);
- images the user pasted into the conversation;
- **freshly generated** assets — render a chart, plot a waveform, capture a new
  screenshot, export a clip specifically for the post. The waveform figure and
  the WAV clips in the MacinTalk post were generated for it, not pulled from
  history.

Keep secret media (tokens, private data) out — link to where it lives.

## Posts

Browse `blog/*.md` directly — there is no hand-curated list here. (An earlier
version of this file maintained one, but it constantly conflicted across
parallel branches/PRs, so it was removed. Do not re-add one.)

The blog ships in-desktop as an Atom 1.0 feed (`blog/feed.xml`) that **Beacon**
reads as its built-in "Development Blog" subscription (the standalone Blog
app was merged into Beacon). The XML is metadata only — title, date, author,
tags, summary — and each entry points at its markdown file with
`<content type="text/markdown" src="…"/>` (RFC 4287 §4.1.3.2). Beacon fetches
that file and renders it. Do **not** regenerate or commit `blog/feed.xml` in
a PR — a `rebuild-catalogs` job on `main` rebuilds the Atom catalog after
merge (one concurrent job; a newer main push cancels an in-flight rebuild).
Editing a post's body alone does not change the feed. Local inspection:

```sh
bun run build:blog-feed
```

Do not `git add` the XML on a feature branch.
