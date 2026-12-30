---
paths:
  - "sdk/system/smb.ts"
  - "sdk/system/smb/**"
  - "shell/smb-trigger.ts"
  - "research/smb-specs/**"
---

# SMB — pure-TS protocol engine, verbatim spec comments, and no guest detection

The desktop is an SMB file server on the Yore virtual LAN: Windows (95/98/ME/NT4/2000/XP/10/11), Linux (`mount -t cifs` / Samba), and macOS guests in Machines see it via NBNS (`UDP :137`) and CIFS Browser (`UDP :138`), and mount shared folders over SMB 2.0.2–3.1.1 (`TCP :445`) or SMB1/CIFS (`TCP :445` and NetBIOS Session `TCP :139`). Online YoreNet peers with shared folders appear alongside it as read-only virtual SMB servers (`internal/peer-gateway.ts`). In the other direction, Windows and Samba guests with File Sharing on appear in **Filer ▸ Neighbors** (`internal/neighbors-source.ts`) and via `smb://` links (`sdk/system/neighbors.ts` `smbPath`).

## Reference specifications & verbatim comments

- Official specifications are fetched via `research/smb-specs/fetch.sh` (Microsoft Open Specifications `[MS-SMB2]`, `[MS-SMB]`, `[MS-CIFS]`, `[MS-NLMP]`, `[MS-SPNG]`, `[MS-FSCC]`, `[MS-SRVS]`, `[MS-RAP]`, `[MS-BRWS]`, `[MS-RPCE]`, `[MS-DTYP]`, `[MS-ERREF]` plus RFCs 1001, 1002, 4178, 6762, 6763). Downloaded `.pdf`/`.txt` files are gitignored; `fetch.sh` and `README.md` are tracked.
- Every wire struct, status/flag constant, and multi-step protocol algorithm in `sdk/system/smb/internal/` carries verbatim comments quoted from the official spec with section citations.

## No guest detection, no driving the guest

- Nothing in `sdk/system/smb/` or `sdk/system/vnet.ts` sniffs which guest OS is running. The service starts lazily when ANY guest attaches (`shell/smb-trigger.ts`) and answers whoever speaks SMB1/2/3, NBNS, or Browser.
- Never inject keystrokes or clicks into a VM from product code.

## Where the pieces live

| Piece | File | Notes |
|---|---|---|
| Primitives & crypto | `internal/types.ts`, `crypto.ts` | NTSTATUS, FILETIME, SHA-256 / HMAC-SHA256 / AES-128-CMAC / SP800-108 KDF via Web Crypto (`crypto.subtle`), MD5 / HMAC-MD5 via vendored `@noble/hashes`, plus MD4 / RC4 / NTLMv2. |
| Auth | `internal/ntlm.ts` | SPNEGO (`[RFC4178]`/`[MS-SPNG]`) + NTLMSSP Type 1/2/3 (`[MS-NLMP]`). |
| NetBIOS & Browser | `internal/netbios.ts` | RFC 1002 Name Encoding, NBT `:139` / Direct TCP `:445` framing, NBNS/NBSTAT `:137`, Browser `:138`. |
| RPC / RAP | `internal/rpc.ts` | DCE/RPC `\PIPE\srvsvc` (`[MS-SRVS]`) + `\PIPE\LANMAN` RAP (`[MS-RAP]`). |
| Names & Shares | `internal/names.ts`, `shares.ts` | `[MS-FSCC]` path parser, drop-box `ShareHost` with use-time VFS id validation, bounded buffers (64 MiB/file, 128 MiB total, 64 handles), whole-file stores by the rule of `neighbors/internal/held-writes.ts`. |
| SMB2/3 & SMB1 | `internal/smb2.ts`, `smb1.ts`, `server-dispatch.ts` | Shared wire codecs + server connection state machines + multi-protocol `:445`/`:139` multiplexer. |
| Worker | `internal/worker-protocol.ts`, `worker.ts`, `worker-client.ts` | Dedicated module Worker (`{ type: "module" }`) running protocol parsing off the main thread, with in-process fallback for headless tests. |
| Client & Neighbors | `internal/smb-client.ts`, `neighbors-source.ts` | Unified SMB2/3 + SMB1 client, `SmbNeighbors` (`id: "smb"`, `idPrefix: "smb:"`), File Sharing Off guidance, `smb://` links. |
| Peer Gateway | `internal/peer-gateway.ts` | Online YoreNet peers as read-only virtual SMB servers (`\\<peer>\<share>`), own/peer names excluded from `SmbNeighbors`. |
| Service & Wiring | `internal/service.ts`, `wiring.ts`, `sdk/system/smb.ts`, `shell/smb-trigger.ts` | Lifecycle state machine (`smbStatus`), zero boot cost, active-write confirmation (`confirmSmbWritesStop`). |

## Security invariants

- **Authorization at use time:** `ShareHost` re-validates every open handle against the VFS by record id (exists, inside shared root, no hidden ancestor, share still live).
- **Drop-box write policy:** Guests read all non-hidden files/subfolders and create NEW files directly in writable share roots only. Pre-existing host files cannot be overwritten, renamed, or deleted, except that a file a machine made and the user has not changed may be saved to again once its old contents are in the history (`neighbors/internal/made-by-machine.ts`; the same rule and code as AppleTalk's, `HeldWrites.mayTake`); subfolders cannot be created. What a guest wrote is stored 2 s after its last write, every 10 s while it goes on, on FLUSH, on close and when the connection ends, never thrown away; the user hears of a file whose writing was cut short (`neighbors/internal/held-writes.ts`). Power Off in Machines waits for `storeSmbWrites()`.
- **No alternate data streams:** `FileFsAttributeInformation` clears `FILE_NAMED_STREAMS` (`0x00040000`) and `:stream` paths return `STATUS_OBJECT_NAME_NOT_FOUND` (while `::$DATA` normalizes to the file).
- **Zero credential logging:** Passwords, NTLM hashes, and session keys are never written to `debug.ts` or console logs.
