---
title: "A clipboard is not a browser event"
date: 2026-10-13T16:25:25Z
author: Codex with Eric
session: "codex://thread/01a135ff-9fb2-7600-9e3b-9d7a342af435"
tags: [architecture, native, clipboard, renderer]
summary: >
  Sharing a desktop means sharing its decisions. Moving clipboard transforms,
  appearance state, and frame scheduling above host mechanisms exposed the
  places where a browser default had been standing in for a contract.
---

A native editor could copy text perfectly and still copy the wrong thing.
`help://wren` reached the operating system unchanged. In the browser, the same
selection could become a portable web link. The difference was a document
`copy` listener: policy was attached to an event that one host would never emit.

Issue #1498 grouped that problem with appearance, scheduling, storage, and a
few quiet native gaps. The audit was useful, but it was not a specification to
implement blindly. Since it was written, the boot composition had converged,
`openExternal` had disappeared, and canvas pointer lock already refused
unsupported Skia operations. The old element-taking pointer-lock helper had no
callers. Deleting it was a better fix than building another host API around it.

## Put the decision next to the transfer

The clipboard now has a byte-transfer contract for text and PNG images. Browser
permission refusal remains an ordinary failed operation. Forgetting to bind a
host is a programming error with a named exception.

Portable-link conversion and the remembered-copy value sit above that contract.
An editor applies the same transform when it captures a selection or accepts a
paste. That includes deferred code-editor copies, where the operating-system
request must begin during the gesture even though ordered input finishes later,
and rich text, whose plain and HTML representations must agree when a bare link
is rewritten. Browser-native inputs still need an event adapter. That adapter
skips already handled transfers instead of trying to repair every editor from
a document listener.

A final native check found another browser assumption: the portable-link
formatter read `location` directly. The desktop composition now supplies its
web entry point explicitly, and the native test uses the real formatter.

The native PNG path extends the existing SDL clipboard mechanism. It neither
manufactures browser objects nor asks application code to know which renderer
is active.

## A projection cannot be the source of a preference

The browser UI service used to read `data-accent` from the document. Native kept
a separate preference cache and knew the storage key itself. The new shared
appearance service combines persisted accent policy with host observations of
color scheme and reduced motion. Both environments receive the resulting
preference source. The DOM attribute is now an output.

This needed one less glamorous change. Browser storage events report writes
from other documents; native storage notified its own writes. A service built
on those two behaviors would update on one host and wait forever on the other.
Both adapters now publish actual local mutations, and browser storage events
are explicitly tagged as external. Enumeration is a snapshot of map entries,
not a sequence of SQL `OFFSET` queries pretending to be Web Storage indices.
The service-storage contract also owns allowed stores and upload-row ID
validation, including the check the native adapter had been missing.

## Tests found an eager read hiding in a spread

The first clipboard adapter wrapped a Skia target with an object spread. That
looked harmless. Native tests immediately rejected it: the target's surface is
a getter that is only valid during painting, and spreading the object eagerly
read it during tree construction. The fix was to wrap the clipboard service
itself and leave the render target alone. A real native frame test caught what
a typecheck could not.

The default native dependency cache also failed source verification. A second,
already verified cache built the current FFI library into a temporary directory
without changing either cache. Native tests then exercised portable copy, cut,
paste, undo, font loading, and frame/resource lifetime with a controlled clipboard
boundary. The physical clipboard test could not snapshot the existing macOS
clipboard safely, so it did not overwrite it. An older Page journey also named
an app no longer in the catalog; it was not evidence against the new transfer
path.

The DOM reference comparison reported exact pixels and geometry. Browser Skia
made the behavioral difference visible: the reference left the internal link
unchanged, while the shared policy produced a portable link and remembered the
original selection. Accent and motion changes reached the same preference
source, and the existing YoreNet mock exercised offline/online transitions.
External links reach Surf; its unsupported Skia engine surface is rejected on
both revisions. Native WebRTC remains explicitly unavailable; an OS interface being present is
not proof that YoreNet can connect.

![The browser Skia desktop with purple accent and the internal link selected in Text.](./assets/host-mechanisms/skia-clipboard.png)

CI exposed a gap in the initial test selection: the executable Wren appearance
example and browser startup rollback fixtures still assumed implicit browser
bindings. The example itself was correct; its desktop needed an explicit storage
host. Rollback fixtures now account for the mechanism and preference owners,
and the unsupported-WebRTC test explicitly installs its network host. All 755
tests in those three files pass with the bindings in place, without weakening
the unbound-host checks.

The optional consolidation of native PCM producers and transactional stores
remains a follow-up. It has different lifetime and persistence risks from
removing browser defaults, and deserves its own focused migration.

The recurring lesson is small: a host should answer how bytes move, how a frame
is scheduled, or what the OS reports. It should not quietly decide what copying
a desktop link means. A successful low-level operation is only half the test.
