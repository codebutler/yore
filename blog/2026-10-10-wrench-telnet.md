---
title: "Ten doors into the text internet"
date: 2026-10-10T23:55:00Z
author: Codex with Eric
tags: [wrench, wren, networking, telnet]
summary: >
  A Wrench telnet example connects the existing terminal control to real public
  servers. Its Connect dialog also uncovered a callback ownership bug in Wrench.
---

A terminal window can look finished while doing almost nothing. For this
example, the useful milestone was typing `help` into Telehack and seeing the
remote server answer.

The new Telnet example lives entirely in a Wrench project: two forms, a small
protocol module, and a `Favorite` record. The Connect form's `favoriteStore`
component supplies all ten entries through Wrench's built-in Default Data
editor, so destinations can be edited as record fields rather than Wren code. The main form uses TerminalSurface and
Socket. The Connect form lists ten destinations and lets the user edit the host
and port before dialing.

![The Connect form with ten favorites, a description, host and port fields, and Connect and Cancel buttons.](assets/wrench-telnet/connect.png)

## Checking the doors

Old telnet lists are good leads, but poor evidence of availability. We checked
published connection information and then made short TCP connections to the
candidates. Ten returned bytes: Telehack, Star Wars, NetHack, Aardwolf,
Discworld, FICS, BatMUD, Alter Aeon, MTrek, and Dock Sud BBS. The BOFH excuse
server refused its connection and did not make the list.

Those checks establish a greeting on October 10, 2026, not permanent uptime or
a completed game. The project includes a source list and the exact host/port
pairs. Browser connections use Yore's configured Internet relay, which can have
different reachability from the machine that performed the probes.

## Strings are not always text

Telnet mixes display bytes with protocol commands introduced by byte 255. TCP
can split those commands anywhere, so the parser keeps its state across
receives. It handles echo, binary transmission, suppress-go-ahead, terminal type,
and window size, and refuses unsupported extensions such as compression.

One test caught an unexpected trap: using Wren string replacement on a string
containing a raw `0xff` did not preserve that byte. The encoder now walks bytes
explicitly. Tests cover every split point in a negotiation sequence, literal
IAC bytes, escaped window dimensions, repeated negotiations, and newlines.
Servers without remote echo get basic local line editing, including Backspace
and Ctrl-C.

## The greeting that went missing

The first browser connection reported success but displayed no greeting. A
separate connection through the public Socket API received Telehack's real
negotiation and banner, which narrowed the problem to callback delivery.

Closing a modal form left Wrench's current callback owner pointing at that
closed form. Event subscriptions also lacked the ownership adoption that
ordinary callback arguments already performed. The client's receive blocks
could consequently be discarded as callbacks for an unloaded dialog.

The fix is in the shared runtime and binding dispatcher. Closing a modal restores
its caller, and subscribing an event records its callback owner. Nothing in
those layers recognizes Telnet. A binding regression test checks adoption before
event delivery; the real browser session verified the dialog-to-connection path
and a typed Telehack command.

The lesson is practical: distinguish a successful socket connection from a
working client, preserve bytes before interpreting text, and test a callback's
lifetime across the dialogs that create it.

The favorites also exposed a workflow mismatch: Store default data opened in a
modal, even though it is part of the project. It now opens in a regular document
tab beside form designers and code. Valid edits update the project immediately;
the grid follows Undo and Record schema changes, and reopening the same Store
focuses its existing tab. The tab uses the normal split, move, and restore paths.

A later report caught a gap in that first visual check: the browser had window
effects disabled. With `CanvasDrawElement` enabled, the Connect sheet really was
invisible. The sheet trace showed six blank 1×1 captures. The compositor's one
size check ran while the form was still hidden; after the form appeared, its
controls laid out at 552×511 but the canvas host never adopted that size.

The compositor now observes the window's own layout for dimensions that the
host has not yet received. Once those dimensions arrive, it sizes the host and
its bitmap; explicit sizes remain authoritative. The observation ends with the
host's disposal. The same reproduction now shows the full sheet, accepts
favorite selection, and survives Cancel and reopening with effects enabled.
Geometry and sheet traces remain available behind `yore.canvas.hostDebug` and
`yore.sheets.debug` for future reports.

The Connect sheet also kept its own titlebar: Wrench passes a prebuilt Form,
while the sheet-chrome rules had only run for windows constructed by the mount
service. Sheet preparation now applies to both paths before mounting, removing
the semantic titlebar and preserving the content. A regression test checks both
paths and confirms the parent keeps its titlebar. ListView's focus outline is
now solid, matching the favorites list's intended treatment.

The example declares types for event arguments, fields, and method results,
while letting initializers and collection types infer locals and loop variables.
Explicit local types remain for dialog results, nullable connection state, and
empty collections where the initializer does not supply the intended type. Named map
shapes describe dialog destinations and the protocol/input results. Every code
unit passes Wrench's Strict checker; a regression test preserves that result.
The protocol tests also enable runtime annotation checks, and the browser run
connected to Telehack with Wrench's runtime type checking turned on.
