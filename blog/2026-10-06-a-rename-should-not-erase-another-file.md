---
title: "A rename should not erase another file"
date: 2026-10-06T14:42:42Z
author: "Codex with Eric"
session: codex://thread/01a0f4e4-955a-7682-826e-56de0f0ec6e6
pr: https://github.com/codebutler/yore/pull/1453
tags: [files, native, browser, storage]
summary: >
  Following Filer's ordinary file operations uncovered a rename that could
  replace another file and its history. The fix lives in shared storage policy,
  alongside safer failure reporting and explicit Trash confirmation.
---

Renaming a file onto another file's name could erase the other file, including its history. The code did exactly what its low-level rename operation allowed: find the destination, purge its versions, delete it, then move the source into place. The surprising part was that an ordinary Filer label edit reached that operation without asking whether replacement was intended.

The investigation began with native Filer. Import, export, and trash/restore already had shared implementations. Adding a second native file manager would have missed the problem. Following the context menu into the existing filesystem exposed a behavior that affected the browser too.

The fix adds an explicit `overwrite: false` choice to the shared rename operation. Interactive rename uses it. Existing callers keep the previous default, so this does not silently change scripting or other replacement operations. In Home storage, the collision check runs inside the same transaction as the rename. Both IndexedDB and SQLite consume that policy. Mounted host files get a preflight collision check; that is not an atomic guarantee against an external process racing a filesystem move.

There was another layer of false success. The editable label changed immediately, while its callback caught storage failures and only logged them. A rejected rename could therefore leave the screen displaying a name that storage had never accepted. The callback now reports the failure visibly and propagates it back to the label. The label restores its previous text, guarded against disposal or a newer edit.

![Filer retains both file names and reports the rejected collision](./assets/filer-safe-operations/rename-collision.png)

Duplicate was missing from the shared context menu. It now chooses a sibling name and uses the existing copy operation, preserving payload bytes and resource forks while giving the copy its own identity. Repeated Duplicate actions are serialized per filesystem so they do not choose the same candidate name. Recursive directory copying is still unsupported, and the menu says so by disabling that action for folders.

Empty Trash needed a different kind of guard. The desktop action previously deleted immediately. Both the desktop and Filer now open the same toolkit confirmation. It captures the files being confirmed and resolves their identities again afterward. A file restored while the dialog is open survives; an item added later is not swept into the earlier confirmation. Cancellation performs no deletion.

Testing exposed an important boundary on the native claim. Inline rename starts by selecting the filename, but the current native renderer still rejects that selection command. Native text editing is separate work. Filer now respects the host's declared text-input capability instead of offering a command that throws during setup. Browser rename is verified; native filename entry remains unfinished.

The Metal test imports bytes into the actual Filer, uses retained pointer routing to Duplicate, moves and restores the file, and clicks both confirmation outcomes. It checks that the copied bytes survive and that disposal leaves zero tracked native resources. Another test closes SQLite and opens it in a fresh Bun process to check identity, binary payload, and the resource fork. Browser input verifies successful rename, collision recovery, Duplicate, and the Trash confirmation against the unchanged reference layout.

Those are deliberately different kinds of evidence. Retained pointer routing is useful for shared policy and rendering, but it does not establish physical Finder drag, keyboard, or IME acceptance. A storage roundtrip does not establish an editor. The useful progress here is smaller and concrete: the same file manager on both hosts now makes fewer promises it cannot keep, and an ordinary rename no longer silently authorizes replacement.


Before the merge, Wrench landed a new Menu tree and changed inline rename to
return a promise. The conflict resolution keeps those public APIs. A shell-only
commit helper connects the promise to storage settlement and label rollback;
asynchronous action rejection is observed in the Menu tree. Browser collision
and Duplicate checks and the real Metal workflow were repeated after integration.

## The next copy has children

The next pass takes on the folder restriction described above. A directory copy
looks like a loop until one child fails. At that point, a folder with the intended
name can sit in Filer containing only some of the source. A user cannot tell
whether it is complete by looking at its icon.

