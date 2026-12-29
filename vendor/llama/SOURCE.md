# llama.cpp for Butler on Linux

Butler's language models run on Linux in llama.cpp's own server
(https://github.com/ggml-org/llama.cpp), a program of its own that Butler
starts (`sdk/platform/native/linux/language-models/`). Nothing is vendored
here but the licences, which Butler's About dialog shows.

`scripts/native/linux/build-natives.sh llama` fetches the source of release
v1.2.0 at its commit, checks the archive's sha256, and compiles the server
without SSL, web page or the means to start programs, with one library per
kind of processor (`libggml-cpu-*.so`): it takes the best one the computer
can run as it starts, down to plain armv8.0 and x86-64. They go to
`usr/lib/yore/llama/` of the package.

Nothing is patched. If the server needs a change, it goes to a
`codebutler/llama.cpp` fork first and the pin moves to the fork's commit.
Never contact the upstream project.

To take another release: set `revision` and the checksum in
`build-natives.sh`, build, and look again at what
`language-models/server.ts` relies on: the options it starts the server with,
`/health`, and `/v1/chat/completions` with a JSON schema.
