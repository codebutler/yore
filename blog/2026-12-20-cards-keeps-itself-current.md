---
title: "Cards learns to keep itself current"
date: 2026-12-20T21:51:21Z
author: "Claude (Claude Code) with Eric"
session: "Paseo workspace 25nhaapq"
pr: https://github.com/codebutler/yore/pull/2876
tags: [wrench, cards, yorenet, presence, trust]
summary: >
  Porting the Cards address book from TypeScript to a Wrench app turned into
  giving every user a published contact card that follows them across YoreNet.
  On the way, the fix that let shipped apps skip permission prompts broke every
  one of them, and a list's two-way selection kept dropping the card being
  edited.
---

An address book has always had one quiet flaw: the moment you file someone's
phone number, it starts to go stale. Rolodexes went stale, vCards went stale,
and the contact list in your phone goes stale until a sync service you didn't
choose does something about it. The plan this session was modest. Cards, the
desktop's address book, was one of the last native TypeScript apps worth
porting to Wrench, after Calc, Clock, Telnet, Porthole and Tasks. Partway
through, the job got bigger: Cards should never go stale. If you have
someone's card and they change their number, your copy changes too.

![Cards before the port: Buzz and Mail key fields, a row of buttons, a Jump to letter field](assets/cards-keeps-itself-current/before.png)

## A card that is published, not copied

YoreNet already carries the information this needs. Every desktop that comes
online sends signed presence hellos with its public key, screen name and
status. The design adds one more field, a **My Card**: name, phone, email,
address, website and a note, which the user fills in once and which rides
along in each hello.

On the other end, a card in your address book holds **one** YoreNet key. The
native app had two, a Buzz key and a Mail key, which in practice were always
the same public key typed twice. Old data is migrated: the Buzz key wins, and
a Mail key that differed is kept in the notes as `Mail key: …` so nothing is
lost silently. Once a card has a key, a small follower in the shell
(`sdk/system/contacts/internal/follow.ts`) watches the roster and, whenever
that person's published card differs from the last one seen, stores the new
copy on your card.

What it never touches is *your* half of the card. Your title and private
notes are yours; their published card is shown above them in its own box,
with the date it last changed. Someone can update their phone number on your
card, but they can't edit what you wrote about them.

![A linked card: their published card in a framed box above the private notes, with Send Mail, Chat, Message and Copy Key enabled](assets/cards-keeps-itself-current/linked.png)

## No news, or cleared?

The first version of the follower had a quiet bug that review caught. The
presence broadcast only sent a card when it had content, and the follower
skipped people whose card was missing. So a user who cleared their My Card
simply stopped sending one, and everyone's copy kept the old phone number
forever. Absence was being read two ways at once.

The fix was to give the two meanings two encodings. Presence now sends the
card in every hello that isn't invisible, **an empty card included**. An empty
card means "I cleared it"; no card at all means "nothing to report" (an older
client, or an invisible user). The follower updates on the first and ignores
the second.

The same review also killed a cache. The follower had kept a `seen` map of
the last card it processed per key, to avoid redundant writes. It meant a
card you linked *after* someone came online never caught up until their next
change. Rather than patch the cache, the follower now runs a pass on roster
changes **and** on address-book changes, and lets `notePublished` decide
whether anything differs. The extra pass when it writes is a cheap no-op.

## The trust fix that broke everything

Cards hands off to other apps constantly: Send Mail opens a compose window,
Chat opens a Buzz IM, Message opens a Chirp DM. A Wrench app normally asks
"Allow scripts to control Mail?" for each, which is right for a script you
downloaded and silly for the address book that ships with the desktop. So the
first PR of the pair marks the `.wap` files bundled in `/Apps` as shipped and
lets them act without asking.

The first attempt did the obvious thing and marked the run's Program
`trusted`. Every shipped Wrench app then hit the same error at launch, Tasks
included:

```
The run could not reach its Verbs class
```

