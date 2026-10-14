# Chirp

Chirp is a **Nostr client**. Notes, likes, follows, profiles, and DMs travel
over public Nostr relays (via NDK). Your identity is the desktop secp256k1
key — the same pubkey verifies in Damus, Primal, and other clients.

## The window

Chirp is a narrow pager window:

- **What's happening?** at the top opens a **New Chirp** window. Press
  **N** anywhere in Chirp for the same thing. Send with the button or
  **Ctrl+Enter** (⌘↩ on a Mac).
- The **tabs** switch views: **Home** (people you follow), **Network** (a
  throttled sample of public notes), **Mentions** (replies, @mentions, likes
  and reposts of your chirps; the badge counts what's new) and **Msgs**
  (private messages). At the right end of the strip sit **Find** (**Ctrl+F**
  jumps there) and **Me**, your own identicon.
- **Me** is your card — **Edit Profile…** and **Relays & Media…** — over
  your **Notes**, **Bookmarks** and **Lists**.
- Open a thread, a profile, a #tag or a list and a thin band under the tabs shows
  where you are, with **◂** to go back. Clicking the current tab again also
  takes you back to it.

Empty Home is normal for a new key: browse Network, open someone's profile,
and Follow.

## Posting, replying, quoting

Each opens its own small window, like an instant message: **Reply** (the
speech bubble under a note), **Repost ▸ Quote…** (a repost with your
comment), or **New Chirp**. Plain **Repost** sends right away. A note's
**time** opens its thread; **⋯** has Open Thread, the author's profile, and
Mute (or Delete on your own notes). Notes that arrived since you last left
Home or Network are tinted with a bar on the left.

## Messages vs Buzz

|           | Chirp **Messages**             | Buzz **Chat**                   |
| --------- | ------------------------------ | ------------------------------- |
| Transport | Nostr relays (NIP-17)          | Live WebRTC mesh                |
| When      | Async private notes to an npub | “Are they online? Instant chat” |

Cards uses **Chat (live)** → Buzz and **Message** → Chirp DM so the two
never share one ambiguous button.

## Reactions & bookmarks

The heart button opens a **NIP-25** reaction picker (`+` is the default like;
emoji reactions are published the same way). **Bookmark** saves a note to your
NIP-51 bookmark set (kind 10003) and the Bookmarks tab.

## NIP-05

Edit Profile accepts a `name@domain` NIP-05 address. Profiles show a verified
badge when `/.well-known/nostr.json` resolves to your pubkey (checked via the
media proxy under COEP).

## Media

Attach images/video/audio from the composer. Uploads prefer a Blossom server
(BUD-02) with a signed kind-24242 auth event; if every public host fails, Chirp
falls back to a same-origin SW upload (`/media-upload`) so attach still works
(weaker interop). Display under COEP uses `/media-proxy`. **Me → Relays & Media…** holds the NIP-65 relay list editor, the Blossom server list, and
the upload audit log with per-row delete (best-effort per server — mirrors
may remain).

## Delete

**Delete** on your own posts publishes a NIP-09 deletion _request_. Relays
and other clients may ignore it or keep a copy. Chirp does **not** claim
global erasure.

## Mute / block

Mute publishes a NIP-51 mute list by default (portable across Nostr clients).
Block stays local and rejects that author in your feeds.

## Relays & deep links

Ordinary Nostr relays + NIP-65 outbox. Edit/publish your kind **10002** list
in Settings → YoreNet. There is no peer “be a relay” mode. `nostr:` / `npub1` /
`note1` / `nevent1` links open in Chirp (NIP-21). YoreNet’s Trystero mesh is still used
by Buzz/YoreLink/games — not by Chirp’s feed.

## Search

Search checks the local cache first, then asks relays (NIP-50). If relays
don’t support search, you still see local hits.
