# Miranda IM (original)

This is the original Miranda IM 0.7.12 ANSI release, not Miranda NG. The
executable, AIM and IRC protocol plugins, database, contact list, messaging,
chat, icons, and runtime DLLs come from the [official 0.7.12 archive][release].
The files remain unmodified. Wine's shared runtime supplies MSVCP60 for IRC.

| Archive | SHA-256 |
|---|---|
| `miranda-im-v0.7.12-ansi.zip` | `b68d67e4e10fdd766540e0b88e7164f8c5bf323c3e57af980b6ee5b75072ef8a` |

The profile is a `dbx_3x` database made with Miranda's profile manager and
seeded by Miranda's own AutoExec import in the Wine runner. `mirandaboot.ini`
reimports `autoexec_buzz.ini` on first launch and then deletes it from the
installed copy. It also gives the contact list a readable 250×400 first-run
size and shows each protocol's name and connection status in the native status
bar. The profile sets AIM's OSCAR login server to
`aim.buzz.internal:5190` and IRC to `irc.buzz.internal:6667`. Both use the
local Buzz guest identity `MirandaGuest`. Miranda's legacy password encoding
shifts each byte by five; `lzjxy` decodes to the local proxy password `guest`.
No external AIM or IRC account is needed.

Use Miranda's **Status → Online** menu to connect both protocols. Its native
contact list then shows AIM buddies and IRC chat rooms. Miranda also registers
its own notification-area icon, mirrored into Yore's tray.

The original [0.7.12 source archive][source] was used to confirm the profile
import keys and password encoding. `LICENSE.txt` comes from that source.

[release]: https://sourceforge.net/projects/miranda/files/OldFiles/miranda-im-v0.7.12-ansi.zip/download
[source]: https://sourceforge.net/projects/miranda/files/OldFiles/miranda-im-v0.7.12-src.zip/download
