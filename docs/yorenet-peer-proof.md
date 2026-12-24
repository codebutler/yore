# Who is at the other end: peer proofs

A YoreNet peer id is a name a peer gives itself, and a signed announcement says
who wrote it, not who sent it. So before Yore treats a peer as the computer of a
key, that peer proves the key on the connection itself
(`sdk/system/yorenet/internal/peer-proof.ts`).

- **The proof.** Each side sends a fresh random challenge. The answer signs, with
  the identity key and under a tag of its own (`yore-peer-proof-v1`), the
  namespace, the room, which end it is, the key, the challenge and the
  fingerprints of both certificates of this connection. Every part has its length
  before it (`proofText`). The certificates are never sent: each side reads them
  from its own end (`sdk/platform/connection-prints.ts`).
- **What it holds for.** One connection object, never a peer id. It ends when the
  connection goes, is replaced, or is given a description with another
  certificate, and whoever relies on it asks at each use (`keyOf`, `keys`), not
  once. What a service keeps about a computer for longer, a user's yes or the
  first half of a file, it keeps by `linkOf`: the number of the connection.
- **Where the fingerprints come from.** Every host reads the descriptions that are
  in effect. Where the connection also says which certificate it was shown
  (`RTCDtlsTransport.getRemoteCertificates`; on the native hosts
  `yrtc_shown_certificate`, which every build of libdatachannel for them has), that
  one has to be among them. A description that changes later ends the proof.
- **The native hosts** accept a connection only with that certificate: one that
  was shown none, or another one, fails and is closed before any service hears of
  it (`sdk/platform/native/rtc/peer-connection.ts`,
  `scripts/native/rtc-certificate.test.ts`). A library without the function is not
  loaded, and YoreNet is unavailable there.
- **Time.** A computer has ten seconds (`PROOF_TIME_MS`). A challenge is good for
  one answer; a late or second one is dropped.
- **Tests** use `testing/fake-connections.ts`: rooms whose connections have
  certificates and no WebRTC.

`localStorage["yore.net.proofDebug"]="1"` logs each change of standing as
`[peer-proof]`.

## What a computer without a proof is

| Standing | Shown as | Meaning |
| --- | --- | --- |
| `old` | Needs a newer Yore | It sent nothing of this protocol: its Yore is older |
| `failed` | Unverified | It took part and did not prove the key, or its proof has ended |

Both are treated the same: nothing is sent to it as that key's computer and
nothing it sends counts as from it. It takes no neighbor's name, and is listed, if
at all, with the start of the key it claims or marked.

## Who asks for one

| Service | Uses the proof for |
| --- | --- |
| File sharing (`neighbors/internal/lobby.ts`) | The roster, so the names, folders and network addresses of neighbors; requests and answers |
| Sites (`web/internal/rendezvous.ts`) | Which peer in a key's room is asked, and whose answer counts. A visitor proves nothing and stays unnamed |
| Remote Shell (`shell-server/internal/lobby.ts`) | The list, both sides of an offer, what a session's frames say in both directions, and that it ends with the proof |
| Remote Desktop (`sdk/net/remote-desktop/internal/lobby.ts`) | The list, a request, and the session's own room (`sdk/net/internal/room-proof.ts`) |
| Folder sync (`sync/internal/lobby.ts`) | Whose files, changes and lists count, and who is given any. What a peer may write is its key's right |
| Your other devices (`sync/internal/device-roster.ts`) | The list, and the invite to a folder, which is the folder's key |
| YoreLink (`sdk/net/yorelink/doc.ts`) | Which peer is the host of the invite's key, without whom a guest cannot edit, and the names of the members |
| Chat (`presence/internal/roster.ts`, `chat/internal/lobby.ts`) | Which computer a buddy's messages and room invitations go to. An IRC or AIM guest is as proven as the desktop that hosts it |
| Wire (`apps/wire/peer-state.ts`, over `sdk/net/peer-keys.ts`) | Which computer a person's files and folders are asked of |
| Calendar (`sdk/lib/calendar/internal/free-busy.ts`) | Which computer is asked when a person is busy, and which is told, unless anyone may see the busy times |
| Chat rooms (`sdk/net/chat/internal/rooms.ts`) | The mark beside a member. What is said in a room is signed by who said it, and shown whoever passes it on |
| News (`sdk/net/yorenews/internal/core.ts`) | The names and follows of the people here, and which computer is asked for somebody's posts |
| DOOM (`apps/doom/net.ts`) | Which computer a match is joined at and its packets go to. A match nobody has proven is listed and cannot be joined |
| WASM-4 netplay (`apps/wasm4/net.ts`) | Which computer in a room is the host: a new room's code carries the start of its key. A code without one goes by who says first that it hosts |

In Buzz and Wire the user may go on with a computer that proved nothing: the app
asks, and the yes is for that key on that one connection. Folder sync, devices,
YoreLink, Calendar, News and DOOM have no such question.

A name that somebody gave themselves is shown in a question or a notice through
`shownName` (`sdk/std/shown-name.ts`): one line, nothing unseen, not too long.
What is stored or sent on keeps the name as it was written.

What is open to everybody stays so: a shared folder can still be used by a computer
that proved nothing.

A service that acts on whose computer a peer is calls `installPeerProof` on its
room, and gates on `keyOf` at the moment it acts. A program does the same with
`peerKeys(room)` (`sdk/net/peer-keys.ts`) and its room of `sdk/net/rooms.ts`; for an
app in a worker the page proves and the worker is told.
