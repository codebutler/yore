# Acquiring MacinTalk files + transferring them with forks intact

This is the current blocker. Nothing downstream (census, disassembly,
harness) can start without the real binaries. The sandbox can't download them
(see HANDOFF §6), so a human or a less-restricted agent must supply them.

## What to get (minimal → full)

Minimal to start the end-to-end on one voice:
- **`MacinTalk 3`** — the synthesizer engine extension.
- **`Zarvox`** — one voice file (our target).

Helpful soon after:
- **`Speech Manager`** — the API/dispatch layer (maps how the engine is
  called); useful for understanding the synthesizer entry points.
- **More voices** — `Trinoids`, `Cellos`, `Bad News`, `Pipe Organ`,
  `Whisper`, `Bruce`, `Junior`, `Deranged`. Needed for the cross-voice diff
  (Phase 2 in `00-plan.md`) that reveals the per-voice table format.
- **`MacinTalk Pro`** — only if we later want the higher-quality voices; note
  it may be PowerPC (PEF/CFM), a different disassembly target. Start with the
  68k `MacinTalk 3` novelty voices.

## Where they live

On a System 7.x install (or the standalone "PlainTalk" / "English
Text-to-Speech" package):
```
System Folder/
  Extensions/
    Speech Manager
    MacinTalk            (original, ~SAM-era)
    MacinTalk 3          ← engine we want
    MacinTalk Pro        (faster Macs; possibly PPC)
    Voices/              ← one file per voice
      Zarvox  Trinoids  Cellos  Bad News  Pipe Organ  Whisper  ...
  Control Panels/
    Speech
```

## How to obtain

Any of:
1. **From a real Mac / existing System 7 install** — copy the files out.
2. **Emulator** — mount the PlainTalk installer or a System 7.5 image in
   **Basilisk II** or **Mini vMac**, copy the files out.
3. **Macintosh Repository** — the "PlainTalk" / "English Text-to-Speech"
   installer is archived there (search "MacinTalk" / "PlainTalk"). Download is
   blocked from the sandbox but works from a normal browser.

## THE TRAP: preserve the resource fork

Classic-Mac files keep ~all their content in the **resource fork**. A plain
copy/upload to a non-Mac filesystem (or most chat/file tools) **drops the fork
and yields a 0-byte data fork** — i.e. useless. You must transfer in a
fork-preserving container. Pick one:

- **MacBinary (`.bin`)** — bundles data+resource fork+Finder info into one
  flat file. Best. (macOS: `macbinary encode file -o file.bin`. Many archivers
  and Stuffit produce/consume it.)
- **BinHex (`.hqx`)** — ASCII, fork-preserving; classic and very safe.
- **Raw resource-fork dump** — on macOS:
  `cp "MacinTalk 3/..namedfork/rsrc" MacinTalk3.rsrc`
  (also grab the data fork if non-empty). Our `census.py` reads a raw `.rsrc`.
- **A `.sit`/`.dsk`/`.img`** that already contains them, forks preserved.

Avoid: dragging into Slack/email/Google Drive without zipping a fork-aware
archive first; `scp`/`rsync` between non-Mac hosts; anything that "just copies
the file".

### Quick sanity check before sending
A real `MacinTalk 3` is tens–hundreds of KB and its **resource fork is
non-empty**. If your extracted file is 0 bytes or a few bytes, the fork was
lost — redo with a MacBinary/BinHex container.

## How to get them to the agent/sandbox

- **Attach** the `.bin`/`.hqx`/`.rsrc` directly in the session, OR
- **Commit to a branch** in `codebutler/pc` (raw GitHub fetch works from the
  sandbox). Keep them on a research branch only — do NOT merge Apple/SoftVoice
  binaries into a public/shipping path (licensing; see HANDOFF §5). A good
  home: `research/macintalk/samples/` on the research branch, fork-preserving
  container committed as a binary blob.

## Verify on arrival (agent side)

```
python3 census.py MacinTalk3.rsrc Zarvox.rsrc
```
Expect a non-trivial resource map (CODE 0 jump table + CODE 1..n code in the
engine; a voice descriptor + custom data tables in the voice). If you only see
empty/odd resources, the fork didn't survive transfer.
