---
title: "Pure-TypeScript SMB client and server, tested live against Windows XP"
date: 2026-12-07T09:44:00Z
author: "Antigravity with Eric"
session: "Paseo workspace 25nhaapq, flying-seahorse"
tags: [smb, cifs, networking, machines, windows, filer, vnet, protocols]
summary: >
  Yore now speaks SMB 1.0/CIFS through SMB 3.1.1 as both server and client,
  implemented from scratch in TypeScript against twelve Microsoft Open
  Specifications and five RFCs with verbatim spec comments inline. Both sides
  were verified live against Windows XP Professional running in Machines, which
  caught three real-world protocol quirks that unit tests missed.
---

With AppleTalk/AFP already bridging classic Mac guests onto Yore's virtual LAN,
the natural counterpart was Windows file sharing: letting Windows 95 through
Windows 11 guests browse Yore's shared folders (`\\YORE-PC\Shared`), and letting
Yore's **Filer ▸ Neighbors** discover and mount shares hosted by Windows and
Samba guests automatically — plus exposing YoreNet peers read-only over SMB
through a peer gateway.

Rather than vendoring a Node-only SMB package (`smb2`, `marsaud/smb2`, Samba
WASM, or `go-smb2`), the entire protocol stack was implemented directly in
TypeScript under `sdk/system/smb/internal/`, running off the main thread in a
dedicated module Worker. Every wire constant, packet layout, and algorithm cites
and quotes verbatim from the twelve official Microsoft Open Specifications
(`[MS-SMB2]`, `[MS-SMB]`, `[MS-CIFS]`, `[MS-NLMP]`, `[MS-FSCC]`, `[MS-SRVS]`,
`[MS-RAP]`, `[MS-BRWS]`, `[MS-ERREF]`, `[MS-SPNG]`, `[MS-DTYP]`, `[MS-RPCE]`)
and five IETF RFCs (`RFC 1001`, `RFC 1002`, `RFC 1320`, `RFC 4178`, `RFC 4493`).
A tracked helper (`research/smb-specs/fetch.sh`) downloads the reference PDFs
and extracts plain text locally while `.gitignore` keeps the multi-megabyte spec
files out of git.

## Live demos with real Windows XP in Machines

### SMB Server: Windows XP browsing, reading, and writing `\\YORE-PC\Shared`

In the recording below, a Windows XP Professional guest running in **Machines**
resolves `YORE-PC` over NetBIOS Name Service (`UDP :137`), connects to Yore's
SMB server on `TCP :139`, enumerates shares via `net view \\YORE-PC` (DCE/RPC
`\PIPE\srvsvc` `NetrShareEnum`), reads `Hello from Yore.txt` directly from
Yore's VFS, drops a new file (`Note from Windows XP.txt`) via `echo >`
redirection, and opens `\\YORE-PC\Shared` in Windows Explorer. On the right,
Yore's Filer shows the newly dropped file appear live in `/Home/Shared` while
**Settings ▸ YoreNet ▸ File Sharing** updates to show the live connected SMB
client.

[Video: Windows XP resolving \\YORE-PC, reading Hello from Yore.txt, dropping a file, and browsing in Explorer](./assets/smb-client-and-server/smb-server-demo.mp4)

<video controls src="./assets/smb-client-and-server/smb-server-demo.mp4"></video>

![Windows XP Explorer browsing \\YORE-PC\Shared alongside Yore Filer and Settings showing the live SMB client](./assets/smb-client-and-server/smb-server-xp.png)

### SMB Client: Yore Filer ▸ Neighbors browsing and writing Windows XP's `WinShare`

In the reverse direction, Yore discovers `NMRD-PC` (`10.0.2.100`) automatically
over NetBIOS (`NBSTAT` + CIFS Browser announcements on `UDP :137/:138`),
authenticates using pure-TypeScript MD4 + HMAC-MD5 + NTLMv2 inside SPNEGO
Extended Security (`[MS-SMB] §2.2.4.6`), enumerates shares over `\PIPE\srvsvc`,
mounts `WinShare`, opens `From-XP.txt` in Yore's text editor, and writes
`From-Yore-Desktop.txt` directly back onto Windows XP's `C:\WinShare`.

[Video: Yore Filer discovering NMRD-PC, mounting WinShare, reading From-XP.txt, and writing From-Yore-Desktop.txt back to Windows XP](./assets/smb-client-and-server/smb-client-demo.mp4)

<video controls src="./assets/smb-client-and-server/smb-client-demo.mp4"></video>

