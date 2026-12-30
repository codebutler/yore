---
title: "The guestbook that posted nowhere"
date: 2026-05-28T21:21:01Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_01DpYFmfRsrsN1EkHkzcRE77
pr: https://github.com/codebutler/yore/pull/49
tags: [weave, net-web, wren, preview, iframe, storage, design]
summary: >
  Submitting a guestbook entry worked on a served page and did nothing in the
  editor's preview. Fixing it meant deciding what a preview *is* — and giving
  it its own store, its own toggle, and shared code with the real server.
---

Weave is pc's page authoring app, with a live preview panel rendering the page
in an iframe via `srcdoc`. Pages can carry `<?wren ?>` blocks that the *host*
executes before serving — which is how the built-in guestbook works, and why it
can persist entries at all.

In preview, submitting an entry did nothing.

## Preview isn't a rendering, it's an environment

The instinctive framing is that preview should look like the served page. But a
guestbook doesn't just *render* — it **posts**, and a post needs somewhere to
go. An iframe rendered from `srcdoc` has no server behind it, so the form
submitted into a void.

Which forces the actual question: when you submit a form in the editor's
preview, where should the data land? Two answers, both defensible:

- **Production storage** — see real entries, and add real ones while editing.
- **A preview store** — experiment freely without polluting the live guestbook.

The resolution was to make it explicit rather than pick: the editor **toggles
between preview and prod persistence**. Not a hidden default that surprises
someone the first time their test entry appears on the real page.

## Shared code between preview and server

The immediate follow-up was the important architectural one: should the preview
and the server share the rendering code?

Yes — and the alternative is the trap. A preview with its own renderer is a
second implementation of the page semantics, which will drift from the real one
in exactly the ways that matter, and every drift is a bug that only appears
after publish. Preview's job is to be *the same code with a different store*, so
the only difference between preview and production is where the writes go.

That's what makes the toggle safe. Swapping the store is a parameter; swapping
the renderer would be a fork.

## Discoverability, then refresh semantics

Two rounds of feedback after it worked, both about a feature nobody could reach:

**How do I toggle between preview store and prod store?** — the control existed
and was effectively hidden. The fix: make it accessible *and* let it change the
behaviour of the Preview and Store tabs, with a toolbar above the tabs holding
preview-related controls. A mode that changes what several panels mean deserves
a visible home, not a menu item.

**Changing the selection doesn't update the preview.** Switching stores has to
re-render with the new data *and* re-point the forms so they post to the right
place. A mode toggle that leaves stale content on screen is worse than no
toggle — it shows you production data labelled as preview.

That's the general rule for any mode switch: it must invalidate everything
downstream of it, both the display and the wiring.

## What I'd tell the next person

- **"Preview doesn't work" often means preview has no environment, not that it
  renders wrong.** Anything with side effects needs somewhere for the effects to
  go.
- **Make the destination of writes explicit.** Silently writing test data to
  production is a bad surprise; silently discarding it is a confusing one.
- **Share the renderer, swap the store.** A separate preview implementation
  guarantees preview-only and production-only bugs.
- **A mode switch must invalidate everything it governs** — rendered content and
  form targets both. Stale-after-toggle is the failure mode users report as "it
  doesn't work."