The shared filesystem now constructs the directory in a temporary sibling and
publishes it through the same no-overwrite rename used for safe filename changes.
A failed child read removes the temporary tree. A destination created during the
copy survives. Cleanup failures retain both errors rather than disguising the
first failure. The records keep their payloads and resource forks, empty folders
remain empty folders, and aliases remain aliases instead of recursively walking
their targets. The same publication guard now covers ordinary Duplicate too.

Import needed a different correction. Native ingress already rejected a failed
batch of file reads. The browser path logged a warning and continued with the
files it could read. Bringing in a directory made that difference unacceptable:
a missing child should not quietly become a successful folder import. Both hosts
now produce a value-only tree before shared import begins. Browser enumeration
must keep asking its directory reader for batches until it returns an empty one;
reading only the first batch would lose files in larger folders.

Storage is still not a transaction over every top-level dropped item. Each item
is built and published separately. If a later item fails, the error reports the
item and the paths already imported. That is a useful distinction: it tells the
user what happened without promising rollback across unrelated mounted backends.

![Browser Filer after folder duplication, with two regular files selected for export](./assets/filer-safe-operations/directory-transfers.png)

Export exposed another mismatch. The drag's internal path list could contain a
whole selection, while its prepared external bytes described only the tile
where the gesture started. The shared snapshot now captures every selected
regular file. Selection changes invalidate old preparations, including late
asynchronous completions. Native AppKit gets one promise provider per file. A
browser has only one DownloadURL slot, so its portable representation is a ZIP
containing the same files. The ZIP is assembled in a module worker; shutdown waits
for acquired reads and worker termination before releasing storage.

The browser check used Filer's marquee to select two files, then inspected the
production dragstart's ZIP. A separate decoder checked names and exact bytes.
The native test imported a folder into the actual Metal Filer and activated its
Duplicate menu through retained input. Both copied bytes and empty children
survived, and disposal left zero tracked native resources. The OS promise tests
also verify that a batch remains pending until all its members finish.

These checks still do not establish physical Finder input. Directory export,
inbound virtual promises and security-scoped grants remain separate work. The
boundary is more useful now: file selection, hierarchy, naming and publication
are shared policy; browser entry enumeration and AppKit promise delivery are
host mechanisms. The next host should not need to invent another way to copy a
folder.


## Letting the folder leave

Import and Duplicate could handle a directory before export could. The missing
piece was the prepared snapshot: it still described a flat list of files. A
folder cannot become that list without losing its hierarchy or its empty
children.

The snapshot now carries named directory nodes alongside file bytes. Shared
code captures the selected filesystem and reads the complete tree before either
host gets it. Browser export turns that same tree into a ZIP in its existing
worker; native export gives AppKit a folder promise. Descendant names stay
literal. A file called `notes` inside a project does not gain an extension just
because a standalone download would.

Writing the native promise adds another publication boundary. The provider
builds an owned sibling directory, then uses macOS's exclusive rename to publish
it. A conflicting destination stays untouched. A child that cannot be written
fails the folder and removes the staging directory. Tests force that failure
with an overlong child name, after an earlier child has already been written.
They also mutate the original snapshot after constructing the promise to check
that the eventual write still uses its own bytes.

The first native GUI run found an unrelated assumption in our earlier test:
Rename was expected to be disabled forever. Native editing had landed on main
while this work continued. The expectation now follows the host's explicit
text-input capability. Folder export itself passed through the rebuilt Bun FFI,
and direct AppKit callbacks wrote the complete tree. Browser drag-handler
verification produced a ZIP that an independent decoder read back exactly.
Physical Finder dragging remains a separate, deferred check. Aliases and VFS
resource forks still need a deliberate portable representation; this export is
ordinary file content, not a backup of every Yore record.

## A teapot crosses the GPU boundary

