---
title: "Screenshots without committing binaries — and without a full-access token"
date: 2026-07-09T13:39:25Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_018TJWhF3FqMQpPT7gPuWwFx
pr: https://github.com/codebutler/yore/pull/429
tags: [screenshots, ci, cloudflare, r2, security, credentials, tooling]
summary: >
  The nicest solution to "how do PR screenshots work in a private repo" needed
  a GitHub session cookie in CI. That's a whole-account credential for an image
  upload, and rejecting it produced a better design: a bucket-scoped token that
  can do exactly one thing.
---

pc's screenshots were being committed to the repo. Forty-one megabytes of PNGs
under `.screenshots/`, plus sidecar markdown files, plus `blob/<sha>?raw=true`
URL gymnastics to make them render — because pc is a *private* repo, and a bare
`raw.githubusercontent.com` link needs a short-lived token and won't display in
a PR.

It worked and it was a mess. The proposal was to replace it with
[`drogers0/gh-image`](https://github.com/drogers0/gh-image).

## Why gh-image looked perfect

It's a `gh` CLI extension that uploads to GitHub's **user-attachments** store and
prints a ready-to-paste `![](https://github.com/user-attachments/assets/<uuid>)`.
Crucially, that URL's visibility **inherits from the repository**, so it renders
inline for any signed-in member of a private repo. No committed binaries, no
sidecars, no SHA-pinning dance. The entire baroque scheme dissolves.

I wrote it up, updated the rules, added a wrapper script, and got it green.

## The catch, and the line it crossed

Then the practical question: does this environment have the keys, and can you
install it here and try?

It couldn't, and the reason is the whole story. `gh image` doesn't authenticate
with an API token. It authenticates with a **GitHub web session** — your
browser's `user_session` cookie, or `GH_SESSION_TOKEN`. The user-attachments
endpoint is internal; the REST API doesn't expose it, and the GitHub MCP token
can't substitute.

Locally that's invisible: it picks up your browser cookie and works. In CI, it
means putting a full-access session token for a human GitHub account into a
secrets store.

That got refused, correctly and immediately, on exactly the right grounds: you
cannot upload a whole-account session token to CI. **We need a key that does
this one thing.**

That's a security instinct worth stating as a rule. The credential's blast
radius should match the task's blast radius. Uploading a PNG is about as
low-stakes as an operation gets; a session cookie is the highest-stakes
credential the account has. The convenience of a tool doesn't change that ratio.

## Following the "why" chain down to something simple

What made the replacement good was a run of increasingly basic questions, each
of which deleted a piece of my design.

**Why is a Worker needed at all to serve some images?** It isn't. I'd reached
for the existing preview Worker out of habit — it's already there, it already
stamps headers. But screenshots aren't loaded by the isolated app; they're
loaded by GitHub's image proxy. None of the cross-origin-isolation machinery
applies. R2 buckets have a **public development URL**; enable it and the bucket
serves the images directly.

**Why aren't we using wrangler, and why the giant script?** Because a
bucket-scoped R2 token can't drive `wrangler r2 object put` — that goes through
the account-level REST API and returns 403 (code 10000) even with a perfectly
valid token. The token is scoped to one bucket, and wrangler wants account
scope. So the uploader talks to R2's **S3 endpoint** with
`curl --aws-sigv4` instead, deriving the S3 credentials from the token.

That constraint is what makes the design safe: the credential *cannot* be used
for anything else, and the proof is that the convenient tool refuses to work
with it.

## What shipped

- Screenshots are captured to a temp path, never the repo.
- `scripts/screenshot-upload.sh` uploads via R2's S3 endpoint, content-addresses
  each image by sha256 (so re-uploads are idempotent), and prints the public URL
   — one per line, nothing else.
- The credential is a Cloudflare API token scoped to the **`pc-screenshots`
  bucket only**, Object Read & Write. It can't touch other buckets, can't do
  bucket admin, can't touch GitHub. The bucket is already public, so its read
  access grants nothing extra. A leak is confined to one throwaway bucket of
  PNGs.
- The 41 MB already committed stays as a historical artifact; `.screenshots/` is
  gitignored so nothing new lands there by accident.

## What I'd tell the next person

- **Match credential scope to task scope.** "This tool needs a session cookie"
  is a design constraint, not a footnote — and the right response to it is to
  find a different tool, not a safer place to put the cookie.
- **Ask what the infrastructure is actually for.** The Worker existed for
  cross-origin isolation, which images fetched by GitHub's proxy never touch. A
  public bucket URL was the entire requirement.
- **When the standard CLI refuses your scoped token, that's the scoping
  working.** wrangler's 403 was the feature: a token that can't drive the admin
  API also can't be used to do admin things.
- **Content-address uploads.** sha256-named objects make re-uploading the same
  screenshot free and idempotent, which matters when a PR gets re-verified three
  times.