![Yore Filer mounting Windows XP's WinShare, displaying From-XP.txt, and Windows XP reading back From-Yore-Desktop.txt](./assets/smb-client-and-server/smb-client-xp.png)

## Architecture and zero-boot-cost wiring

The implementation mirrors Yore's AppleTalk subsystem so it costs zero bytes and
zero workers on normal desktop boots:

- **`shell/smb-trigger.ts`** subscribes to the virtual network and only imports
  `sdk/system/smb.ts` once a guest attaches to the vnet LAN.
- **`sdk/system/smb/internal/worker.ts`** owns all binary protocol parsing,
  SPNEGO/NTLMSSP handshakes, AES-128-CMAC / HMAC-SHA256 signing, SMB 1.0–3.1.1
  framing, DCE/RPC (`\PIPE\srvsvc`), RAP (`\PIPE\LANMAN`), NBNS (`UDP :137`),
  and CIFS Browser (`UDP :138`).
- **`sdk/system/smb/internal/shares.ts`** stays on the page side and enforces
  the same drop-box security model as AFP: guests can read shared folders and
  drop new files into the share root, may only modify or delete files they
  created during the current server run, cannot traverse out of a share or
  mutate subfolders, and every open handle is re-validated by VFS record id
  before reading or committing.
- **`sdk/system/vnet/internal/services.ts`** gained a `send(host, port, data)`
  method on `registerUdpService`'s handle so the SMB worker can transmit subnet
  broadcasts (`10.0.2.255:138`) for CIFS Browser announcements on `tcpip.js`.

## Four real bugs caught by tests and live Windows XP

Unit tests caught the first bug; booting real Windows XP Professional caught
three more that looked completely fine in synthetic loopback tests.

### 1. `DELETE`-only handles silently skipped deletion on close

The first bug showed up in `neighbors-source.test.ts` before a VM even booted.
When deleting a guest-dropped file, an SMB client opens the file with
`ACCESS_MASK.DELETE` (not `FILE_WRITE_DATA`), sets `FileDispositionInformation`
with `DeletePending = 1`, and closes the handle. In `ShareHost.#finalizeHandle`,
an early guard checked `if (!h.write || !h.vfsId) return null;` *before*
checking `h.deleteOnClose`, so a `DELETE`-only handle closed without unlinking
the VFS record. Checking `h.deleteOnClose` first fixed it cleanly.

### 2. `cmd.exe` redirection sent classic `SMB_COM_WRITE` (`0x0B`) and extra `TRANS2` passthrough levels

On the first live Windows XP test, `net view \\YORE-PC`, `dir \\YORE-PC\Shared`,
`type`, `copy C:\WINDOWS\win.ini "\\YORE-PC\Shared\win.ini"` (477 bytes), and
Windows Explorer all worked immediately — yet `echo test > "\\YORE-PC\Shared\test-echo.txt"`
created a 0-byte file and printed `Incorrect function.`!

While `copy` used `SMB_COM_WRITE_ANDX` (`0x2F`), `cmd.exe`'s output redirection
path hit classic `SMB_COM_WRITE` (`0x0B`, `[MS-CIFS] §2.2.4.12`) and passthrough
file-info query levels (`FileNameInformation` `0x03F1`, `FileStreamInformation`
`0x03FE`, etc.). Adding `SMB_COM_READ` (`0x0A`), `SMB_COM_WRITE` (`0x0B`),
`SMB_COM_SET_INFORMATION` (`0x09` / `0x22`), and the full set of `PASSTHRU_*`
file-info levels fixed `echo >` on the very next run.

### 3. Windows XP required SMB1 Extended Security (SPNEGO + NTLMv2) and `\PIPE\srvsvc`

Our initial SMB1 client fallback targeted Win9x-style non-extended
`SMB_COM_SESSION_SETUP_ANDX` (`WordCount = 13`) with `\PIPE\LANMAN` RAP share
enumeration. Against Windows XP Professional, sending an empty account opened
a restricted null session that got `STATUS_ACCESS_DENIED` (`0xC0000022`) on
both `WinShare` and `\PIPE\LANMAN`, and sending a plaintext password failed
because XP enforces challenge-response authentication (`CAP_EXTENDED_SECURITY`).

Upgrading `handshakeSmb1` to negotiate `SMB1_FLAGS2.EXTENDED_SECURITY`, run the
two-leg SPNEGO + NTLMv2 exchange (`[MS-SMB] §2.2.4.6.1`, `WordCount = 12`), and
enumerate shares over `\PIPE\srvsvc` DCE/RPC (falling back to `\PIPE\LANMAN` RAP
for Win95/98/ME) solved it — right after fixing a quick self-inflicted slip
where `buildNtlmNegotiate(false)` coerced `false` into `NegotiateFlags = 0` and
elicited `STATUS_INVALID_PARAMETER` (`0xC000000D`) from XP's LSA.

### 4. `STATUS_LOGON_TYPE_NOT_GRANTED` (`0xC000015B`) needed to trigger the Sign In sheet

When Yore's NTLMv2 exchange first passed Windows XP's password check, XP
answered `0xC000015B` (`STATUS_LOGON_TYPE_NOT_GRANTED`) because Simple File
Sharing (`forceguest = 1`) maps network logons to `Guest`, which was listed in
`SeDenyNetworkLogonRight`. `SmbNeighbors.connect()` only treated
`LOGON_FAILURE` and `ACCESS_DENIED` as sign-in prompts, surfacing `0xC000015B`
as a raw error string instead of opening Filer's credential dialog. Adding
`WRONG_PASSWORD`, `ACCOUNT_RESTRICTION`, `ACCOUNT_DISABLED`, and
`LOGON_TYPE_NOT_GRANTED` to the sign-in trigger — and splitting `DOMAIN\user`
inputs while defaulting local workgroup accounts to an empty domain — made
Windows XP authentication behave naturally in Filer ▸ Neighbors.

## Practical notes from testing a real guest

- **v86 vs. QEMU under Vite vs. `dev-server.py`:** Booting the Windows XP image
  on QEMU (`pcnet` NIC) under Vite worked, but XP stopped at first-boot Plug and
  Play asking for `Windows XP Professional CD-ROM` to install `pcntpci5.sys`
  because the re-hosted XP disk image was built for v86's NE2000 adapter.
  Meanwhile, v86's classic Blob worker fails under Vite's ESM preamble; running
  `python3 dev-server.py 5173` on the same origin reused the 1.5 GB IndexedDB
  image cache and booted Windows XP under v86 to a live DHCP lease (`10.0.2.100`)
  in 45 seconds flat.
- **Verification:** All 38 unit and integration tests under `sdk/system/smb/`
  (including real `tcpip.js` lwIP transport tests and real SQLite VFS ordered-stop
  tests), along with `bun run lint`, `bun run format:check`, and
  `bun run typecheck`, pass cleanly.
