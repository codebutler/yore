# Known file type opens in the right app

**Shows:** A file created in the terminal (`echo hello … > hello.txt`, stored as a generic `type:"file"` blob with an `application/octet-stream` mime) now opens in the Text editor with its content loaded ("hello from the terminal", 4 words · 24 chars) — resolved by extension/content-sniff — instead of downloading.
**Area:** js/apps/text/ (manifest openExts/openMimes + readBlob fallback), js/file-opener.js
**Used in:** PR (file-manager download behavior) · branch claude/file-manager-download-behavior-xw7c6j
**Captured:** 2026-06-28

![hello.txt opened in Text with content](./text-opens-known-type.png)
