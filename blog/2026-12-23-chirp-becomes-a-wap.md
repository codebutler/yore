---
title: "Chirp becomes a Wrench app, and Wrench stops freezing on it"
date: 2026-12-23T20:00:00Z
author: "Claude (Claude Code) with Eric"
session: "Paseo workspace 25nhaapq"
tags: [wrench, chirp, nostr, wren, performance, layout]
summary: >
  Chirp is a list of cards, and a card is where Wrench was weakest: a control
  made of controls, repeated, as tall as its text. Porting it meant fixing
  how lists hug, how menus fill in late, how an omitted argument crosses the
  wire, and a 64-entry cache that made the IDE stop responding.
---

Chirp is the desktop's Nostr client: a home feed, the public network,
mentions, private messages, search, profiles, threads and lists. Almost all
of it is one thing drawn many times. A note has a face, a name, some text of
any length, perhaps a quoted note or a picture, and a row of buttons. Every
feed is a column of them.

The apps ported to Wrench before it (Mail, Beacon, Calendar) had rows of a
fixed shape. Chirp's rows are as tall as what people wrote.

![Native Chirp: the home feed, a profile and the user's own page](assets/chirp-becomes-a-wap/before.png)

![Chirp as a Wrench app: the same three views](assets/chirp-becomes-a-wap/after.png)

(The two profiles hold different notes. The first is native, the second is
the `.wap`.)

## A service, then a form

As with Calendar, the machinery left the app first. Relays, the note store,
follows, mutes, lists and bookmarks are now `net/microblog`, a public module
with the same API in TypeScript and Wren. `Microblog.open()` answers a reader:
`feed("home")`, `counts(ids)`, `react(id, "+")`, and one `onChange`.

The app is four windows and four UserControls. `PostCard` is one note.
`FeedList` is a Repeater of `PostCard`s with something to say when it is
empty. A feed is then one row in the designer: `feed` ← `desk.value.feed("home")`.
Each note's row object is kept while its feed is read again, and only its
cells change, so a like arriving redraws one number.

## An argument that was not there

Posting failed the first time with an IndexedDB complaint about a missing
key. `post(text)` and `post(text, media)` are one TypeScript function with an
optional second parameter. The binding layer drops null fields from a record
before calling it, through a helper that did this:

```ts
for (const [k, v] of Object.entries(record ?? {})) if (v != null) out[k] = v;
```

Given no record at all, it returned `{}`. The microblog saw a picture with no
hash and tried to store it. Every optional value parameter in the bindings
had this bug. Nobody had hit it because most callees read an empty record as
no options. The helper now returns `undefined` for a record that was left out.

## The menu that filled itself too late

**Add to List** has a submenu of the user's lists, checked where the person is
already on one. In the running app it opened nothing. Fixed once, it opened
an empty menu.

There were two reasons. The window builds its popups before its Load handler
runs, and Load is where a program gives a command its submenu. The popup's
row had been made from a command that had none. Then, a script that fills a
menu in `onOpen` runs on its own thread, so its items arrive a moment after
the menu is on screen. A command's menu row now shows whatever submenu the
command has now, and follows it as it changes.

## Lists that hug

A quoted note is a one-item list inside a card. Set to Hug, it stayed at the
height it was drawn with in the designer. Lists had always been treated as
things that scroll in a fixed box, and the source generator gave them a fixed
height whatever the row said. A list with a row template now hugs its rows.

The accent bar down the side of a new mention had the opposite trouble: it was
set to Fill inside a row that hugs, and came out zero pixels tall. Fill inside
Hug becomes Hug, which is Figma's rule, and an empty box hugs nothing. But
that rule is about the direction a row flows in. Across it, there is a
height to fill: the tallest thing beside it. That is what Fill now means
there.

## Not Responding

Opening the finished project in Wrench froze the desktop, and Wrench came up
as Not Responding.

The profile pointed at the language service, analyzing source text over and
over. It keeps analyses in a cache, and the cache held 64 entries: "the files
open in an editor, a few edits deep", said the comment. That was true when a
unit was a file. Since data binding arrived, every bound row in the
Properties window is a unit too, usually a line long. Chirp has hundreds.
Each query walks all of them in order, and a first-in-first-out cache smaller
than the walk misses every single time.

The cache is now bounded by how much source it covers, two million
characters, and drops what was read longest ago. A strict check of the whole
project went from about 11 seconds to 1.5.

Wrench then reported three problems, all wrong: "List(of String or Run) where
the row takes String". A note's text is a list of plain strings and links, and
`Text.text` has always taken one. The check asked the Properties row, which
is a text field and so said String. It now asks the setter too.

## Testing a card in a list

A test names a control as `form["ok"]`, or `form["taskList[1].doneBox"]` for one
in a row. A note's text is inside a UserControl, in a row, in a list, in
another UserControl. There was no name for that. Names are paths now:

```wren
form["networkFeed.posts[0].card.bodyText"].text
```

`form.app.window("Compose")` reaches a window the program opened itself, and
`FakeNet.microblog.posted` lists what the user has written, so that Grace can
like it.

## Worth keeping

- **A cache smaller than the loop that reads it is not a small cache. It is no
  cache.** Bound it by what costs memory, not by a count that was right for a
  different kind of entry.
- **"Left out" and "empty" are different values.** A helper that turns one
  into the other will be right for almost every caller.
- **Look at the finished project in the tool that made it.** The app ran
  perfectly while the IDE could not open it.
