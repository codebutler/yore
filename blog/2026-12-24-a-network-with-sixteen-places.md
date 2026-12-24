---
title: "A network with sixteen places"
date: 2026-12-24T09:00:34Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_01RQEhxrytGPXJrKiSmPYFna
pr: https://github.com/codebutler/pc/pull/3083
tags: [networking, tcp, lwip, wasm, testing]
summary: >
  Sixteen connections that nobody answered were enough for Yore's network to
  tell every program "no route". The number had been right for the size the
  network once had, and it was not the only thing we took for granted.
---

Yore has a TCP/IP network inside the page. Virtual machines, Wine programs,
file sharing and Telnet all meet on it. The stack is lwIP, compiled to
WebAssembly, with a layer of TypeScript over it, and most days nobody thinks
about it.

It came up while we were looking for something else. While one program tried a
list of addresses that did not answer, every other connection failed with "no
route", also to machines that were there. Twenty seconds later all was well
again.

## Sixteen

lwIP was written for small devices, so it asks for no memory while it runs. It
sets out pools at build time, and each kind of thing has its places. We had
raised the pool for connections to 256 long ago. We had not looked at the pool
beside it, the one for segments that wait for an acknowledgement. It was sized
for two connections that send at full speed: 16 places, for the whole computer.

The first packet of a connection is such a segment. It waits until the other
end answers. If the other end is a machine that is switched off, it waits for
as long as the stack keeps asking, up to 18 seconds. So one program that looked
for sixteen missing computers filled the pool, and the next attempt of any
program got `ERR_MEM`. Our layer knew only one reason
why an attempt could not start, and printed it: no route.

Two mistakes, then: a pool that did not fit the one beside it, and an error
that guessed.

The pool now follows from the number of connections, with room for everything
each of them can have under way. That is 4,352 places of 16 bytes, about 68 KB
for each network. We had been saving that much.

## A time limit that ended nothing

There was a time limit already. `hostConnect()` gave up after 15 seconds and
told its caller so. It did not tell the stack, which went on asking, with the
connection and its place in the pool still taken.

Now the attempt takes an `AbortSignal`, and giving up ends it. Review added the
other half: the limit must also hold when the stack does not listen to the
signal. So it is a race against the clock first and a request to the stack
second, and a connection that arrives after the race is closed, not dropped.

Closing had the same shape. A service that writes an answer and closes has done
its part, but the stack has to keep what was not taken yet, for as long as the
other end is there and does not read. A connection can now be broken off as
well as closed, and a service does that when nothing has moved for 30 seconds.

The number of connections still has a limit. An attempt past it now hears that
too many connections are open, and not that there is no route.

## Packets come in parts

While we were in there, we read the rest of the layer against lwIP's own
sources. lwIP keeps a packet as a chain of parts whenever that saves a copy: a
datagram put together from fragments, segments that came in the wrong order, a
segment that grew before it was sent again. Our layer treated every packet as
one piece. On a network without loss, between two ends in one page, that is
nearly always so, which is why no test had ever said otherwise.

The first fix was a setting. lwIP can be told to make every outgoing packet in
one piece, and one line in a header looked like the end of it. It was not: the
answer to a ping is built inside the packet that asked, and that one may have
come in parts. The setting covers the packets lwIP makes, not the ones it
reuses. Now there is one function that every packet passes on its way out, and
it copies the ones that are not in one piece.

## The test that would have passed anyway

The tests put a small, unkind wire between two stacks. It swaps segments, loses
a run of them, cuts datagrams into fragments, and compares every byte.

One of them was meant to meet a segment that grows before it is sent again. It
would have been green on the old code as well. For a segment to grow, the last
one waiting must not be full at the moment of the loss, and whether it is
depends on how the acknowledgements happened to fall. Review found that by
reading lwIP, not by running anything. The test now starts the loss at five
places next to each other, notes the length of each segment by its sequence
number, and fails if none came back longer.

## What to keep

- **Pools come in pairs.** When you raise one limit, look for the one that
  every user of it also needs.
- **An error should say what happened.** "No route" sent us to look at routes.
- **Giving up has to reach the bottom.** A time limit that only answers the
  caller leaves the work running.
- **A test for a rare case should prove that it met the case.** Otherwise it
  tests that nothing happened.
