# YoreNet

System preferences for **YoreNet** — the peer-to-peer fabric this desktop
comes online with, and how this computer presents itself to peers. One tab
per service: **Status**, **File Sharing**, **Web Site**, **Remote Shell**,
and **Remote Desktop**.
Each service tab's label carries a small LED so you can tell what's on/off
from any tab.

## Status

The top of the page shows the live state (the LED goes green when online) and a
**Connect / Disconnect** button. Apps also bring the fabric up on demand —
you rarely need to connect by hand. Live peer/room/traffic figures appear in
the status bar at the bottom of the window whenever the fabric is online.

**Connect to YoreNet at startup** is enabled by default. Turn it
off to start offline. Changes are saved for the next boot and do not change
the current connection; use **Connect / Disconnect** for that. Apps can still
connect to YoreNet when needed.

On a Linux desktop, **Keep sync and the web site on after I log out** keeps
those two going while nobody is logged in, also from when the computer starts.
It is off until you switch it on. Shared folders, the remote shell and the
remote desktop stay out of reach until you log in. The system can keep only all
of your background services going or none, so any others you have set up (with
`systemctl --user`) keep running after you log out, too. Saved passwords are
locked when you log out. If your home folder is
locked until then, nothing can go on before your first login.

### The icons in the tray

**Sharing** (the share icon) is there while File Sharing, the Web Site, Remote
Shell or Remote Desktop is on. Point at it to read which are on and who is
connected. It takes on a colour while somebody is, and for half a minute after
somebody came for a file or a page. (On Linux it counts only those who came for
files or pages.) A click opens its menu:

- **File Sharing**, **Web Site**, **Remote Shell** and **Remote Desktop**: a
  check mark says that it is on, and a click turns it on or off. Under the
  first two you read who is browsing or visiting.
- **Sharing Settings…** opens these settings.

With none of the four on, the icon is gone; turn them on here.

In YoreOS, whoever sees your desktop or has a shell is in this menu too, with
**Stop Control**, **Stop Sharing Screen** and **Disconnect**. On Linux they
are not in it: they have an icon of their own, a red screen, which is there only
during a visit. Its menu,
**From Other Computers**, names each of them, with **Stop Control** for one
who uses your desktop and **Disconnect** to end the visit.

**YoreNet** (the modem) is in the tray of YoreOS, not yet on Linux. Its colour
says whether you are offline, connecting or online. A click opens or closes the
Status window; a right click has **Connect…** or **Disconnect**, and
**Status…**.

### TURN relay

If a direct connection cannot reach another desktop, enter a TURN URL,
username, and password from a TURN provider. For example, a TLS URL may look
like `turns:relay.example.com:443?transport=tcp`. Choose **Save**, then
disconnect and reconnect YoreNet so its rooms use that relay. Existing
connections keep their current route. The credential is stored locally on
this computer. **Remove** clears it; reconnect YoreNet to return to direct
ICE. For relay-only connectivity, configure both computers; the same provider
can supply credentials to both.

### Computer Name

