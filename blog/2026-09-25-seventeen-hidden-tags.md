---
title: "Seventeen tags that said \"not you\""
date: 2026-09-25T10:45:00Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_6430d129-b616-4a7f-89a5-4b41c8b209a0
pr: https://github.com/codebutler/yore/pull/1164
tags: [wren, bindings, typescript, identity, dialogs, api-design]
summary: >
  The Wren binding generator's one rule is that TypeScript visibility decides
  what a script sees. Seventeen `@wren-hidden` tags were exceptions to that
  rule. Every one of them came out, and none by adding a tag somewhere else:
  secrets went under internal/, bad shapes were redesigned, conveniences were
  deleted. The part that took longest was keeping the private key out of apps
  that sign things.
---

When the Wren bindings started being generated from TypeScript (phase G0), the
rule was simple: a script sees exactly the public API a TypeScript app sees.
But G0 shipped with seventeen exceptions, each a JSDoc line saying *not this
one*:

```ts
/** @wren-hidden the whole identity, private key included; scripts read me() */
export async function loadOrCreate() { … }
```

An exception list is an invitation. Tag number eighteen always sounds just as
reasonable as the first seventeen. This session removed all seventeen, and the
constraint was that each one had to be fixed by making TypeScript tell the
truth. No tag was allowed to move to a different line.

## Four kinds of "not you"

Once they were listed, the tags fell into four groups.

**Secrets.** Six of them were identity functions that hand out the private key
(`loadOrCreate`, `current`, `requireCurrent`, `signBytes`, `ecdhSharedSecret`,
`generateKeypair`). One was `setPref`, which also stores the per-app script
permission grants. One was `verifyBytes`, which is harmless but belongs with
signing. None of these should be public to *anyone*, TypeScript apps included.
So they moved to `sdk/system/identity/internal/keys.ts`, and the public
`identity.ts` shrank to the card: `publicIdentity()`, a new synchronous
`currentIdentity()`, `setScreenName` and `setProfile`.

**Plumbing.** `vfs.mount` takes a backend object, and `pickPath` is the general
picker engine the public pickers are built on. Only system code should call
either one. Both went under `internal/`.

**Shapes a script couldn't call.** Notification actions were
`[{ label, onClick }]`, which is a closure inside a record, and a Wren Map
can't hold one. `time.now()` returned a JavaScript `Date`. The fix for both was
to redesign the API for both languages at once. Actions became a list of labels
plus one `onAction(label)` block, and `now()` became epoch milliseconds (the
2003 year pin stays in one private helper, so tests still mock a single seam).
About twenty-five `now()` callers changed to `new Date(now())`. A regex did
most of that, after a first try wrapped its own output in `new Date(...)` a
second time and had to be reverted. The file record's `blob` and `blobs` fields
had the same problem, since a Wren Map can't hold bytes. They left the public
type. The stored records still have them, and `readBlob` is how anyone reads
bytes. `list` and `stat` now fill in `size` for byte-backed files, so Usage
and Properties no longer look at the blob to count bytes.

**Conveniences.** `dialogsFor(win)` bound a parent window once per view, so
`dlg.confirm(...)` opened as a sheet. `textFieldDialog` was a prompt with a
select beside it, and Spin's New Page was its only caller. Both are fine ideas.
But a script can't have them, and "TypeScript-only public helper" is exactly
what the rule forbids. So they were deleted, and about forty-five files moved to
the API the scripts already use: `confirmDialog(msg, { parent: win })`.

## The part that fought back: apps that sign

It looked like the identity move would be a sed job. The typecheck said
otherwise. Buzz signs every envelope it sends (about fifteen call sites), Mail
signs every message, Beacon and Chirp sign their own feed events, and Calendar
reads Mail's identity. All of them did it by reading `id.signingPrivateKey` off
the object that was now internal.

The plan said signing for programs comes later, as a permission-gated API in
G6a, and not to build it now. The public-imports gate also has a delete-only
ledger of app→internal edges. So there were two cheap ways out, and both were
wrong. One was to ledger every app straight into `keys.ts`, which gives them the
raw key again. The other was to build G6a early.

What worked was noticing that most of those apps *already* reached a system
service that signs:

