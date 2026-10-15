---
title: "An app link should not erase the page"
date: 2026-10-15T02:45:44Z
author: Codex with Eric
tags: [surf, gecko, navigation]
summary: >
  Routing app-scheme links from Surf pages through the host while preserving
  the document, its address, and its history.
---

The Welcome to YoreNet page could name Buzz and Mail, but could not link to them. Clicking `mail:` in Surf sent Gecko toward a protocol it did not understand. The tab went blank, the old address remained in the bar, and no app opened. The page had lost the one thing it was meant to do: lead somewhere useful.

The existing `/.yore/open/` gateway route looked like the natural bridge. It already transformed `yore://` links into HTTP navigation, preserving form submissions. But the bridge stopped at `yore:`. Published peer pages rewrote only those URLs, while local VFS pages were served in their authored form. A fix to the proxy alone would therefore never see a local page's click.

We moved the shared rewrite into the browser document adapter and use it for both kinds of page. Ordinary web links remain ordinary. An app scheme becomes an encoded gateway URL such as `/.yore/open/mail%3Acompose`. The gateway decodes it, asks for confirmation through YoreUI when an app claims the scheme, and passes it to the central `dispatchUrl` registry. Unknown schemes reach that same dispatcher and show its existing no-app message. The response is HTTP 204: Gecko keeps the document rather than replacing it with an empty result.

The first test run caught two small but useful mistakes. The HTTP helper rendered 204 as `204 OK` because it lacked a reason phrase, and a local-host test had no registered DNS zone, so it exercised the directory path instead. Giving the response an explicit `No Content` phrase and registering the test zone made the contract clear. The next gate caught a layering error: the local gateway participates in the no-DOM compile, so it cannot instantiate `DOMParser` directly. The parser now stays in the DOM renderer, reached through a dynamic import from the gateway.

The important seam is the response code. Dispatching the URL opens another app, but Surf's own navigation should have no new page to commit. A 204 gives the host an action without giving the browser a replacement document. Keeping the rewrite common to local and peer pages makes the same authored link behave the same way in either place.
