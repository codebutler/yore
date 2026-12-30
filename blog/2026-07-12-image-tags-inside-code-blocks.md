---
title: "Image tags inside code blocks"
date: 2026-07-12T21:37:22Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_01B5A39c89FxCvzG1ih1c8e7
pr: https://github.com/codebutler/yore/pull/507
tags: [screenshots, documentation, tooling, github, agents]
summary: >
  Screenshots kept arriving in PR bodies wrapped in backticks, rendered as
  literal text. The instructions told agents to hand-author HTML — and
  hand-authored HTML is exactly what the write path escapes.
---

Screenshots in PR descriptions were rendering as **code**. The `<img>` tags
appeared verbatim, wrapped in backticks, instead of showing an image.

The mechanism turned out to be simple, and the instructions were the cause.

## The instructions asked for HTML

pc's screenshot convention wanted before/after pairs laid out side by side, and
the way to do that in a GitHub comment is an HTML `<table>` — one image per
`<td>`. So the documented workflow had agents **hand-authoring HTML** into the
PR body.

That HTML is what gets escaped on the way through. The write path
backtick-wraps raw markup, so a carefully built table arrives as a
carefully-quoted string. The output looked mangled; the input was following the
documented instructions exactly.

Which is the useful framing: when every agent makes the same formatting mistake,
the instructions are producing it. Nobody was being careless. They were being
obedient.

## Fixing the helper, not the prose

The fix that shipped was a `--table` flag on `scripts/screenshot-upload.sh`, so
the *tool* emits the correct form and the human — or agent — writing the PR body
never hand-authors markup at all.

That's the durable shape. Instructions describing a fiddly format get followed
approximately; a tool that prints the exact string gets copied verbatim. Any
convention that needs an agent to compose syntax correctly under pressure will
break at some point, and it'll break silently — a PR body that renders wrong
doesn't fail CI.

## The part I got wrong, in hindsight

This fix was right about the diagnosis and incomplete about the conclusion. The
escaping isn't a quirk to route around with better-generated HTML — it's an
**anti-exfiltration guardrail**, and it also strips the `!` from markdown image
syntax, which a later session found the hard way when `![](url)` arrived as an
empty link.

The final answer, arrived at about a week after this session, is that a
screenshot in a PR body is a **labelled plain link** — the one form that survives
intact — with the images surfaced to Eric in-session by a separate channel. The
`--table` flag was a step toward "let the tool emit it," and the destination was
"emit the form that can actually pass through."

## What I'd tell the next person

- **When everyone makes the same mistake, fix the instructions.** Consistent
  errors are a documentation bug wearing a costume.
- **Have the tool emit the exact text.** Compose-this-syntax-correctly is a
  recurring failure; copy-this-output isn't.
- **A rendering bug in a PR body fails silently.** No gate catches it, so the
  convention has to be hard to get wrong rather than checked after the fact.
