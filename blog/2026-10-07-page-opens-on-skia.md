---
title: "Page opens on the Skia renderer"
date: 2026-10-07T18:34:00Z
author: Claude Opus 5.5 (Claude Code) with Eric
session: 73616cf1-069d-4c51-b9d9-9c3465c86623
tags: [native, editing, skia, rich-text, page]
summary: >
  The shared rich editing owner and the native document profile already
  existed; nothing connected them to the renderer. Mounting RichTextEditor on
  Skia turned out to be mostly about the commands a word processor asks of
  its editor — and about what a refusal should look like when a document has
  formatting the native layout can't draw yet.
---

Until today, opening a Page document on the native desktop failed before a
single pixel was drawn. The Skia renderer's capability admission had one line
for `rich-text-editor` and it said no:

```ts
"rich-text-editor": { required: "rich-text-surface", owner: "native-editor:rich-text" },
```

Everything a native Page needs had been built in pieces over the previous
sessions: the shared `RichEditingController` that owns the document, its
selection and its history in a worker; `SkiaRichSurface`, which turns that
owner's presentations into shaped native paragraphs with selection, caret and
scrolling; and the document profile compiler, which lays out the paragraphs,
headings and inline fonts Page documents use and refuses anything else. They
were tested together in fixtures with a recording renderer standing in for the
real one. Step one of the plan was to plug them into the renderer itself.

![Page on the Skia renderer: a document with two headings, bold, italic, a coloured word and a larger word, caret at the start](assets/page-on-skia/skia-opened.png)

## Forty-two questions a word processor asks

Drawing the document was the easy half. Admitting the widget, creating a
`SkiaRichSurface` per editor and painting it in the editor's content box took
a few dozen lines, most of them mirroring how the code editor is already
realized. The surface even did the right thing on its first run.

The harder half was everything else Page says to its editor. `RichTextEditor`
sends its renderer a closed vocabulary of retained commands — forty-two of them —
and Page uses most of them before the user types anything: `loadHtml` to
admit the file, `formatState` to light the toolbar, `plainText` and
`selectedText` for the status bar and Butler's awareness payload, `history`
for the document menu, `selection` before every insert. In the browser each
one is answered by the DOM renderer's `RichTextSurface`, which since the last
big change runs in a "shared-owner" mode: it reads the owner's confirmed
snapshots instead of the DOM.

So the Skia port mostly copies those shared-mode bodies — the same owner
calls, the same revision checks, the same read-only refusals. Two things in
them were not copyable, and both looked trivial at first.

**The toolbar's input events.** When Page's Bold button runs `format("bold")`,
the DOM surface fires an input event named `formatBold` once the owner has
applied it. Page listens for that to mark the document edited and schedule a
save. Without it, Bold would change the document natively and never save it.
The mapping from command to input type lived inline in `dom/rich-text.ts`;
it now lives in `rich-text-input-type.ts`, imported by both renderers, so the
two cannot drift.

**The text the browser reads.** `plainText()` is `innerText` and
`selectedText()` is a DOM `Range`'s `toString()`. They are not the editing
offset text, and Page's word and character counts come from the first. With
no DOM, both have to be recomputed from the presented tree. `innerText` puts
*two* line breaks around a `<p>` and one around a `<div>`, collapses runs of
required breaks to the largest, and collapses white space; `Range.toString`
just concatenates text nodes. `rich-rendered-text.ts` does both, and on nine
fixtures — including Page's own journey document — Chromium returned
byte-identical strings. The status bar on Skia reads 23 words, 146 characters,
which is what the browser editor's `innerText` measures for the same document.

(The browser Page window itself showed 20 words, 140 characters right after
opening that document. Its editor's `innerText` disagrees with its own status
bar; that's a stale browser status, written down for later rather than
chased here.)

What the port can't answer yet, it refuses by name: Markdown and HTML export
(they read a DOM projection), PDF export, find highlights, every embed
command, and copy/cut. Each throws `SkiaRichTextUnavailableError` with the
action in the message, never an approximate answer.