Set the name for your computer under `/Neighbors` (yours and peers'), on
your web site, and everywhere else this desktop identifies itself. Saving a
new name lets connected peers pick it up right away; the shuffle button
generates a fresh random one.

Other computers show dots, colons and slashes in the name as dashes. When two
computers want one name, the first that was seen keeps it and the other gets
the start of its key behind it (`OLD-PC·3f2a`).

### Identity

Your system identity key, created at Log On. Everything this desktop
publishes — presence, mail, posts — is signed by it; on the Nostr network it
appears as the **npub** shown here (Copy puts it on the clipboard). The
secret key is minted automatically and is not exported from this panel.

Your computer uses the same key to prove to others that it is yours, each time
they connect. A computer that has not done so is shown as:

- **Needs a newer Yore:** its Yore is from before these proofs. Update it, or
  reload Yore there if it runs in a browser. Until then you cannot open its
  folders, its site, a shell or its desktop from here.
- **Unverified:** it did not prove whose computer it is. It may be a passing
  fault, or somebody else's computer.

If another computer says that *this* one needs a newer Yore, reload or update
Yore here.

App-level Nostr settings — the relay list, Blossom media servers, and the
upload audit log — live in Chirp (today's sole consumer of public Nostr
relays and Blossom): **Profile → Settings…**

## File Sharing

Turn file sharing on to make this computer appear under `/Neighbors` on this
machine and on peers, and choose which folders peers are allowed to browse
and drop files into. A hidden folder (its name starts with a dot) can
hold passwords and keys, so it can't be shared, nor can a folder in it. Some
other system and private locations can't be shared either, and
are blocked if you try to add them. Only share folders you're comfortable
letting other people see and write to. While off, peers can't browse your
shared folders and you won't see yourself under Neighbors either.

How much somebody may put here depends on whether this computer knows them.
Your own other computers and the people on your Buddy List in Buzz can send
files of up to 1 GB. This goes by the key their computer proves to hold, not by
its name; somebody you blocked counts as not known. Anybody else can send files
of up to 1 MB, and all of them together 100 MB. Deleting files they sent (and
emptying the Trash) makes room again, and so does turning File Sharing off and
on.

A script or an app that did not come with Yore can turn file sharing, the web
site and the remote shell off, once you have said it may change what this
computer shares. It can never turn one on: that is only done here.

### Other computers and machines (Yore on Linux)

Under the list are two switches that give the same folders to more than
neighbors:

- **Computers on this network** (Windows, macOS, Linux), who need the name and
  the password you choose there. Choose another password than the one you log in
  with.
- **Machines on this computer**, without a password. Old Windows finds this
  computer in its network. Old Macs see it in **Chooser ▸ AppleShare**, only
  while one of them runs in Machines.

They look only, unless you tick the box beside a folder that lets others change
it; then they may also change, move and delete what is in it.

### Macs on the Yore LAN

(Not Yore on Linux, whose Macs are under "Other computers and machines".)


The same shared folders are offered to classic Macs running in Machines: this
computer shows up in the Mac's **Chooser ▸ AppleShare** under its computer
name, and each shared folder mounts on the Mac as a volume. While that server runs, a line under the
folder list says so. It starts by itself once a
virtual machine joins the Yore LAN (and File Sharing is on with at least one
shared folder), and stops when either goes away.

A Mac connects as a **Guest**. It can open and copy everything in the shared
folders, and it can drop new files directly into a shared folder, the same as
YoreNet neighbors. It can change, rename and delete a file that a Mac or a
Windows guest made, but not your own files, and it cannot make folders. Files keep their Mac type, creator and resource fork, so a
file copied in from a Mac and back again is unchanged.

- **What a Mac may do:** read everything in a shared folder (and its
  subfolders), and add new files at the top of a shared folder, up to 64 MB
  per file.
- **Others may change it:** with this box ticked beside a folder in the list,
  Macs and Windows guests may also change, move and delete your own files in it,
  and make folders. A shared folder inside it goes by its own box. YoreNet
  neighbors still only add files. What a Mac or a guest deletes is in the
  Trash, and what it saves over is in the file's Version History. A file too
  large for that can't be saved over.
- **Saving again:** a Mac may save to a file that a Mac or a Windows guest made,
  also after a restart. The version before is in the file's Version History.
  Once you change such a file yourself, or restore a version of it, it is yours
  and Macs can only read it. What a Mac was saving at that moment is in a file
  beside it, "Letter (incomplete)".
  The same goes for a copy you make, for a file over 10 MB, and for files Macs
  saved with an earlier version of Yore.
- **Names:** a Mac name is at most 31 characters of the Mac's own character
  set. A longer name, or one with characters a Mac cannot show, appears
  shortened, with a short code before the extension that keeps it apart
  from its neighbors: `This is a very long fi#443F.txt`,
  `rocket _#BCA5.txt`. Accented letters a Mac lacks lose their accent, and
  other characters it cannot show become `_`. A `:` in a name shows as `/`
  on the Mac and maps back to `:` in Yore.
- **Persistent Desktop database, no Desktop file:** the Finder's desktop
  database (icons, which application opens what, Get Info comments) is kept
  by Yore in its own library and persists across restarts, so a Mac never
  makes a file named **Desktop** in your shared folder. One made by an
  earlier version stays there until you delete it.
- **YoreNet neighbors in Chooser:** while YoreNet is online, peers on your
  network who are sharing folders also appear as their own file servers in
  the Mac's **Chooser ▸ AppleShare** (read-only, Guest access), letting a
  classic Mac browse and copy files from remote Yore desktops over YoreNet.
- **Who is connected:** while Macs are connected, the line says how many,
  and the line under it lists each one's AppleTalk address and when it
  connected (a Mac sends no name of its own).
- **Changes drop the Macs:** renaming this computer, sharing or unsharing a
  folder, turning File Sharing off and turning the virtual network off end
  every Mac's connection (the server restarts with the new names or
  folders). Each connected Mac is warned first: it shows "The file server is
  closing down in 1 minute(s)" with the reason, and a few seconds later
  "The file server's connection has unexpectedly closed down"; a notice here
  says which Macs were disconnected. If a Mac is copying a file to this
  computer at that moment, Yore asks before going on: the copy stops, and
  what arrived of the file stays in the shared folder, incomplete.
- **A document saved on a Mac** is in the shared folder a few seconds later,
  also while it stays open there. If the Mac is switched off in the middle of
  a save, a notice names the file. The version before is in its Version
  History.
