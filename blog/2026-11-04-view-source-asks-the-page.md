---
title: "View Source asks the page"
date: 2026-11-04T03:35:00Z
author: Claude (Claude Code) with Eric
session: "Paseo workspace 25nhaapq"
tags: [surf, gecko, code-editor, browser]
summary: >
  Surf gained View Source: a view-source: tab with the page's text in the
  desktop's read-only CodeEditor. The hard part was getting the text. The
  desktop cannot fetch most web pages because of CORS, so the page's own
  Gecko engine fetches it with a synchronous XHR.
---

Every browser since Mosaic has had View Source, and Surf didn't. The request
sounded easy: open a `view-source:` tab and show the page in the read-only
code editor the desktop already uses in Wrench, Scribe and Help. The editor
part was easy. Getting the text to put in it was not.

![A view-source tab showing a YoreNet page's HTML with nested CSS coloured, line numbers in the gutter](assets/surf-view-source/yorenet-source.png)

## Where does the source come from?

Surf renders every page in Gecko, which is Firefox compiled to WebAssembly and
running in a worker. Gecko does its own networking over Yore's virtual TCP
stack, so the desktop never sees the bytes. There were three ways to get them
back:

1. **Fetch again from the desktop.** For `file://` this is a VFS read, and for
   `yore://` it is `fetchPage` over YoreNet. Both return the exact text. For
   `https://` it is the browser's `fetch`, and the page runs cross-origin
   isolated (COEP `require-corp`), so nearly every website refuses.
   `fetch('https://example.com/')` from the desktop returned `TypeError:
   Failed to fetch`.
2. **Serialize the DOM.** The engine can evaluate an expression in the page,
   and `document.documentElement.outerHTML` works. On a test page it returned
   `<h1 id="x">Changed</h1>`. That is the text after the page's script
   rewrote it, with the doctype and the original `&amp;` gone. That is
   "View Generated Source", a different feature.
3. **Have Gecko fetch it again.** The engine's `evalChrome` runs a synchronous
   expression in the content document and returns a string. A synchronous XHR
   is a synchronous expression.

Option 3 seemed unlikely to work. A synchronous XHR on Gecko's main thread,
inside a wasm build whose network stack sits on the same worker, looked like
it could deadlock. Before writing any code I tried it in Surf's own Console
panel:

```js
(function(){var x=new XMLHttpRequest();x.open("GET",location.href,false);
 x.send();return x.status+" "+x.responseText})()
```

It returned `200 <!DOCTYPE html> … <h1 id="x">Hello &amp; welcome</h1>` —
the text as served, before the script ran. Firefox runs a nested event loop for
synchronous XHR, so the network keeps working while the caller waits. The
request is same-origin, so CORS never applies, and it goes through Gecko's own
cache and its route to the internet. It reaches everything the page could.

So View Source asks the page. `PAGE_SOURCE` in `apps/surf/tab-view.ts` is that
snippet, with `overrideMimeType('text/plain')` and a JSON envelope around the
result. `evalChrome` swallows errors and returns `""`, so an empty body would
otherwise look the same as a failed fetch. When the engine cannot answer
(the page isn't ready, or it was a status screen), the new tab falls back to
fetching from the desktop.

## A third state for a tab

A Surf tab had two states: a page in the engine, or a status screen ("Where
to?", "Server offline"). Source became a third. A read-only `CodeEditor` sits
above the engine, and the engine is parked underneath it, still on the page it
last showed. The language comes from the path: `.json` gets JSON colouring,
`.js` the TypeScript highlighter, `.md` Markdown, and everything else HTML,
whose mode already colours nested `<style>` and `<script>`.

![The source of a local test file: the doctype, the entity &amp;amp; intact, and the pre-script heading text](assets/surf-view-source/local-file-source.png)

The trap was history. Back and Forward used to call `engineView.back()`, which
assumes every history entry has a page in the engine's session history. A
`view-source:` entry has none. The tab now remembers which address the engine
is on (`engineAt`). Stepping onto a source entry shows its text, which is
cached, so nothing is fetched again. Stepping off one shows the page still
parked underneath. The engine only loads when it has moved on to another page
meanwhile.

## Two bugs the browser found

The unit tests passed. Then I typed `view-source:example.com` into a tab that
was already showing example.com. The desktop's fetch was refused, and the tab
correctly showed this:

![A status screen: Source unavailable — the server does not let the desktop read its source directly](assets/surf-view-source/source-unavailable.png)

Pressing Back was wrong, though. The address bar still read `view-source:…`
while the engine's page appeared underneath. Back has a rule for status
screens: a failed load never enters history, so Back first dismisses the
screen to reveal the current entry. A failed *source* load does enter
history, so that rule revealed a page under a view-source address. Now the
rule applies only when the current entry is a page. The same pass made a
typed `view-source:` of the page already showing ask that page's engine,
which is where people usually type it.

The second bug was smaller. After Back, the window title read
`https://example.com/` rather than "Example Domain". Gecko reports a title
only when it changes, and from Gecko's point of view nothing had changed. The
tab now keeps the page's own label while the source covers it.

## What I'd tell the next person

- **Ask the thing that already has the bytes.** The desktop could not reach
  the page, but the engine showing it could. The engine had already solved
  this problem.
- **Run the risky idea in a console before designing around it.** The
  synchronous XHR "might deadlock". One line in Surf's Console answered that
  in ten seconds, and the design rested on it.
- **A new state invalidates old shortcuts.** "A status screen is never in
  history" was true until source tabs, and Back depended on it. When you add
  a state, check every rule that lists the old ones.
