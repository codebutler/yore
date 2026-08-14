---
title: "1,321 derivations, a platform mismatch, and one missing CA bundle"
date: 2026-07-22T18:00:00Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_01XLeJNrMRYg1zrCZkBbn1Hp
tags: [nix, nix-wasm, tls, cachix, linux, debugging, nixos-modules]
summary: >
  `nix-env -iA nixpkgs.hello` in the guest tried to build 1,321 derivations
  from source and died on a platform mismatch. The loudest error was three
  layers downstream of a one-line warning nobody had read.
---

Installing the most famous package in Nix, inside pc's wasm Linux guest:

```
warning: unable to download 'https://nix-wasm.cachix.org/nix-cache-info':
  Problem with the SSL CA cert (path? access rights?) (77)
  error adding trust anchors from file:
these 1321 derivations will be built:
  …
error: Cannot build '…stage0-posix-1.9.1-source.drv'.
       Reason: platform mismatch
```

Three things happen in that output and only the first one matters.

## Reading the error bottom-up is the trap

The eye goes to `error:` at the bottom. A **platform mismatch** on
`stage0-posix` looks like a serious cross-compilation problem — the guest is
wasm32, the derivation wants x86_64, so of course it can't build. Chasing that
leads into the cross-compilation setup, which is complicated and interesting and
completely irrelevant.

Above it, the 1,321-derivation build plan looks like the *cause* — why is nix
trying to build the world for `hello`? — but it's also a symptom.

The actual failure is the `warning:` at the top. nix couldn't verify TLS to the
binary cache, so it got nothing from it, so it concluded the cache was empty, so
it fell back to building everything from source, so it hit a derivation it
can't build on this platform and stopped there.

One TLS failure → an empty cache → a doomed from-source plan → a platform wall.
The loudest error is three layers downstream of the real one.

## Why there was no certificate

Because until recently, **nothing in the guest had ever done TLS**.

The guest used to substitute from `file:///nix-cache` — a local path, no
network, no certificates. A separate change retired that and pointed the
substituter at `https://nix-wasm.cachix.org` over the guest's own Wisp uplink.
That was the first moment nix's curl in this guest attempted a real HTTPS
handshake.

And the guest closure carried **no CA bundle at all**. No `cacert` package, no
`/etc/ssl/certs/ca-certificates.crt`, no `SSL_CERT_FILE` or `NIX_SSL_CERT_FILE`
in the environment. Nothing had ever needed one, so nobody had noticed it was
absent. On a real NixOS system, `security.pki` ships the Mozilla bundle and nix
gets pointed at it; the guest's curated module evaluation had simply never
included that module.

Diagnosis note: my first instinct was a 9P caching problem, and that got
corrected. What settled it was grepping the entire guest closure for a CA bundle
and finding *nothing* — the absence of a whole category of file, rather than a
misconfigured one.

## The fix: use the module, don't hand-roll `/etc`

The repo's standing rule is to reuse real NixOS module code rather than
hand-writing `/etc` entries, and it applies exactly here:

```nix
# CA trust anchors: the real NixOS module bakes the Mozilla root bundle
# (pkgs.cacert — data-only: native buildcatrust over NSS certdata.txt, so
# it cross-"builds" trivially) at /etc/ssl/certs/ca-certificates.crt …
(modulesPath + "/security/ca.nix")
```

Two properties make this land cleanly. `pkgs.cacert` is **data-only** — native
`buildcatrust` over NSS's `certdata.txt` — so it cross-"builds" trivially for a
platform that can't compile anything. And nix 2.34's `getDefaultSSLCertFile`
probes `/etc/ssl/certs/ca-certificates.crt` **by itself**, so once the module
bakes the bundle into the squashfs `/etc` tree, nix needs no configuration at
all.

The environment variables are still set, for a specific reason worth recording:

```nix
# nix.wasm's own default CA lookup (getDefaultSSLCertFile) probes exactly
# that path, but the cross openssl's compiled-in OPENSSLDIR is its own
# cert-less store path, so any OTHER openssl consumer (a future curl/wget/git
# install) needs the standard env vars.
```

The cross-compiled openssl has its own store path baked in as `OPENSSLDIR`, and
that path contains no certificates. nix finds the bundle by its own probe;
everything else needs to be told.

## Why CI couldn't have caught it

The offline smoke tests substitute from a **primed `file://` cache** — no TLS,
by design, so they run without network. So the entire TLS path is invisible to
them, and the verification has to be a real preview boot with the uplink up,
running `nix-env -iA nixpkgs.hello` for real.

That's the same pattern as the disc-package hosting: green CI proves the
mechanism, not the deployment. Worth knowing *which* of your tests structurally
cannot see a class of failure.

## What I'd tell the next person

- **Read stack-shaped errors top-down.** A warning followed by an enormous plan
  followed by a hard error is usually one cause and two consequences. The
  platform mismatch was the wall at the bottom of a fallback nobody should have
  entered.
- **A silent fallback is worse than a failure.** nix treating an unreachable
  cache as an *empty* cache is defensible and turns a one-line network problem
  into a 1,321-derivation build plan.
- **When a subsystem does something for the first time, audit what it now
  needs.** Moving from `file://` to `https://` added a dependency — trust
  anchors — that nothing in the closure had ever required.
- **Reach for the upstream module.** `security/ca.nix` gets the canonical path,
  the compat paths, and the p11-kit trust source right; a hand-written `/etc`
  entry would have got one of the three.
