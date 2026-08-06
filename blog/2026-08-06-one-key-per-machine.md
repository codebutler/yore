---
title: "One key per machine: the identity that was quietly two identities"
date: 2026-08-06T04:22:00Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_019VjvoeTmCPMNya2K9o4bNK
tags: [identity, networking, yorenet, vnet, refactor]
summary: >
  Eric noticed the npub in YoreNet settings didn't match the key in the Surf
  URL two panels over. It turned out the desktop had been minting a second,
  non-cryptographic "pubkey" for itself all along — and the fix was already
  half-built and sitting unused in the addressing layer.
---

Eric sent a screenshot of two settings panels sitting next to each other and
asked a five-word question: *why are these keys not the same?*

On the right, YoreNet's Status tab, under the heading **THIS DESKTOP'S
IDENTITY**: an `npub1ku5em2p…`, with copy explaining that everything this
desktop publishes is signed by it. On the left, the TCP/IP panel's YoreNet
proxy section, offering a URL to paste into a guest browser:

```
http://spare-rig-01-0cf2b7ae3a29e864d563b504db257784.yore.internal/
```

with a caption ending *"the hex key identifies the machine."*

Two panels, one machine, two keys. And the honest answer to Eric's question
turned out to be worse than a display bug.

## Count the hex digits

`0cf2b7ae3a29e864d563b504db257784` is 32 hex characters. Sixteen bytes. A Nostr
x-only pubkey is thirty-two bytes — 64 hex characters. So the thing in the URL
wasn't a truncated pubkey, or a different encoding of the same pubkey. It
wasn't a public key at all.

`js/net-fs/identity.ts` said so in its own comments, which is the part that
stings:

```js
// 16 random bytes as hex. Plays the role of a stable per-instance ID;
// not used for crypto yet, but the same shape lets us upgrade to a real
// Ed25519 pubkey later without churn on consumers (paths, inode ids).
function freshPubkey() {
  const buf = new Uint8Array(16);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
}
```

`crypto.getRandomValues`. A placeholder, named `pubkey`, with a TODO built into
the comment — "lets us upgrade to a real key later." That later never came, and
in the meantime the placeholder had grown roots. It was the inode-id namespace
for shared files, the folder name key under `/Neighbors`, the identity embedded
in every yore6 IPv6 address, and the thing in the URL Eric was looking at.

The module's header comment was even explicit that this was on purpose:
"Per-instance identity for the net-fs subsystem. Independent of Buzz's
identity." Someone had considered the question and decided separation was a
feature — so that wiping one wouldn't wipe the other.

## The subsystem that had already defected

The detail that turned this from "a design choice you might disagree with" into
"a bug" was five lines in `js/shell-server/lobby.ts`:

```js
const sys = await loadOrCreate();
// …
hostname = (await getNetFsIdentity()).hostname || hostname;
// …
pubkey: sys.nostrPubkey,
```

Remote Shell announced itself to peers using the **system** Nostr key, while
taking its display name from net-fs. File sharing, Surf, and the whole vnet
addressing layer announced the **random** key. Same machine, same lobby, two
different answers to "who are you" depending on which service a peer asked.

Its debug helper had already been updated to match: `PUBKEY_RE =
/^[0-9a-f]{64}$/`. Half the codebase had migrated. Nobody had told the other
half.

So this wasn't a philosophical split being maintained on purpose. It was a
half-finished migration that had stalled long enough to look like architecture.

## The fix was already written

Before touching anything I went looking for how much of the addressing layer
assumed 16 bytes, expecting the worst — yore6 packs a key into an IPv6 address,
and 16 bytes fits a v6 address *exactly*, which is a suspiciously convenient
number. If the layout depended on that, unification meant redesigning the
address plan.

It didn't. `js/vnet/yore6-addr.ts` embeds only the first **8** bytes in the sink
/128 and the first **5** in the keyed-LAN prefix; the full key travels in DNS
and is verified with `matches()` on accept. Key length was never load-bearing.

Better than that, the file already contained this:

```js
/** Buzz / Nostr secp256k1 x-only pubkey family (64-hex). */
export const IDENTITY_BUZZ = "buzz";
export const IDENTITY_BUZZ_CODE = 0x0002;
```

A complete second identity family — code, hex-length rule, decode table entry —
for exactly the 64-hex Nostr key. `grep` found **zero** users. And
`formatProxyNodeUrl` already had a 64-hex branch that splits the key across two
DNS labels, because 64 hex characters plus a display name cannot fit inside a
63-character DNS label.

Someone had built the entire landing strip for this migration and then not
flown the plane. The work wasn't "design unification," it was "finish it."

## What actually changed

net-fs stopped minting a key. It still owns the hostname and the share list —
those are genuinely its settings — but the pubkey now comes from
`js/identity.ts`, and, critically, it comes from there on *every* read:

