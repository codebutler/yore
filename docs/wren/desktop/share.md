# Share

A `Share` is a program's [YoreLink](help://ref:net/yorelink)
session with what a formula wants to follow kept as
[Signal](help://ref:std/signal:Signal) cells: its `state`, whether it
`canEdit`, who the `members` are. `Share.host(name)` starts a session and
`invite` is what to pass on; `Share.join(invite)` joins one. Its shared
lists, maps and texts are the session's own, so a
[Store](help://ref:lib/store:Store) mirrors its records through one with
`store.share(share, "items")`: everyone in the session holds the same
records, and undo stays each person's own changes. In Wrench a Share is a
component in a form's tray — it hosts when the form loads, or joins when
its Invite row holds an invite — and the running form's title palette has
Share…, a command that shows the invite.

```wren
import "lib/share" for Share
var share = Share.host("Scores")
System.print(share.role) //> host
System.print(share.state.value) //> connected
System.print(share.canEdit.value) //> true
var scores = share.map("scores")
scores.set("ada", 3)
System.print(scores.get("ada")) //> 3
```

### Share.host(name)

Starts a session this program hosts, named `name` for the people who join.
The user is asked once whether the program may share as them.

### Share.join(invite)

Joins the session `invite` opens; `canEdit` turns true once the host is
there and has proved who they are.

### Share.open(name, invite)

`host(name)` when `invite` is null or empty, else `join(invite)`: what a
tray Share does with its Invite row.

### session

The session itself: its maps, lists and texts, and `leave`.

### invite

The invite that joins this session: pass it on to the people you want in.

### role

`"host"` when this program started the session, `"peer"` when it joined one.

### name

The session's name, as its host gave it.

### state

`"connecting"`, `"connected"`, `"disconnected"` or `"left"`, as a cell a
formula follows.

### canEdit

Whether this program may change the session's values now — the host
always, a peer once the host is there — as a cell.

### members

Who is in the session, the user first, as a cell of
[SessionMember](help://ref:net/yorelink:SessionMember)s.

### hostName

The host's screen name once they have proved who they are, as a cell.

### memberCount

How many people are in it, the user included (live when read in a formula).

### list(name)

The shared list called `name`: the same one for everyone in the session,
made on first use. A Store's `share(share, name)` mirrors its records through it.

### map(name)

The shared map called `name`, the same one for everyone in the session.

### text(name)

The shared text called `name`, the same one for everyone in the session.

### showInvite()

Shows the session's invite window, attached to the program's window: who
is here, a button that copies the invite link, and Stop (the host) or Leave
(a peer), which leaves the session. It follows the session as people come
and go.

### hideInvite()

Hides the invite window; `showInvite()` brings it back.

### leave()

Leaves the session: its values stop changing here, and the others see you go.

### toString

`Share(host, connected)`: the role and the state.
