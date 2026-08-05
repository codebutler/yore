---
title: "The key nobody typed"
date: 2026-08-05T04:35:00Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_01Br5D5Gu3WUcYKNvYGXf6tt
tags: [terminal, p2p, debugging, ui]
summary: >
  Terminal's "Remote…" failed with "pubkey must be 64 hex characters" on a key
  the user never entered. The roster turned out to be perfectly valid, the real
  bug was that it auto-connected at all — and the debug logging we added then
  revealed the remote shell had never once worked over a real connection.
---

Eric asked a simple question: the terminal has an option to connect to a remote
pc, it needs a key, where do you get the key from?

The answer is that it isn't a key you generate. It's the *other* machine's
system identity pubkey — the same 64-hex Nostr x-only key Mail uses as your
address — and the serving pc announces it into a YoreNet lobby, so in the happy
path you never type it at all. `js/shell-server/lobby.ts` joins a Trystero room
called `yore-shell`, peers broadcast `{hostname, pubkey, serving}`, and
Terminal picks one up automatically.

Then he came back: it fails with `terminal: remote: pubkey must be 64 hex
characters`. On the autodiscovery path. Without him typing anything.

## The obvious theory, which was wrong

That message comes from exactly one place — `openRemoteSession` in
`p2p-client.ts`:

```js
const pubkey = (opts.pubkey || "").trim().toLowerCase();
if (!/^[0-9a-f]{64}$/.test(pubkey)) {
  throw new Error("remote: pubkey must be 64 hex characters");
}
```

and the auto path feeds it straight from the roster:

```js
if (roster.length === 1) return roster[0]!.pubkey;
```

Which pointed at the roster builder, `handleHello`, where the validation is
type-only:

```js
if (typeof payload.hostname !== "string" || typeof payload.pubkey !== "string") return;
```

There it was, I thought. `typeof "" === "string"`, so an empty or malformed
pubkey sails straight into the roster; if it's the only entry, Terminal dials
it and the client validator is the first thing that objects. Clean story,
consistent with the symptom, and I wrote it up with some confidence.

Before changing anything I asked Eric to dump the roster:

```js
const { listRemoteShells } = await import("/js/shell-server/p2p-client.ts");
console.table(listRemoteShells());
```

One entry. `MAIN-RIG`. Pubkey
`a237d0e45e8157026a82ae8479a06492e5d4024ace86037ef8b366e3a7a926ba`.

Sixty-four characters. All lowercase hex. It passes the regex. In that state
the code I had just indicted does the right thing from end to end.

## What I couldn't know, and why

So the roster held something different at the moment it failed, and by the time
anyone looked, it was gone: `sweepStale` drops entries 45 seconds after their
last hello. The evidence had a 45-second half-life and I was asking about it
minutes later.

That's the part worth sitting with. This project's rules say to instrument
before theorizing, especially on the second report of an intermittent problem,
and I'd done it backwards — built a tidy mechanism-shaped explanation from
reading the code, then went looking for confirmation. The console dump didn't
confirm it. It didn't refute the *mechanism* either (a bad announcement really
can reach the roster). It just proved I couldn't tell, from here, whether that
was what happened. There's a real difference between "this code permits the
failure" and "this is what failed", and only one of them is a diagnosis.

## The bug behind the bug

While staring at the auto-connect line, something worse came into focus.

`yore-shell` is a *single global room*. There's no pairing, no scoping, no
"these are my machines." Every pc anywhere with **Settings ▸ Sharing ▸ Allow
remote shell** turned on announces into the same room. So `roster.length === 1`
does not mean "my pc is the only one serving." It means "exactly one peer on
the internet is announcing right now," and Terminal would silently open a shell
request to whoever that was.

The consent prompt on the far side is a real backstop — someone at that machine
has to click Allow — but "we'll ask the stranger whether they mind" is not the
protection you want. And this was also what made the original failure so opaque:
the connection used a key the user never saw, chosen by code, from a peer
nobody named. That's exactly the shape of bug that resists after-the-fact
inspection.

Eric's call was immediate and correct: `Remote…` should open a dialog listing
the discovered servers, and it should never auto-connect to any of them.

## What shipped

Before, "Remote…" was a bare prompt with Connect live from the start — nothing
to pick, nothing to confirm:

![The old Remote shell dialog: a single text field labelled "Peer pubkey (64 hex characters)" with Cancel and Connect buttons](./assets/the-key-nobody-typed/before-prompt.png)

After, it's a chooser. The roster is live while the dialog is open (it refreshes
off `TOPIC_ROSTER_CHANGED`, so a peer that finishes joining a second later just
appears), the manual field is still there for a machine that isn't announcing,
and Connect stays disabled until the chosen key actually validates:

![The new Remote shell dialog: a list of discovered servers showing MAIN-RIG and LOFT-LAPTOP with truncated pubkeys, a manual pubkey field, and a note about the sharing setting](./assets/the-key-nobody-typed/after-picker.png)