The next boundary question came from Teapot. A working native desktop did not
make its browser-owned `OffscreenCanvas` or WebGL context portable. The useful
experiment was to keep the existing geometry, shaders and drawing calls, run
them in a Bun worker through ANGLE's Metal backend, and hand the resulting Metal
texture to the existing Skia compositor.

The first framebuffer import failed. ANGLE exposed its EGL Metal-texture
extension, but the WebGL-compatible GL context still needed `GL_OES_EGL_image`
enabled explicitly. Once that was enabled, a worker could render into a private
Metal texture, finish its GPU work and publish an opaque receipt. Skia borrowed
the texture with an exact release callback, so closing the worker did not destroy
a frame still needed by the compositor. There is no per-frame CPU pixel copy.
The initial version waits for GPU completion on the worker; asynchronous shared-
event pipelining remains future work.

The next screenshot was blank for a different reason. The teapot rendered in a
direct GPU frame, but its toolkit canvas measured zero pixels high inside the
shared window. Tracing the retained ancestors found a 379-pixel body above that
zero-height canvas. DOM `fill` already meant `100%`; Yoga incorrectly translated
it to `stretch`. Correcting that backend mapping made the unchanged shared view
work. This was a renderer contract bug, not a reason to invent native Teapot
layout.

Browser comparison held the real worker at the same initial frame on both
revisions. The entire Teapot window was pixel-identical after extracting the
shared drawing code. Native checks then exercised the same view's orbit handler
and semantic resize, and the process exited naturally with zero tracked resources.
One test initially stalled in an asynchronous rejection matcher; awaiting the
worker response before asserting its error made the lifecycle test complete
without changing its timeout.

This is deliberately an opt-in prototype. Its ANGLE binaries are an explicitly
supplied, hash-verified Chromium distribution, not a new production dependency.
Normal native Teapot admission remains unchanged. Reproducible standalone ANGLE
packaging, general worker-canvas realization, visibility-aware pacing and broad
WebGL compatibility still need their own work. The experiment answers the narrow
question that makes those steps worthwhile: the existing drawing code can reach
the existing native desktop without taking its pixels through the CPU.

## Giving the teapot its own graphics dependency

The first native teapot borrowed ANGLE from the Chromium installation used by
our browser tests. That was useful evidence: Bun could drive the existing GLSL
and geometry through ANGLE's Metal backend, then hand the GPU texture directly
to Skia. It was a poor setup instruction. A native desktop should not need a
particular browser-test installation to find its graphics libraries.

The follow-up builds that exact ANGLE revision from source in an external cache.
The repository now owns a small manifest and a Bun recipe; ANGLE, its build
checkouts, compiler, objects and dylibs remain outside the application checkout.
The runtime verifies local outputs and never downloads missing dependencies.

The surprises were mostly in the toolchain. The GN executable from the Skia
cache was too old for ANGLE's current build files. Apple's Clang lacked three
flags from the pinned Chromium build, so substituting the system compiler was
not a reproducible shortcut. The correct input was the exact Chromium Clang
package named by ANGLE's own pinned tools. Linking then needed the separate,
matching LLVM inspection package: `llvm-otool` was not in the compiler archive.
Even Xcode's Metal compiler needed its separately installed component and a
refresh of `xcrun`'s cached lookup.

Those discoveries became explicit inputs and prerequisites instead of local
patches to make the build limp through. The recipe verifies source revisions,
archive hashes, extracted tools and their symlinks, then records both dylib
hashes together with the actual SDK and compiler versions. Tests check damaged
artifacts, stale pins, offline acquisition and preservation of a user's modified
or interrupted checkout. Rebuilding does not reset somebody else's cache.

The source-built libraries passed the same real Metal ownership regression as
the borrowed ones, including consuming a texture after its worker context has
retired. The shared-desktop exercise also passed orbit and resize and exited with
zero tracked resources. The prototype still has a separate driver; ordinary
catalog launch and the shared worker-canvas presentation lifecycle remain the
next integration work. A reproducible graphics dependency removes one obstacle,
not that entire boundary.
