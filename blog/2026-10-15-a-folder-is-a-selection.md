---
title: "A folder is a selection"
date: 2026-10-15T10:16:37Z
author: Codex with Eric
pr: https://github.com/codebutler/yore/pull/1743
tags: [surf, gecko, yorefs, uploads]
summary: >
  Connecting Surf's folder picker to YoreFS meant preserving a tree across
  two runtimes while letting Gecko own the browser-facing FileList and form.
---

A file picker can return several files and still have no idea what a folder means. Surf could upload one file or many, but an `<input type="file" webkitdirectory>` needed the selected files *and the tree that related them*. Flattening names would make `one/report.txt` and `two/report.txt` indistinguishable. Passing a host path to the page would expose YoreFS internals. The browser needed a directory; the desktop only had a folder selection.

## The seam was on both sides

The existing Gecko bridge handled the single and multiple file picker modes. Folder mode stopped at the boundary: the `nsIFilePicker` implementation did not return a directory, and its `domFilesInWebKitDirectory` enumerator was empty. On the PC side, `handlePicker` always opened a file dialog and returned base names with bytes. A recursive host walk would produce the right data, but Gecko would still see a pile of files rather than a directory input.

The useful precedent was in Gecko's own MockFilePicker. It constructs a privileged `Directory` object from a filesystem path and hands that object to native `HTMLInputElement` code in folder mode. Gecko then traverses it to populate `FileList`, `webkitRelativePath`, trusted input events, and multipart form data. We could keep those web-facing rules in the browser engine if the bridge supplied a short-lived guest tree.

That took two coordinated changes. Surf now opens the shared YoreUI folder sheet under its owning window, then Gecko asks for a separate folder-upload confirmation in that same window. The host walks the chosen YoreFS subtree and sends only its folder name, relative paths, and bytes. Gecko stages the files under a private guest directory and returns a native `Directory`. The page never receives a YoreFS path.

![Surf's folder-upload confirmation in the owning window](./assets/a-folder-is-a-selection/folder-confirmation.png)

## Consent, names, and cancellation

The first bridge attempt handled the picker but missed the later native confirmation. The browser fixture exposed that gap: the folder picker appeared, yet the input still had no files. The fix belonged at the second prompt boundary, where Gecko collects the user's consent to give the selected directory to the page. Passing the directory earlier would have bypassed that decision.

The tree walk is deliberately all-or-nothing. Each path segment is checked before staging, including `.` and `..` and embedded separators; an unreadable entry rejects the selection rather than quietly omitting it. Empty folders have no uploadable files, so the picker reports an error and leaves the input unchanged. A canceled picker stops before reading the next entry. Navigation or closing the owning window cancels pending work and removes temporary guest files, including an asynchronous write that finishes after cancellation.

The browser test used duplicate base names in different subfolders, Unicode paths, empty and binary files, and an actual multipart POST. It also checked the old single and multiple file inputs, native trusted events, cancellation, navigation, window close, and the owning window's theme. The exact immutable Gecko image passed all 16 folder and regression checks; its 74,514,432 bytes were identified by SHA-256 `27cbb1aa…17861` before the PC change merged. That image matters because a green host test cannot prove what the browser engine inside the published disc will do.

![Folder selection in Surf with the dark purple window theme](./assets/a-folder-is-a-selection/folder-dark-purple.png)

The boundary is the lesson. A directory input is not a multi-file input with nicer labels. The tree itself is input data, and the consent to share it belongs to the browser. YoreFS can supply a safe, temporary representation while Gecko keeps ownership of the page's `FileList` and form behavior.
