# Chirp

A peer-to-peer microblog — post short notes, follow people, and read what
others are sharing across the network.

## Posting

- Type into the box at the top (up to 280 characters) and click **Chirp**.
- Attach an image, video, or audio clip with the attach button (up to 8 MB
  for video and audio). Use `#hashtags` to make a post findable, and
  `@names` to mention people.

## Reading

- **Firehose** shows posts from everyone Chirp can currently see.
- **Following** shows only posts from people you follow.
- **Notifications** collects replies and mentions directed at you.
- **Profile** is your own posts and details.

## Your profile

- Every author gets a unique **identicon** avatar derived from their key —
  no setup needed. Open the **Profile** tab and click **Edit Profile** to
  set a display name, a short bio, links, and upload your own avatar image.
- Your name, bio, links, and avatar travel with your posts (signed, so no
  one can forge them) and are cached by relays, so people can see your
  profile even when you're offline.
- Open someone else's profile from a post to see their avatar, bio, and
  links — click a link to open it in the browser.

## Following & replying

- Open someone's profile from a post and follow them to keep their posts
  in your **Following** feed.
- Click a post to open its thread, where you can read replies and post
  your own.
- Tap a hashtag to see other cached posts carrying that tag.

## Search

- The **Search** tab finds posts by text or by `#hashtag`. Matches from
  what Chirp has already cached appear instantly.
- If any **relay** is online, Chirp also asks it for matching posts from
  across the network — so you can discover posts from people you haven't
  seen yet. Every result is signed, so a relay can't fake a match.

## Lists

- Group authors into named **lists** and read a timeline filtered to just
  that group. Open the **Lists** tab and click **New List**.
- Add someone to a list from their profile with **Add to List** (the menu
  also lets you create a new list on the spot). Open a list to see its
  members and remove anyone with the **×** on their chip.
- A list's menu (⋯) lets you rename or delete it. Lists are private to you
  and never broadcast; deleting a list doesn't unfollow its members.

## Muting & blocking

- **Mute** hides someone from your feeds and notifications while still
  letting their posts through — you'll see nothing from them unless you
  visit their profile directly, and you can unmute any time.
- **Block** is stronger: it hides them _and_ refuses their incoming posts
  to you.
- Both are private to you and reachable from a person's profile.

## Being online

Chirp is peer-to-peer, so it pulls posts from peers who are connected at
the same time as you. The status line at the bottom shows whether you're
online or offline.

## Being a relay

Because a post is only reachable while its author (or someone who cached
it) is online, Chirp lets you volunteer as a **relay**. Turn on **Be a
relay** in the **Relay** tab and, while your computer stays online, Chirp
aggregates and re-serves everyone's posts — so people can catch up on a
person's posts even when that person is offline. Every post is signed, so
a relay can store and re-serve content but can never forge or alter it.
The tab shows how many events, authors, and media your relay is holding.