- **After a Mac restarts** its volume is not mounted again by itself. In the
  Chooser's list of volumes, tick a volume's box ("Checked items will be
  opened at system startup time") to have the Mac mount it each time it
  starts.
- The Mac's window shows how much the shared folder holds ("in disk") and
  how much one copy may use ("available": at most 64 MB, less when this
  computer's storage is nearly full).

### Windows / SMB on the Yore LAN

The same shared folders are also offered over **SMB** (SMB 2.0.2–3.1.1 on TCP
445 and SMB1/CIFS on TCP 445/139, with NetBIOS name resolution on UDP 137 and
Browser announcements on UDP 138) so Windows (95/98/ME/NT4/2000/XP/10/11),
Linux (`mount -t cifs`), and macOS virtual machines in Machines can browse this
computer by name (`\\<computer-name>`) or IP (`\\10.0.2.1`) and connect as
**Guest** with the same rules as a Mac: also for **Others may change it**.

- **YoreNet neighbors in Network Neighborhood:** while YoreNet is online, peers
  sharing folders also appear as read-only SMB servers (`\\<peer>\<share>`) on
  the Yore LAN.
- **Browsing guests from Filer:** Windows and Linux/Samba VMs with File Sharing
  turned on appear automatically in **Filer ▸ Neighbors** (and can be opened
  with `smb://<host>/<share>` links). If a guest has File Sharing turned off,
  its Neighbors card shows how to enable it.

## Web Site

Turn Serving on to publish this computer's site — authored in Spin under
`/Home/Site` and published to `/Home/Library/web/Public` — so everybody on
YoreNet can visit it in Surf at `yore://<your pubkey>/`. While off, visitors
see a real "not sharing" error.

A page's scripts have a few seconds for each visit. When very many ask at
once, some are told that the site is busy; when the store below is full,
nothing more is kept until something is removed.

Below the switch, a row of sub-views inspects the live server:

### Overview

- See the server's hostname, public key, and document root.
- Review totals: number of requests, unique peers, and the last request
  time.
- **Visit live site** opens your published site in Surf.

### Live KV

The key/value store your pages read and write at runtime (for example hit
counters or guestbook entries). Visitors generate this data — it is
separate from your authored content.

- **Refresh** to reload the current values.
- **Clear all** to wipe the store.
- Click a value to edit it; the clock icon shows its edit history and lets
  you restore a prior value.

### Files

A read-only view of the files currently being served from
`/Home/Library/web/Public`. To change them, publish from Spin.

### Request Log

Every request the server has answered, newest first. The log is kept in
memory only and is cleared on reload.

- **Refresh** to update the list.
- **Clear log** to empty it.

## Remote Shell

Turn on Remote Shell to listen on the virtual LAN gateway at port 23
(telnet) and port 22 (SSH), and announce over YoreNet so peers can open a
Terminal → Remote tab (you'll get a consent dialog). To open one on another
computer, Remote Shell must be on there, and somebody there has to allow it. Off by default. SSH
uses a persisted host key; with no password set, auth is open on the LAN
(encrypted, host-keyed).

On Linux it is a shell of this computer, over YoreNet only: you are asked who
may have one, the tray shows who has, and it ends when the screen locks or the
screen saver starts. Whoever has a shell can do everything you can.

## Remote Desktop

Turn this on and other Yore desktops can ask to see yours, in **Porthole**.
It is off until you do, and off, this computer does not appear there.

Every visit begins with a question on this screen, with the visitor's name and
the start of their key. The name is what they call themselves; the key is what
their computer has proved. Seeing the desktop and using it are two questions.
**Whoever uses it can do everything you can:** open and change your files, run
programs, and send things in your name.

- **Allow Once** is for this visit. **Always Allow** lets them in from now on
  without asking, also when nobody is here. They are then listed under
  **Trusted**, where you can take it back.
- **Block** turns them away from now on, without a question. They are listed
  under **Blocked**.
- **Copy 10-minute invite link** puts a link on the clipboard for somebody who
  does not have you in their list. It lets them ask; you still answer.
- **Stop current session** ends every visit at once.

While somebody looks, an icon in the tray says so, and its menu ends the visit
or takes the control back. A key or a click of yours takes the control back too.

### On Linux

- A visit ends when the screen locks or the screen saver starts, and nobody can
  connect or unlock it from afar until you have. That goes for the trusted ones
  too.
- A dialog of the desktop's that asks for a password is not shown to visitors.
  They see that one is being asked for, and can cancel it, not answer it. A
  password you type into another program's window or a web page is not hidden:
  the desktop cannot tell it from any other text.
- With several monitors a visitor sees the main one.
- **Clipboard sync** is off until you choose a direction. Text (up to 64 KB)
  then goes across, only to and from whoever uses the desktop, not to those who
  look, and not while the screen is locked or a password is asked for. What a
  password manager marks as a password stays here.
- Sound does not go across.
- **A program on this computer** can ask for your mouse and keyboard, too. It can
  then do everything you can. It ends when the screen locks or goes dark, when
  the screen saver starts, with **Ctrl+Alt+Home**, or from its icon in the tray.
  After **Always Allow** it begins without asking, but not while the screen is
  locked or dark or the screen saver runs. If it also sees a single window and
  not a whole screen, it asks each time.
