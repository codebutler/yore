# Telnet favorites

Each endpoint below accepted a TCP connection and returned bytes on **2026-10-10**.
This is a point-in-time greeting check, not a guarantee of uptime or a completed
login/game. The example uses the desktop's Internet uplink; a relay may restrict
ports even when the destination itself is up. Favorites are editable in the
Connect form's `favoriteStore` component via **Edit Default Data…**; the Connect form also accepts arbitrary hosts.

| Favorite | Host | Port | Reference |
| --- | --- | --- | --- |
| Telehack | telehack.com | 23 | [Manual](https://telehack.com/telehack.html) |
| Star Wars | towel.blinkenlights.nl | 23 | [Server](https://www.blinkenlights.nl/) |
| NetHack | nethack.alt.org | 23 | [Public NetHack server](https://www.alt.org/nethack/) |
| Aardwolf | aardwolf.org | 4000 | [Aardwolf](https://www.aardwolf.com/) |
| Discworld | discworld.starturtle.net | 4242 | [Getting started](https://discworld.starturtle.net/lpc/playing/getting_started.html) |
| FICS Chess | freechess.org | 5000 | [Login](https://www.freechess.org/login.html) |
| BatMUD | bat.org | 23 | [BatMUD](https://www.bat.org/) |
| Alter Aeon | alteraeon.com | 3000 | [Alter Aeon](https://www.alteraeon.com/) |
| MTrek | mtrek.com | 1701 | [MTrek](https://mtrek.com/) |
| Dock Sud BBS | bbs.docksud.com.ar | 23 | [Directory listing](https://www.telnetbbsguide.com/bbs/dock-sud/) |

The BOFH excuse server on towel.blinkenlights.nl:666 refused the check and was
excluded. No account was created and no credentials were submitted during probes.

The sample negotiates binary transfer, server echo, suppress-go-ahead, terminal
type (`xterm-256color`), and window size. It refuses compression and other
extensions. Text uses the existing terminal's UTF-8 interpretation; legacy BBS
CP437 artwork is not transcoded. Servers without remote echo use local line
editing (Enter, Backspace, Ctrl-C). This is a small readable client, not a full
MUD automation or BBS file-transfer client.