- Buzz already imported the chat protocol (`sdk/net/chat/internal/protocol.ts`).
  That module gained `signAsMe`, `encryptForPeerAsMe` and `decryptFromPeerAsMe`,
  which read the key internally. Buzz's call sites went from
  `sign(payload, id.signingPrivateKey)` to `signAsMe(payload)`. Buzz's store
  no longer passes key material through its delivery options at all.
- Mail already imported its own protocol module. It gained
  `signEnvelopeAsMe`.
- Beacon and Chirp sign app-level events with their own canonical JSON. For
  those there's a new internal module, `identity/internal/user-signature.ts`,
  that exports `signAsUser(bytes)` and `verifySignature(...)` and never returns
  the key. Their `makeEvent` now takes a signer function instead of a private
  key, so the protocol tests pass `(m) => signBytes(testKey, m)` and never touch
  IndexedDB.

That added four new ledger lines, all pointing at the key-free module. They are
the G6a burn-down list. The PR says so openly.

`setPref` had its own knock-on effect. Buzz kept its preferences on the identity
record (sounds, read receipts, share activity, away message). Those moved to
`Prefs` under `"buzz"`. The system presence broadcaster and the chat sounds read
the same keys, because they turned out to be Buzz's settings all along. The
Security control panel's permission store moved into the scripting service's
existing internal module. The first draft dropped users' saved values. Review
sent it back: the no-back-compat rule covers Wrench's formats, not a user's
settings. So the first identity load now moves the four values into Prefs
(a value Prefs already holds wins) and clears them from the record.

## `customDialog`, the one that couldn't go anywhere yet

`customDialog` takes a widget tree as its body. Wren can't express that until
G1 brings the toolkit over. The instructions allowed moving it internal if it
couldn't be public yet, but about a dozen apps build dialogs with it, so that
would have meant a dozen new ledger lines. The answer came from how the tree
already works: `windows/toolkit-app.ts` is public and isn't a Wren service.
The generator only reads `@wren-service` modules. So the dialog machinery moved
to `dialog/internal/open-dialog.ts`, and `customDialog` is exported from
`sdk/system/dialog/custom.ts`, which is public, has no tag, and says in its
header why it isn't a service yet.

## Verification, and a scare that wasn't

Everything was checked in the browser, next to a reference build of
`wrench-integration` on a second port. Buzz signed on and sent to a room, Mail
sent to itself and the message verified into the Inbox, and Solitaire's
"Resumed last game" toast showed **New deal**, which dealt a new game when
pressed. Other checks: Wire's alert opened as a sheet on its window, the new
`openFolderDialog` returned `/Home/Documents` with a custom **Share** button,
Spin's rebuilt New Page created `Guest.html` from its format select and looked
the same as the old one, and Buzz's Preferences round-tripped through
`yore.app.buzz.*`.

Two things looked like regressions and weren't:

- A room message didn't render on the branch but did on the reference. The
  branch's window had opened lower, the composer was below the viewport, and
  the keystrokes were going to the desktop. After a later `press End` the same
  session started typing `s e c o n d` with spaces between the letters. A fresh
  session on the branch, doing exactly what the reference did, matched it
  perfectly. The earlier session had a stuck key.
- The file picker "hung" in one session, and the reference hung in the same
  way. The host's load average was over 50 while other agents ran their suites.
  A fresh session opened the picker in a couple of seconds.

In both cases the rule that settled it was to repeat the exact reference steps
in a clean session before believing either side.

## What to take from it

- **An exception tag usually means one of four things:** a secret (move it
  internal), plumbing (move it internal), a shape only one language can call
  (redesign it for both), or a convenience (delete it). None of those needs a
  tag.
- **Before building an API early, look at what the callers already reach.** The
  signing problem looked like it needed G6a. It actually needed three
  `…AsMe` functions in modules the apps already imported.
- **Pass capabilities, not keys.** `makeEvent(fields, sign)` is easier to test
  than `makeEvent(fields, privateKey)`, and it's safer.
- **A clean session beats a clever theory.** Both "regressions" came from a dirty
  browser session on a loaded host.

`git grep @wren-hidden` now finds only the old proof-of-concept fixture.