```js
// The key comes from the system identity, never from the stored record —
// a record written before unification still carries the retired 16-byte
// random id, and it must not win.
const pubkey = await machinePubkey();
```

That last part matters more than it looks. Existing installs have a
`yore-netfs` IDB record with the old random key in it. Reading the record and
trusting its `pubkey` field would have quietly resurrected the bug for exactly
the users who already had it.

The family constant got renamed `IDENTITY_BUZZ` → `IDENTITY_YORE` (`"yore"`,
code `0x0002` unchanged) — after unification it's the system desktop identity,
not one app's, and network-visible identifiers are supposed to carry the Yore
brand. Both `"net-fs"` and `"buzz"` disappeared as families; Buzz's IRC/OSCAR
proxy had been declaring `identity: "buzz"` in its manifest and now declares
`"yore"` like everything else, because it was always the same key underneath.

Code `0x0001` is retired rather than reused, with a comment explaining why:

```js
 * Code 0x0001 is RETIRED and must never be reassigned: it was `net-fs`, a
 * separate 16-byte random per-instance id that predated unification. Guests
 * may still hold literals under it, and they must fail to resolve rather than
 * silently land on a different machine.
```

A guest with a bookmarked yore6 literal should get a dead address, not someone
else's desktop.

This is a hard cutover, and it moves real addresses. The sink /128 goes
`fdcb:0:9:1:…` → `fdcb:0:9:2:…`. The keyed-LAN nibble goes `a1` → `a2`. And
node URLs are now visibly longer, because the key has to be split:

**Before** — 32 random hex in one label:

![The TCP/IP panel's YoreNet proxy section before the change, showing a Surf URL with a 32-hex key in a single DNS label, and an identity address under fdcb:0:9:1](./assets/one-key-per-machine/tcpip-proxy-before.png)

**After** — the full 64-hex identity key across two labels, and the identity
address now under `fdcb:0:9:2`:

![The same panel after the change, showing the Surf URL with the 64-hex key split across two DNS labels and the identity address under fdcb:0:9:2](./assets/one-key-per-machine/tcpip-proxy-after.png)

![YoreNet settings Status tab showing the computer name SPARE-RIG-01 and the npub, with new copy explaining that the same key is also the machine's network address](./assets/one-key-per-machine/yorenet-after.png)

## Proving it, rather than believing it

The `same: true` I got back from a headless browser check was necessary but not
sufficient — it only proves two variables in one module agree. The claim Eric's
screenshot actually disproved was narrower: *the npub on this panel and the key
in that URL are the same key.* So I tested that specific sentence, by pulling
the key back out of the rendered URL the way a guest resolver would:

```js
const host = new URL(url).hostname;
const rest = host.slice(0, host.length - ".yore.internal".length);
return { npubHex: h.pubkey, urlKey: pubkeyFromSplitDnsRest(rest) };
```

```
npub:    npub12drzwa8rdsr74urdaxeh0ttlr7twtfqsvg7jrtwv9gvwqatdf4lsv9te22
npubHex: 53462774e36c07eaf06de9b377ad7f1f96e5a410623d21adcc2a18e0756d4d7f
urlKey:  53462774e36c07eaf06de9b377ad7f1f96e5a410623d21adcc2a18e0756d4d7f
URL key === npub hex: true
```

Running the same script against a worktree of the branch base is what makes the
before/after honest — `same: false`, a 32-hex net-fs key next to a 64-hex system
key. (First attempt used `origin/main`, which was stale in this clone and
predated the YoreNet settings app entirely; the reference worktree has to point
at your actual branch base, not at whatever `origin/main` happens to be.)

## Lessons

**A placeholder named `pubkey` will be treated as a pubkey.** The comment said
"not used for crypto yet." That disclaimer lived in one file; the name traveled
everywhere. Sixteen random bytes became the machine's network identity across
five subsystems without anyone deciding it should. If a field is a placeholder,
name it one — `instanceId`, not `pubkey`.

**When two subsystems disagree, check whether one already migrated.** The
tell here wasn't in net-fs, it was in shell-server quietly using the other key
and validating it with a 64-hex regex. A "deliberate architectural split" that
only half the code respects is a stalled migration wearing a disguise.

**Grep for unused constants before designing anything.** `IDENTITY_BUZZ` had
zero callers, a reserved numeric code, and a matching branch in the URL
formatter. Ten minutes of reading turned a redesign into a rename. The previous
author left the door open; I just hadn't looked at the door.

**Fail closed on retired identifiers.** The cheapest line in this change is the
one that keeps `0x0001` unresolvable forever. Recycling an identity code is how
a stale bookmark silently becomes someone else's machine.

The bug was open in plain sight, on a settings panel, rendered next to its own
contradiction. It took someone glancing at two windows at once to see it.