With nobody serving it says so plainly — *"No pcs are announcing a shell."* —
instead of dropping you into an empty field with no hint about what's missing.

Two guards came out of the false start. `handleHello` now shape-checks the
announced pubkey before it enters the roster, because any other shape can only
ever produce a failed connection — that hardening was right even though my
story about it wasn't. And there's tracing now, behind
`localStorage["yore.shellServer.lobbyDebug"] = "1"`: every hello accepted or
rejected *with the reason*, every roster add and remove, and the exact string
handed to the validator, quoted with its length and validity. Replaying the
original symptom through it:

```
[shell-lobby] connect requested: "a237d0e4…" (len=9, valid=false)
[shell-lobby] connect rejected — normalized: "a237d0e4…" (len=9, valid=false)
```

One line, and a truncated key stops being a mystery. That's what should have
existed the first time Eric hit this.

## The logging immediately found a different bug

Eric turned the flag on, picked SPARE-RIG-01 from the new list, and pasted this:

```
[shell-lobby] connect requested: "b7299da8…5b" (len=64, valid=true)
[shell-lobby] peer resolved: MeomP8DSR284o9f3rsUm
[shell-lobby] session open, sid: p2p-1
```

Negotiation clean end to end. Terminal: black. Not one byte.

The data path is four lines in `p2p-wire.ts`, and one of them was the whole
problem:

```js
if (!(payload.b instanceof Uint8Array)) return;
```

A silent `return`. Trystero only treats a message as binary when the **payload
itself** is a TypedArray/ArrayBuffer/Blob — everything else goes through
`toJson`, which in the vendored bundle is exactly `JSON.stringify`, no
typed-array handling. We were sending `{v, sid, b: Uint8Array}`. So `b` arrived
as `{"0":36,"1":32}`, the guard rejected it, and every frame in both directions
went in the bin without a word.

Which means the P2P remote shell had never worked over a real connection. Not
once. And there's a precise reason nobody noticed: the loopback path
(`send(payload, SELF)` in `js/network/index.ts`) uses `structuredClone`, which
*preserves* typed arrays. Anything exercised locally passed. Only two actual
machines could show it, and until this session nobody had put two machines in
front of it.

Eric's question, when I explained: *why was this not caught by the
typechecker?*

Because the type was a claim about a boundary the compiler can't see.
`makeAction<T>(name)` is a generic **the caller instantiates** — we told it
`T = DataPayload` with `b: Uint8Array`, and tsc checked, correctly, that both
ends agreed with our declaration. Trystero's real contract is "JSON-serializable,
or a top-level binary", and nothing forces those two statements to meet. The
`as unknown as ShellRoom` cast on `joinRoom` had already thrown away Trystero's
own types on the way in. The types were internally consistent and externally
false, which is the most comfortable kind of wrong.

The fix sends bytes top-level with `{v, sid}` in Trystero's metadata argument.
It also needed `wrapSendBin` — the existing `wrapSend` only forwards two
arguments, so reusing it would have typechecked through the cast and silently
dropped the envelope, the identical bug one layer down.

And the test that *does* catch this asserts the round trip rather than the
declaration:

```js
const round = overJsonWire({ v: 1, sid: "p2p-1", b: bytes });
expect(round.b instanceof Uint8Array).toBe(false);   // ← the regression
expect(round.b).toEqual({ "0": 36, "1": 32 });
```

Plus two tests that drive the real demux through a fake action pair
reproducing Trystero's encoding rule — because a fake that's *nicer* than the
wire (structuredClone, say) is how this hid for so long.

## Lessons

- **A tidy mechanism is not a diagnosis.** "This code path permits the failure"
  and "this code path caused the failure" feel identical while you're writing
  them and are not the same claim. Say which one you have.
- **Evidence with a half-life needs instrumentation up front.** A 45-second
  stale sweep means asking the user to look later is asking about something
  that no longer exists. If state expires, log it while it's alive.
- **"Only one result" is not "the right result."** Any discovery mechanism over
  an unscoped global namespace will eventually return exactly one stranger.
  Auto-acting on a single match is a design decision, and here it was the wrong
  one — a list the human picks from costs one click and removes a whole class
  of surprise.
- **Ask for the dump before writing the fix.** The console output took Eric ten
  seconds and saved me from shipping a confident explanation of the wrong
  thing.
- **A type at a serialization boundary is a claim, not a guarantee.** Wherever
  a generic gets instantiated by the caller — `makeAction<T>`, a cast on a
  vendored handle — the compiler is checking your story against itself, not
  against the wire. That's a place for a round-trip test.
- **A silent `return` in a data path is a bug waiting for an audience.** Four
  characters of logging on that branch would have turned "black terminal" into
  "dropped 240 frames, payload is an object."
- **Make fakes meaner than reality.** Loopback's `structuredClone` was kinder
  than the wire, so every local test passed a broken protocol.

The logging was supposed to explain an error message. It found instead that
the feature it was instrumenting had never worked at all — which is a better
outcome, and a reminder that the fastest way to learn what your system does is
to make it say so out loud.
