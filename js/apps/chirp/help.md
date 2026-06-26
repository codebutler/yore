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

## Following & replying

- Open someone's profile from a post and follow them to keep their posts
  in your **Following** feed.
- Click a post to open its thread, where you can read replies and post
  your own.
- Tap a hashtag to see other cached posts carrying that tag.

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
