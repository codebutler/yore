---
name: session-blog-post
description: Turn the current Claude Code session into a development blog post under blog/. Use when wrapping up a substantial piece of work, when the user asks to "write a blog post", "blog this", "write up what we did", or per the one-post-per-session rule (.claude/rules/blog-posts.md). Produces one narrative markdown file with frontmatter (title, date, session link, PR, tags, summary).
---

# Session → blog post

Write the story *behind* the work, not a changelog. A good post makes a reader
who wasn't here understand what the problem was, why it was hard, what went
wrong, and what you'd tell the next person. One post per session.

## When to use

- Wrapping up substantial work (a feature, a hard bug, an investigation) — the
  one-post-per-session rule (`.claude/rules/blog-posts.md`) says to write one.
- The user says "blog this" / "write it up" / "write a blog post".

Skip for trivial sessions (a one-line fix, a question answered). If the work
doesn't have a story, don't manufacture one — tell the user and stop.

## Steps

1. **Gather the arc from the actual session.** Reconstruct what happened from
   this conversation — don't invent. Pull out:
   - The goal (what were we trying to do, and why did it matter?).
   - The obstacles: the wrong theories, the bug that ate hours, the thing that
     turned out to be harder than expected. **These are the post.** A post with
     no struggle is a press release.
   - The turning points: the specific realization or discovery that unblocked
     things. Name the real detail (the offset, the flag, the misread API).
   - The result, and honest caveats.
   - 2–4 lessons a peer could actually reuse.
   If the repo has a research/design doc from the work, mine it for specifics
   (exact names, numbers, addresses) — precision is what makes these posts good.

2. **Draft to `blog/YYYY-MM-DD-kebab-title.md`** with the frontmatter from
   `blog/README.md`. Set `date:` to a **full UTC timestamp**
   (`YYYY-MM-DDTHH:mm:ssZ`, e.g. from `date -u +%Y-%m-%dT%H:%M:%SZ`) — not
   date-only — so same-day posts sort in real chronological order. Set
   `session:` to the current Claude Code / Cursor session URL. Add `pr:` if
   the work shipped as a PR.

3. **Write it like a post.** Voice guidance:
   - Lead with a hook — the stakes or the surprise, not "In this session we…".
   - Narrative order (what we tried → what broke → what worked), not a bullet
     dump. Prose, with headers for the acts.
   - Be concrete and technical. Real names, real numbers. Show one short code
     block / snippet / phoneme string when it earns its place.
   - Admit the mistakes plainly — the self-inflicted bugs are the most useful
     and most human part.
   - End with the transferable lessons, then a small human beat if it fits.
   - Length: match the work. A hard multi-day investigation is ~1500–2500
     words; a neat single-bug fix is ~500–800. Don't pad.

4. **Add media — show, don't just tell.** A post about UI wants a screenshot; a
   post about audio wants a clip; a post about data wants a chart. Gather from
   *any* source, not just this session's transcript:
   - screenshots the PR uploaded to R2 via `scripts/screenshot-upload.sh` (the
     `https://pub-<hash>.r2.dev/<key>` URLs in the PR body);
   - files the user shared or you produced during the session (Playwright
     captures, generated figures, rendered output);
   - images the user pasted into the conversation;
   - **freshly generated** assets — render a chart, plot a waveform, capture a
     new screenshot, export an audio/video clip *for the post*. This is
     encouraged; the best illustration often doesn't exist yet.

   Store as committed files under `blog/assets/<post-slug>/` and reference with
   relative paths; embed per `blog/README.md` (images with real alt text; audio
   as a link **plus** an `<audio controls>` element — GitHub strips the tag, so
   the link is the fallback). Keep media reasonably small.

5. **Keep secrets out.** No tokens or private data in the post or its assets.
   Link to where large assets live.

6. **Do not touch `blog/README.md`.** There is no Posts list to update — it was
   removed because it caused constant merge conflicts. Just leave the new post
   file in `blog/`.

7. **Regenerate the blog Atom feed.** Run `bun run build:blog-feed`
   and commit `blog/feed.xml` with the post (metadata + `<content src>`
   pointing at the markdown — Beacon's built-in "Development Blog"
   subscription reads it; CI's `check:blog-feed` gate requires the XML).
   Do not hand-edit the XML. Body-only edits do not change the feed.

8. **Show the user the draft** (send the file / summarize) before treating it as
   done — a blog post is outward-facing; let them steer tone before it ships.

## Reference

`blog/2026-07-08-resurrecting-macintalk.md` is the worked example this skill was
written from: goal → resource forks → the async wall → heap-dump disassembly →
two self-inflicted bugs → first audio → shipping. Read it to calibrate depth and
voice.
