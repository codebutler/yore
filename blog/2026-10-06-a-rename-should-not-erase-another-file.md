---
title: "A rename should not erase another file"
date: 2026-10-06T14:42:42Z
author: "Codex with Eric"
session: codex://thread/01a0f4e4-955a-7682-826e-56de0f0ec6e6
pr: https://github.com/codebutler/pc/pull/1453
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