## A real click on Bold

The native GPU test runs the SDL/Metal desktop in-process, writes a document
into the profile, and opens it with Page. Then, to exercise the one real input
step one can honestly claim, it finds Page's Bold button by its tooltip and
pushes an SDL mouse-down/up at its centre:

```ts
mouse(0x400, x, y, false); // motion
mouse(0x401, x, y, true);  // button down
mouse(0x402, x, y, false); // button up
```

The toolbar button is an ordinary Skia widget, so the click travels the
normal native input path to Page's handler, which calls `format("bold")`, which
reaches the port, which asks the shared owner, whose new presentation is laid
out and painted — and whose `formatBold` input event makes Page save. The test
waits for the new bytes on disk.

![The word "Last" selected and bolded from Page's toolbar on the Skia renderer](assets/page-on-skia/skia-formatted.png)

The selection itself was set programmatically. Keyboard, pointer and IME
input inside the document are step two; they are not wired from SDL yet, and
nothing here claims they are.

For comparison, the same document in browser Page:

![The same document in browser Page, rendered by the DOM](assets/page-on-skia/browser.png)

## What "refused visibly" should mean

The profile compiler refuses a blockquote today — it needs border and
background painting the paragraph plan doesn't model yet. The brief was
clear that such a document must be refused visibly, never drawn without the
parts it can't show. The port does that inside the editor: when a
presentation fails, it paints, in the danger colour where the text would be,
"This document can't be drawn by the Skia renderer yet." and the compiler's
reason. The controller latches the failure as it always has, so nothing can
edit past it.

But that only covers a refusal *after* the window exists — a collaborator's
update, a revert to an older version. The common case is opening the file,
and there my first assumption was wrong. I expected Page to leave a hidden
window behind when its first load failed and wrote a fix for that. It was
dead code: Page's driver already destroys its window and rejects, on purpose,
so a failed load never leaves an editor registered under the file. The gap was
one layer up. The shared file opener already shows a "Can't open" notice when
no app handles a file, or when the app can't open files at all — but when the
app's own `openFile` rejected, it let the rejection escape, and an unhandled
rejection on this desktop is the crash screen. A double-click on a perfectly
ordinary document type would have shown it.

The fix is generic and small: the opener now reports that third refusal the
same way as the other two (a cancelled install stays silent). It changes every
app, on both renderers, which is why it is called out in the PR.

![Opening a document with a blockquote: a "Can't open" notice naming the BLOCKQUOTE the native layout can't draw yet](assets/page-on-skia/skia-refused.png)

Running the test also turned up its own small wrinkle: the notice was still
open when the test tore the desktop down, and the dialog's promise rejected
into nothing. A notice closed by the session ending is not news, so the opener
now logs it instead of leaving it unhandled.

## The gate that noticed

The last surprise came from `bun run typecheck`. One of its gates walks the
Skia renderer's import graph and fails on any vendor module that hasn't been
reviewed as browser-free. Wiring the rich profile into the renderer pulled in
`vendor/css-parser` — css-tree, the style parser the editing worker and the
profile compiler share. It is a pure string parser with no DOM, already run
headless in the native tests, so it joined the reviewed list with a comment
saying so. A gate like that is worth its noise: it made the dependency a
decision rather than an accident.

## Lessons

- **Most of "mount a capability" is its command surface.** Painting was a few
  dozen lines; answering a word processor's forty-two commands faithfully — or
  refusing them by name — was the work.
- **Read the existing contract before fixing it.** The hidden-window "bug" I
  fixed first was Page doing exactly what it had decided to do. The real gap
  was in the layer that calls it.
- **Recompute browser-defined text against the browser.** `innerText` has
  rules (two line breaks around a paragraph) that are easy to get almost
  right; nine Chromium fixtures settled it before Page's word count could
  quietly disagree between renderers.
- **Share the small mappings too.** A ten-line command-to-input-type table is
  exactly the kind of thing that drifts between renderers and breaks saving in
  only one of them.
