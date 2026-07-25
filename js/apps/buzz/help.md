# Buzz

An instant messenger for chatting with peers — sign on with a screen
name, keep a contact list, and trade messages in real time.

## Signing on

- Enter a **Screen Name** and click **Sign On**. Buzz connects you to
  the network and shows your buddy list.
- Set your status — Available, Away, Idle, or Invisible — from the menu
  next to your name.

## Buddy list

- **Online Now** lists peers who are currently connected.
- **Contacts** are the people you've saved. Add someone from an open IM
  with **Add Contact**.
- **Rooms** shows group chats you've joined.

## Instant messages

- Double-click a contact, or use **Send Instant Message**, to open an IM
  window.
- Format text with **Bold**, **Italic**, **Underline**, a color picker,
  and emoji. Press `Enter` to send.
- **Get Info** shows a peer's profile and public key; **Warn** raises
  their warning level; **Block** mutes them locally.

## Chat rooms

- **Join a Chat** opens a named room. Add a password to make it private —
  only people with the password can join.
- Rooms have a topic and a member list. Type `/me …` to send an action.

## Preferences

- Edit your screen name, profile text, sounds, read receipts, and whether
  to share what you're listening to and playing.
- Set an **Away Message** that people see when they message you while
  you're away (`%n` their name, `%d` date, `%t` time).

## Chirp DMs

Buzz stays on the live mesh (typing, presence, rooms). For async private
notes to a Nostr npub — including people offline — use **Chirp → Messages**
instead. Cards labels this **Message** vs **Chat (live)**.

## Scripting

Buzz can be driven from scripts — see the
[Scripting Reference](help://scripting-ref) for its `openIm` verb.
