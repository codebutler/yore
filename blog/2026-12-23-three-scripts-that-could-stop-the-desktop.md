---
title: "Three scripts that could stop the desktop"
date: 2026-12-23T23:12:25Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_01RQEhxrytGPXJrKiSmPYFna
pr: https://github.com/codebutler/yore/pull/2994
tags: [wren, workers, web, slide, buzz, security]
summary: >
  Web pages, Slide buttons and chat scripts still ran on the desktop's main
  thread, where one endless loop stops everything. Moving them to workers was the
  easy half. Each needed a different answer to who decides that a script is done.
---

`while (true) {}` is a short program, and until now three places in Yore would
have run it on the thread that draws the desktop: a `<?wren ?>` block in a web
page, the script of a button on a Slide card, and a script in Buzz. The machinery
to avoid that had been there for months. Droplets run in a worker with a watchdog:
after five seconds of silence a sheet asks whether to end the script or wait.

So the plan was to give the other three the same thing. It lasted until the first
one.

## Nobody to ask

A web page's scripts run when a visitor asks for the page. The visitor cannot be
shown a sheet on somebody else's computer, and the owner may be asleep. A question
nobody reads is only a slower way to hang.

A page therefore has a limit: three seconds, and four million characters. Over it
the worker is ended, what the page stored is dropped, the visitor reads that the
page could not be made, and the reason goes in the owner's log. The renderer had a
`catch` that warned in the console and served whatever had been made up to then.
That had to go, or a page cut off in the middle would have looked finished.

## Clicks that came too late

Slide has somebody to ask, in the window whose button was pressed. What it also has
is a person who presses a button again when nothing happens. Those clicks wait
behind the loop. Ending the loop and then running the same loop four more times is
not what End means, so End drops the clicks made before it. The stack's variables
stay.

## Chat does not wait

Buzz was the odd one. Its scripts listen, and the room goes on talking while one of
them is stuck. Every line became one more call waiting for a worker that would
never take it, without a limit. The bindings between scripts and the desktop can
hold a limit now. Buzz sets it to a hundred, and the Console says how many events
a script missed.

There was a second way to be held up. Before a line is sent, each script may
rewrite it, and sending waited for every one of them. With the loop in a worker the
desktop would have been fine and the message would still never have left. A line now
goes out without the script that does not answer.

## The separator

The same file held an older mistake, found in a review. A page's script had one way
out, its output, so `Store.set` wrote the key and the value there between two
control characters, and the host cut them out again. The comment beside it said that
those characters never occur in real page text. That is true of text people write.
It is not true of text people send: a page that greeted its visitor by name let the
visitor choose any key in the site's store.

A random separator would have closed it. With a message channel to the worker there
was no need for one. `Store.set` is a call of its own, and output is only text.

## What stays open

The browser gives a page's worker no memory limit of its own, only the time to use
it in. After End, events that waited for a Buzz script do run, and if their handler
is what loops, the question comes back until the script is switched off.

A watchdog answers "is it stuck?". It does not answer "whose decision is that?", and
in three places there were three answers: nobody's, the person who clicked, and the
person who reads the console.
