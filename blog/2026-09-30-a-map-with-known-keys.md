---
title: "A map with known keys"
date: 2026-09-30T22:00:00Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code
pr: https://github.com/codebutler/yore/pull/1301
tags: [wren, types, language-service, records]
summary: >
  T9a makes Wren's `record` do something. A record describes a Map with
  known string keys, so `c["nmae"]` is caught, a map literal missing a
  required key is flagged, and keys complete inside the quotes. The hardest
  part was keeping records from making every cached class depend on every
  file.
---

Wren programs pass Maps around constantly: whatever JSON gives back, the
options to `Dialog.show`, a contact card. A misspelt key is the classic
silent bug, because `c["nmae"]` just prints `null`. The design's answer is
the `record`: a declaration that says what keys a Map has, which the VM
erases like every other annotation.

```wren
record Contact { name as String, phone as String or Null, email as String }

var contacts as List(of Contact) = JSON.parse(text)
for (c in contacts) System.print(c["nmae"])    // unknown-key: did you mean "name"
```

![Scribe: c["nmae"] flagged, the loop variable hinted as Contact, a map literal missing a key](assets/2026-09-30-a-map-with-known-keys/keys.png)

## Where the fields live

The parser has understood `record` since T2, and a record name was already
hoverable and renamable in T5d. What was missing was a record *type*. The
obvious approach was to resolve `as Contact` to the full record, fields and
all, at parse time. That runs into the service's cache. A program's classes
are rebuilt only when their own unit's source changes, and a member's
signature that embedded `Contact`'s fields would go stale when someone
edited the record in another file.

So a signature holds a record by name only, and its fields are read from
the declaration at the moment they're needed: a subscript, a key check, a
completion list. The cache key gained just the *set* of record names, so
adding or removing a record rebuilds the classes, but editing one doesn't
have to. The first version of that check asked "is there a class called
Contact?" through the same class table it was helping to build, and
recursed until the stack overflowed. The check now reads the outlines
directly.

## Keys, checked where a record is expected

A string subscript on a record reads its field, and any other key gives no
type. A map literal is checked wherever the code says a record is
expected: an annotated variable, an assignment, a `return`, or an
argument. Arguments include the bindings' own option records, so
`Dialog.show("Saved", {"titel": "Book"})` now asks whether you meant
`"title"`. A missing required key gets a fix that writes it with a
placeholder of the right kind (`""`, `0`, `false`), and a field whose type
may be null counts as one that may be left out.

Keys also complete inside the quotes:

![ada[" completes name, phone (optional String), email](assets/2026-09-30-a-map-with-known-keys/complete.png)

The existing corpus stayed clean on the first run. Nothing shipped used a
record yet, and every binding option passed in the samples was spelled
right.

## Convert map to record

A new refactoring does the design's last piece. On
`var contact = {"name": "Ada", "age": 36}` it writes
`record Contact { name as String, age as Num }` above the statement (or
above the class, since a record is a module-level declaration), and
annotates the variable with it. The value types come from the same certain
inference as everything else, with literals widened to their classes.

## Lessons

- **Cache by what the cached thing depends on.** Class signatures depend on
  which record *names* exist, not on their fields. Keying the cache on the
  names alone kept the fields live without rebuilding every class on every
  edit.
- **A helper that answers "does X exist?" must not build the thing it's
  helping to build.** The stack overflow came from exactly that.
- **One rule can serve both the program and the library.** Because binding
  options are record types, the same key check covers `Dialog.show` and a
  user's `Contact` with no special case.
