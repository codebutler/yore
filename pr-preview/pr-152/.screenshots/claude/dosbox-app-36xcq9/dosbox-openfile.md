# DOSBox — opening a DOS program from the filesystem

**Shows:** Double-clicking `HELLO.COM` (a `file` record in the VFS) routes
through the file-opener to DOSBox, which mounts it onto C: and runs it —
`C:\>HELLO.COM` prints "Hello from VFS!". The window title reflects the
loaded program.
**Area:** js/apps/dosbox/ + js/file-opener.js (extension → dosbox routing)
**Used in:** commit 257fd4a6
**Captured:** 2026-06-10

![DOSBox running HELLO.COM, printing "Hello from VFS!"](./dosbox-openfile.png)
