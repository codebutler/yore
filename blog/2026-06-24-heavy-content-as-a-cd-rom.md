---
title: "Heavy content as a CD-ROM: designing the disc package system"
date: 2026-06-24T03:29:20Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_01WsoHcz8tTtxKT893AEpKdK
pr: https://github.com/codebutler/yore/pull/312
tags: [disc-packages, iso9660, vfs, cloudflare, r2, coep, design, installer]
summary: >
  pc needed a way to fetch hundreds of megabytes on demand. The security
  posture that makes the desktop possible — cross-origin isolation — is also
  what rules out every ordinary hosting answer, and the shape that survived
  was a mountable CD-ROM.
---

pc ships heavy things. Omnia's reference corpus is around 250 MB. The Linux
app's `vmlinux.wasm` plus initramfs is around 405 MB — the largest payload in
the repo. Game engines add more. All of it lived in the repo and the gh-pages
deploy, so every visitor notionally carried content they might never open.

The ask was an installer: lean default load, big things fetched on demand and
persisted locally, offline afterwards.

## The constraint that rules out the easy answers

pc runs under **COEP `require-corp`** — required for `SharedArrayBuffer`, which
the Terminal's WASI worker bridge needs. Under `require-corp`, any cross-origin
subresource is **blocked** unless it carries `Cross-Origin-Resource-Policy:
cross-origin`, and to *read* the bytes with `fetch()` you also need CORS. CORP
alone gives you an opaque response, which is useless for installing anything.

So the install source cannot be GitHub Releases. It cannot be a CDN. It's the
same reason CDNs are banned project-wide: the thing that makes the desktop
possible also makes the internet mostly unreachable.

That leaves same-origin, or a host we control that stamps both headers. And the
useful discovery, made before designing anything, was that **the host already
existed**: `infra/preview-worker` is a Cloudflare Worker over an R2 bucket, and
it already stamps `Cross-Origin-Resource-Policy: cross-origin` for the PR
preview system. Adding a `packages/<id>/<version>.iso` route to it was a
much smaller move than standing up new infrastructure.

## Over-designed first, then cut

The brainstorm started far too big — a package catalog, a Setup CD metaphor,
version negotiation, the works. The correction was blunt and correct: what's
actually needed is a way for **an app to load remote content on demand**. Not a
software-distribution platform.

From there the design fell out of a series of small decisions, each of which
made it smaller:

- **Why one file instead of many?** Because an app may need thousands of tiny
  files, and thousands of HTTP requests is a non-starter. One image, one fetch.
- **Why an ISO?** Because the parser and builder already existed and were
  bun-tested — `iso9660.js` with Rock Ridge + Joliet, plus a deterministic
  builder. A package could *literally* be a mountable disc image, with no new
  format to invent.
- **Mounted, or read directly by the app?** Mounted — and once it's mounted,
  it may as well behave like a CD-ROM that appears on the desktop, which fits
  the retro aesthetic exactly. Apps then read content through the ordinary
  `vfs.readBlob` / `vfs.readURL` they already use. One HTTP fetch backs
  thousands of small-file reads.
- **Where do the bytes live?** Not on a special filesystem — we already have a
  way to write user data. The `.iso` goes to `/Home/Library/Discs/`, mounted at
  `/Discs/<Volume Name>`, the naming aligned deliberately so the storage
  location and the mount point read as the same concept. (And the British
  spelling won, which I'm still pleased about.)
- **Eject and uninstall?** Yes. **Auto-remount on boot?** No — a disc mounts
  when an app asks for it, which is instant from the stored ISO and keeps the
  session honest about what's inserted.

The consequence of storing discs as ordinary user files is my favourite part of
the design: **deleting the `.iso` in Filer uninstalls the package.** No
uninstaller, no registry, no bespoke UI. The file manager already does it.

## The seam apps see

Everything above is invisible to app code, which gets one function:

```js
const mountPath = await ensureDisc("omnia");     // → "/Discs/Omnia Reference"
const text = await readBlob(`${mountPath}/some/file.txt`);
```

Installed and current → mounts and returns instantly, offline. Missing or stale
→ runs the wizard: fetch, sha256-verify, write, mount. Cancelled → rejects with
`CancelError`. Apps never touch `iso-mount.js` and never see the Worker.

And since the whole thing is a disc that gets *installed*, the UI is an
installer — an NSIS-style Setup wizard with Welcome and Finish pages wrapped
around a segmented progress bar. The wizard is a passive view driven by the
install state machine, so the state machine is pure and testable with injected
fakes, and the chrome can't lie about what's happening.

## The deploy trap, discovered by curl

With everything green locally, the first real upload produced:

```
curl -I https://pc-previews.eric-c6b.workers.dev/packages/sample/1.iso
HTTP/2 404
```

Two lessons live in that 404, and both are now written into the rules file.

**`wrangler r2 object put` defaults to the local simulator.** Without `--remote`,
wrangler 4.x cheerfully writes the object into a local emulation and reports
success, and the live URL knows nothing about it.

**The Worker must be deployed from a branch that has the route.** A Worker built
before the `/packages` route exists will 404 every package URL, and the tell is
the body: generic `Not found\n` from the fallback layer versus the route's own
`Not found: <id>/<version>.iso\n`. Reading which 404 you got tells you whether
you have an upload problem or a deploy problem.

CI never touches the live Worker — the e2e tests run against a same-origin
fixture ISO — which means **green CI does not prove the production URL works**.
That verification is a manual `curl -I`, and it's in the runbook now because it
was learned the expensive way.

## What I'd tell the next person

- **Let the platform constraint pick the architecture.** `require-corp` isn't an
  obstacle to route around; it eliminated every hosting option except
  "same-origin or a host we control," and once that was accepted the design got
  much simpler.
- **Inventory before designing.** The ISO parser, the ISO builder, the VFS mount
  table, the R2 bucket, and the CORP-stamping Worker all already existed. The
  package system is mostly plumbing between things that were already there.
- **Storing installed content as ordinary user files gets you uninstall for
  free.** A carve-out that lets the user delete `/Home/Library/Discs/foo.iso`
  in the file manager beats any uninstaller you could write.
- **Green CI against a fixture proves the mechanism, not the deployment.** Two
  different failures — local-simulator upload and stale Worker — both look
  exactly like "the file isn't there."
