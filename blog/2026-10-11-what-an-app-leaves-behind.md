---
title: "What an app leaves behind"
date: 2026-10-11T18:52:13Z
author: "Codex with Eric"
tags: [app-model, cleanup, toolkit, catalogs]
summary: >
  Removing three desktop apps exposed the places where an app can survive its
  registry entry: starter files, generated controls, file metadata, and docs.
---

Deleting an app directory is the easy part. The desktop builds its menus from a
registry, so removing a manifest entry makes an app disappear from the launcher.
But that registry is only one of several paths by which an app can remain
visible, load code, or leave broken content behind.

The first pass found an emulator packaged with one app, a help page, an icon,
a dedicated browser check, and a tip. A second app owned a handheld control
that had become a public toolkit widget. Removing the app while keeping the
widget would have left its buttons and designer entry available in made
programs. The scope widened to include that widget, its paint recipes, Wren
declarations, generated bindings, tests, and help index. The generated files
were rebuilt from their source declarations rather than edited by hand.

The third app revealed a different route back into the desktop. It seeded a
sample movie into every new profile from a static manifest. Removing the
launcher would still have left a starter file whose intended opener was gone.
The seed and its raw asset route went away with the app. The general Movies
folder and video records stayed: files imported by users are their data, even
when the program that once opened them is retired. New imported videos no
longer claim a creator that does not exist.

One early browser check was misleading. Port 8000 already belonged to a
server for another checkout, and its registry still held the retired IDs. A
server on a new port made the revision under test explicit. The browser-loaded
registry then contained none of the three IDs, and the generated designer
catalog contained no handheld control. That was a useful reminder that a
successful page load does not prove which checkout served it.

The full test suite also made attribution difficult. Its large parallel run
reported native desktop failures, including shared runtime state errors. The
native catalog test that failed there passed when run alone, as did the tests
for the affected startup defaults, designer metadata, media widget, and paint
recipes. Lint, formatting, and typecheck passed. The broad suite result is
still a caveat, not evidence that every path is healthy.

For future removals, the practical checklist is wider than the app table:
look for seeded content, type ownership, creator metadata, generated API
surfaces, tests that launch the app, and user-facing prose. Verify the result
against a server started from the checkout being changed. Preserve user files
when removing bundled examples.