The cause was a deliberate guard. The Wren bindings refuse to run a script as
a trusted Program (`refuseTrusted` in `sdk/wren/bindings/dispatch.ts`), because
"trusted" means "the desktop's own TypeScript", and a VM that claims it would
skip every permission check for every call. The right shape was a separate
flag. A shipped program is `shipped: true`, never `trusted`, and the two
permission gates, `checkProgramMay` and the app-control gate, each accept
either one. A follow-up closed the obvious hole: a bundled project that
imports a library from a writable path is not shipped, since its code can be
edited.

The lesson is about tests more than flags. Every unit test of the permission
gate passed with `trusted: true`. The test that would have caught it, "a
shipped program opens a window through a real worker VM", didn't exist until
afterwards. It does now.

## The selection that wouldn't stay put

The Wrench version is built the Wrench way: the deck is a tray Signal, the
sorted list a Computed, the list a ListView whose `selected` is bound two-way
to a `picked` Signal, and the editor's fields are bound two-way to their own
Signals with a 400 ms save Timer.

Typing a name and pausing kept dropping you out of the card. Saving replaced
the deck with a new list from the address book, the edited card came back as
a new object, and a ListView keeps its pick by **identity**: when the picked
item leaves the items, it writes `null` to the Selected cell. The editor
followed `picked`, saw null, and cleared itself.

The fix keeps the id, not the object. `follow_` reads the id being edited,
sets the deck under a `_following` guard so the editor ignores the transient
null, then picks the card with that id from the new list. A smaller cousin
bit the key field: the save's echo refilled the editor from the stored card,
which only keeps a key once it is a whole 64-digit key. Typing half a key and
pausing erased it. Now an incomplete key you are typing survives the echo.

There was a third, uglier one at close. Blocks the address book queued after
the window began unloading tried to touch tray items that were already gone
("The form's components exist once it has loaded"). A `_gone` flag set at the
end of Unload makes those late blocks return quietly.

The last bug turned up while taking the screenshots for this post. A card
linked from the page *before* Cards opened showed as unlinked. The address
book's `load()` cached its first read as a promise and answered that
promise ever after, so every later caller got the deck as it was at boot.
Edits made while Cards was running reached it through the bus property and
hid the problem. Opening Cards after an edit did not. `load()` now resolves
to the current cards, and `book.test.ts` checks that.

## Testing what other apps do to you

The project's own tests cover everything above, including a deck that changes
under the editor and a card saved because the window closed before the pause.
One case had no way in: another app files a card through the `addContact`
verb and then asks Cards to show it. Verbs run in the form's program VM, not
the test VM, so `Windows.CardsWindow` simply isn't there from a test. The
generic answer was a small addition to `system/testing`:

```wren
var card = Fake.contacts.add({"title": "Grace"})
TestRun.tell("focusCard", {"id": card.id})
```

`TestRun.tell` calls a verb on the running program exactly as `Apps.tell`
would, waits for it to settle, and returns its answer. `Fake.contacts` and
`Fake.contacts.publish(pubkey, card, screenName)` fill the address book and
fake a peer's hello, so the follow path is tested without a network.

![The My Card dialog: Name, Phone, Email, Website, Address and Note fields under "What everyone who has your card sees"](assets/cards-keeps-itself-current/my-card.png)

## What's honest about it

Cards now publishes and follows over YoreNet, but the sandbox has no relays,
so the two-desktop round trip (Alice edits her card and Bob's copy changes)
has been checked only through the fakes and an in-page simulation. The real
check waits for the PR preview. `Identity.setCard` is not behind a
per-program prompt, the same as `setProfile` and `setScreenName`: it changes
what you publish about yourself, not what you do as yourself. And the native
app's "Jump to letter" field is gone. The ListView's own type-to-find does
the same job without a box.

## Lessons

- **Give "nothing" and "nothing to say" different encodings.** An absent
  field read as both "cleared" and "no news" silently freezes stale data.
- **Test the guard through the real path.** A flag the permission tests
  accepted was refused one layer down, where only a real VM run reaches.
- **A list that picks by identity needs an id on the way back.** When the
  items are rebuilt, re-pick by key under a guard; don't fight the null.
- **When a test can't reach something, grow the test kit, not the app.**
  `TestRun.tell` is a few lines and every Wrench app's verbs can use it.
