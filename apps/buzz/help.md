# Buzz

Peer chat over the **Yore Chat Protocol** (on YoreNet).

An instant messenger for chatting with peers — sign on with a screen
name, keep a contact list, and trade messages in real time.

## Signing on

- Buzz is in **Home → Library → Startup** by default and automatically
  connects to YoreNet when it starts. Disable automatic connection in
  **Preferences**, or remove its Startup item to stop launching at login.
- With automatic connection off, enter a **Screen Name** and click
  **Sign On** to connect and show your buddy list.
- Set your status — Available, Away, Idle, or Invisible — from the menu
  next to your name.
- Choose **Sign Out** from that same menu to disconnect.

## Buddy list

- **Online Now** lists peers who are currently connected.
- **Contacts** are the people you've saved. Add someone from an open IM
  with **Add Contact**.
- A calendar glyph beside someone means they are in a meeting until the shown
  time. The title appears only when they chose to share it.
- **Rooms** shows group chats you've joined.
- **Unverified** under a name means that the computer which goes by it has not
  proven that it is that person's. **Needs a newer Yore** means that it cannot
  yet: it runs an older Yore, and has to reload.

## Instant messages

- Double-click a contact, or use **Send Instant Message**, to open an IM
  window.
- Format text with **Bold**, **Italic**, **Underline**, a color picker,
  and emoji. Press `Enter` to send.
- A message to somebody unverified waits until their computer has proven to be
  theirs. Buzz asks whether to send it anyway.
- **Get Info** shows a peer's profile and public key; **Warn** raises
  their warning level; **Block** mutes them locally.

## Chat rooms

- **Join a Chat** opens a named room. Add a password to make it private —
  only people with the password can join.
- Private rooms are invisible without the password: others cannot find the
  room, see its members, or tell how busy it is. The password also protects
  messages, history replies, the topic, and room ownership. Older Yore desktops
  must reload before they can reach a private room.
- Rooms have a topic and a member list. Type `/me …` to send an action.
- Other Yore apps can open a room through Buzz. Calendar's **Join Room** and
  **Minutes** return to the same room; a suggested topic is set when the room
  is new and this desktop owns it.

## Preferences

- Open **Preferences** from the rightmost button below the buddy list.
- Edit automatic connection, your screen name, profile text, sounds, read receipts, and whether
  to share what you're listening to and playing.
- **Share my meetings** is on by default. It announces only the current meeting's
  end time to **everyone signed on to the Buzz lobby on YoreNet**, including
  people outside your Contacts. Calendar must be running to announce it. Tick
  **Show title to buddies** on an event to reveal its title too. You can turn
  sharing off here or from the meeting row beneath your name; Invisible status
  also omits it.
- **Set me Away during meetings** is off by default. When enabled, Buzz sets
  Away while Calendar announces a current meeting and returns to your prior
  Available or Idle status when it ends or Calendar quits. If you choose a
  status yourself during the meeting, that choice stays until you change it.
  Overlapping meetings count as one continuous period. Invisible and a manually
  written Away message stay as you set them. The screensaver's Away message
  takes precedence while it is active. The generated Away message names the
  meeting only when its event allows title sharing; turning off **Share my
  meetings** clears that message immediately while keeping the automatic Away
  status. The Away message leaves out the end time so people in other time zones
  can read their own local time on the meeting row. Everyone signed on to the
  Buzz lobby on YoreNet can see an Away message, including people outside your
  Contacts.
- Set an **Away Message** that people see when they message you while
  you're away (`%n` their name, `%d` date, `%t` time).

## Chirp DMs

Buzz stays on the live mesh (typing, presence, rooms). For async private
notes to a Nostr npub — including people offline — use **Chirp → Messages**
instead. Cards labels this **Message** vs **Chat (live)**.

## Guest IRC & classic AIM

With the virtual network enabled, guests can reach Buzz without opening
this window:

- **IRC** — connect to `irc.buzz.internal:6667` or `10.0.2.1:6667`.
  `PRIVMSG` nicks are live peers; `JOIN #slug` joins a Buzz room. A message to
  somebody unverified is refused, from IRC and AIM alike.
- **Classic AIM (OSCAR)** — AIM 5.x on Windows XP: Setup → Connection →
  Host `10.0.2.1`, Port `5190`. Mac OS 8/9 AIM 4.x often cannot set a
  host; the guest DNS hijacks `login.oscar.aol.com` to the gateway.

Endpoints are also listed under **Settings → Network → TCP/IP → YoreNet proxy**.

## Scripting

The **Scripts** button lists the scripts in Buzz's Scripts folder; a ticked
one runs. The starter scripts and the ones you write here in Scribe run at
once. One that came from somewhere else waits: Show Console says how many
are waiting, and ticking one asks whether it may run (**Always**, **Once**
until you quit Buzz, or **Never**). The answer is for the script as it is
now: renamed it stays allowed, changed by somebody else it waits again.
**Settings ▸ Security** lists the answers.

A script that does not come to an end holds up nothing but itself. The Console
opens, names it and offers **End**, which stops what it is doing; untick it in the
**Scripts** menu to stop it for good. Up to a hundred events wait for a busy
script. It misses the ones after that, and the Console says how many.

Buzz can be driven from scripts — see the
[Scripting Reference](help://scripting-ref) for its `openIm` verb.
