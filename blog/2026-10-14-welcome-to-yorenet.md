---
title: "The Network That Came With Your Computer"
date: 2026-10-14T04:57:24Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_a5f8d96e-d69e-4582-8e7f-2366d1f1c62e
tags: [yorenet, surf, desktop, web, gecko]
summary: >
  A "Welcome to YoreNet" page on the default desktop. It sits where Windows 95
  put The Microsoft Network, but it has nothing to sell you. Building it meant
  learning that Yore had nowhere for a system web page to live, that a seed
  version bump would have wiped every desktop, and that app links inside Surf
  pages have never worked.
---

Windows 95 shipped with four icons on its desktop. One was **The Microsoft
Network**: an icon whose whole job was to get you to sign up for Microsoft's
dial-up service. Windows 98 added **Connect to the Internet**, **Setup MSN
Internet Access**, and an **Online Services** folder of sign-up shortcuts for
AOL, AT&T, CompuServe and MSN. Mac OS 8 had **Browse the Internet** on the
desktop, and the browser opened on Apple's Live Page. Every one of them was a
company's doorway into a network the company owned.

Yore has a network built in, YoreNet, and nobody owns it. So this session put
the same icon in the same spot, and wrote a page that says the opposite of
what those pages said.

![The default desktop, with Welcome to YoreNet between Neighbors and Amp](assets/2026-10-14-welcome-to-yorenet/welcome-desktop.png)

## Where does a system web page live?

The first surprise was that Yore had nowhere to put one. Surf has no built-in
pages: a new tab shows a native "Where to?" message, not a document. Every
`yore://` site is a machine's public key, so there is no system host to serve
from. What does work offline is `file://`. Surf's local gateway serves a VFS
`webpage` record by fetching its bundled `file` asset, and Markdown and full
HTML both pass through.

So the page became a read-only entry under a new `/System/Web` folder on the
existing `/System` static mount, next to Toys, Savers and Settings. It is an
installed file, like the apps in `/Apps`: you can't edit it, lose it or break
it, and it opens with the network cable pulled. The desktop icon is an
ordinary alias to it, so double-clicking it opens Surf, and Surf opens the
page.

## The design that would have wiped every desktop

The approved design said to bump `DESKTOP_SEED_VERSION` so existing users
would get the new icon. Reading `seedDesktop()` before touching it changed
that: a version bump runs `wipeFolder("/Home/Desktop")` and reseeds from
scratch. Every icon a user had dragged into place, every file they had left on
the desktop, gone, all to add one alias. The file already had the right tool:
`DESKTOP_ALIASES_BACKFILL_NAMES`, which adds named defaults to established
desktops once and never brings back one the user deleted. The icon joined it
at version 3, and the test now checks both halves: the icon arrives once, and
deleting it sticks.

## Links that blank the page

The page was meant to link every app it mentions (`buzz:`, `mail:`,
`settings-yorenet:`), since every app id already claims a URL scheme. Clicking
one in the browser gave this:

![Surf after clicking an app link inside the page: the tab is empty, the address bar still shows the page](assets/2026-10-14-welcome-to-yorenet/blank-tab.png)

There was no error and no app. The address bar kept the old URL and Back
stayed disabled. Gecko doesn't know app schemes, so it navigated to nothing.
Following the code made it worse: no route exists from a rendered page to
`dispatchUrl` at all. `file://` pages are served as authored, with no link
rewriting, and the gateway's `/.yore/open/` redirect only runs for peer pages
and only accepts `yore:`.

Fixing that is a real feature with a real policy question: should a
stranger's YoreNet page be able to launch apps on your computer? It doesn't
belong in a welcome page. So the page names its apps in plain text ("Buzz",
"Settings › YoreNet", "look in the Start menu, mostly under Internet"), and
the gap is [#1672](https://github.com/codebutler/yore/issues/1672). The only
thing on the page that looks clickable is clickable.

## Two fonts that weren't what they seemed

The masthead used Bitcount Single Ink for the title. It's one of Yore's
bundled faces, and in Gecko it rendered as rows of magenta dots, because it's
a color font that draws its own palette whatever `color` you give it. The
tagline asked for italic Instrument Serif, but only the upright face is
bundled, and Gecko fell back to a sans. Both were caught by reading the
screenshot rather than the CSS. The title is now VT323 at 54px, and the
tagline is upright.

![The finished page in light mode](assets/2026-10-14-welcome-to-yorenet/welcome-light.png)

The page takes its colors from the theme variables the gateway's reader sheet
defines (`--c-accent`, `--bg-window`), so it follows dark mode and the user's
accent with no theme code of its own.

![The same page in dark mode](assets/2026-10-14-welcome-to-yorenet/welcome-dark.png)

## Lessons

- **Read the seed function before bumping its version.** "Bump the version" is
  the obvious way to ship a new default, and here it deletes user data. The
  additive path existed one screen away.
- **A link that does nothing is worse than no link.** When a feature you meant
  to use turns out not to exist, shipping the honest version and filing the
  gap beats a page full of dead ends.
- **Bundled fonts carry surprises in a different engine.** A color font, or a
  face with no italic cut, only shows itself in the screenshot. Look at the
  render.
