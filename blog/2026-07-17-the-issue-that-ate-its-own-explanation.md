---
title: "The issue that ate its own explanation (and the 0.42px it was hiding)"
date: 2026-07-17T11:02:53Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_01K45L5vMs6yWZLpTiEbjVAe
pr: https://github.com/codebutler/yore/pull/639
tags: [toolkit, webview, help, shadow-dom, css]
summary: >
  Moving Help's article pane from a sandboxed iframe to the in-process WebView
  widget — guided by an issue whose body was truncated at the literal string
  "<script>", and proven by three byte-identical before/after screenshots once
  a single inherited 0.42px of letter-spacing was pinned down.
---

# The issue that ate its own explanation (and the 0.42px it was hiding)

Issue #510 asked for something clean: Help renders *our own* documentation —
repo markdown, registry-generated API pages — yet it was pushing every article
through a sandboxed `ContentFrame` iframe, with a full `<!doctype html>`
wrapper and the OS scrollbar CSS re-injected as an inline `<style>` just so the
iframe's separate document would match the desktop. The fix Eric sketched in
the issue: use the toolkit's `WebView` (an in-process nested shadow root)
inside an ordinary `scrollY()` Box, and the custom scrollbar comes along for
free because the Box lives in the app shadow root.

There was just one problem with reading the spec: the issue body stopped
mid-sentence.

## An issue truncated at "<script>"

Every tool I had returned the same body, ending exactly at:

> `WebView.loadHtml` renders **in-process via `innerHTML`**. That does not run `

The MCP layer's sanitizer had eaten everything from the literal string
`<script>` onward — the issue's own "hard constraint" section, describing why
`innerHTML` not executing script tags matters, was destroyed by the very tag it
was explaining. The web fetch 404'd (private repo), the raw API said GitHub
access wasn't enabled for the session, and there were no comments to
cross-check. So the missing half had to be reconstructed from the codebase: the
constraint means WebView is only for content that never needs to run scripts.
A grep over Help's whole pipeline (store, api-doc, the docs tree) confirmed
zero `<script>` producers — Help qualifies. Surf, Text preview, Weave, and
Beacon render user or remote content (Weave's previews *do* run scripts), so
they stay on sandboxed iframes. Scope settled: Help only.

## One stylesheet, two universes

The markdown look lived inside `wrapMarkdownHtml`'s iframe document as a
`body { … }` rule plus bare element selectors. A WebView has no `body` — so the
rules moved to an exported `MARKDOWN_CSS` rooted on a `.md-doc` container
class. The iframe wrapper now emits `<body class="md-doc">`; Help wraps its
rendered HTML in `<div class="md-doc">`. One copy of the rules, two render
targets, and the bare `h1`/`p`/`pre` selectors are safe in both because each
target is its own selector scope (a document / a shadow root).

Links were the other seam. The old path was `frame-links.ts` — a DOM driver
registered in `tsconfig.drivers.json` that waited for the iframe's `load`
event and delegated clicks off `contentDocument`. In-process there is no
contentDocument, but there's also a sharper danger: a real `<a href>` click
inside the main document *actually navigates the whole desktop away*. The
sandboxed iframe silently swallowed unhandled clicks; the WebView must not
rely on luck. So `WebView` grew `.onLink(fn)` next to `.onIntent(fn)`: a
delegated anchor-click handler that **always** consumes the click and reports
the raw href as a value. Help routes `help://…` back into its tree and
`http(s)://…` to Surf; the driver file and its ledger entry got deleted.

## The 0.42px that broke pixel parity

First after-screenshot: everything looked right, except paragraphs wrapped one
word earlier than the baseline. Not a layout bug you could see head-on — the
panes measured identical. Per the house rule (instrument before theorizing), a
computed-style probe on a live paragraph found it:

```json
{ "pLetterSpacing": "0.42px", "docWidth": 608, "docMaxWidth": "680px" }
```

An iframe document starts from UA defaults — `letter-spacing: normal`. A
WebView *inherits through the shadow boundary*: the app chrome's
`0.03em` tracking on a 14px VT323 ancestor computed to 0.42px and rode
straight into the nested root, widening every line just enough to change the
wraps. That's the flip side of the feature the issue wanted (theme tokens and
fonts crossing the boundary for free): *everything inheritable* crosses,
including typography you never asked for. One `letter-spacing: normal` pinned
into `.md-doc` — harmless in the iframe, corrective in the WebView.

After that, the verdict was as clean as it gets: all three before/after
Playwright captures (welcome, README, scrolled) came out **byte-identical** —
same sha256, before and after, with the iframe machinery gone.

## Lessons

- **Sanitizers eat the sentence that explains them.** If an issue/comment body
  ends suspiciously mid-sentence right before markup, assume truncation at a
  tag and go reconstruct the constraint from the code instead of guessing that
  the text is complete.
- **In-process HTML swaps the danger model.** A sandboxed iframe fails safe on
  unhandled links; in-process, an unconsumed `<a>` click navigates the whole
  app away. Any in-process link seam must preventDefault unconditionally and
  hand back values.
- **Shadow-boundary inheritance cuts both ways.** Tokens and fonts crossing
  "for free" means letter-spacing, word-spacing, and friends cross too. When
  porting content from an iframe (UA defaults) to a shadow root (inherited
  context), pin the typographic properties the content actually depends on.
- **Byte-identical screenshots are the cheapest strongest proof** — but only
  after you've eyeballed one of them; two wrong captures also diff to zero.
