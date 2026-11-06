# Static native Skia ABI

`symbols.ts` derives ordinary FFI calls from the same descriptors as Bun.
`generate.mjs` produces those adapters, the format-7 manifest, and C++ wrappers
for NUL-terminated string arguments. The wrappers copy scriptc's pointer/length
strings before calling the existing ABI. Buffers preserve their byte offset and
length; explicit typed-array narrowing keeps them in scriptc's supported types.

`callbacks.ts` binds the context-bearing accessibility ABI. A replacement is
installed before the previous registration is released. Clear and host close
retire the native callback synchronously before releasing its scriptc closure.
The no-op C release functions only mark that already-completed retirement to
scriptc; they must never clear a slot containing a newer callback.

The actual native host admits one SDL window per process. The probe exercises
replacement on that host, failure at registration, idempotent callback close,
and release after host close, then requires zero remaining native handles.
It also checks raster pixels, an offset Float32Array view and string arguments.
It does not rely on the executable's exit status alone: all expected output
lines must match.

With the Task 0.3 capability probe helpers (#2334, merged upstream) also present
in the checkout:

```sh
bun scripts/native/scriptc/skia/generate.mjs
bun scripts/native/scriptc/skia/prove.mjs /private/tmp/skia-static-api
```

The builder reuses Task 0.3's verified static Skia/SDL archives and compiles the
small bridge sources serially. Its environment variables select the same
pinned toolchain and native caches as that probe. No dependency is downloaded.

The isolated ABI proof has compiled and run with pinned scriptc `dbfc88bf8d66`:
pixels, offset spans, strings, actual AppKit callback replacement/retirement,
and zero native handles all passed. Its dynamic dependencies are macOS system
libraries only. The reusable runner above still needs an end-to-end run in a
checkout containing those probe helpers; the first proof used the same sources
with an explicit scratch build and manifest.

`bindings.ts` connects this ABI to the shared Skia objects. That complete object
layer does not compile with the pinned compiler. Its coverage reaches 6,281 statements with
**18 failed statements and no skipped functions**, compared with the initial
5,546 statements, 68 failures and five skipped functions. The remaining failures
are 17 sites in the unchanged CSS parser and `Function.name` in resource-kind
diagnostics. Neither behavior was replaced or disabled to lower the count.

Numeric helpers use their actual array types, timing retains the same callback,
and byte inputs are checked before selecting their representation. Resource,
surface, picture, recorder and paragraph private state lives in module classes.
The runtime-private owner identity rejects cross-owner resources; API-exposed
constructors still belong to their individual backend. Recorded-picture pixels,
offset byte views, sparse arrays, encoded buffers, disposal and foreign-owner
rejection pass bounded tests against a freshly relinked Bun library containing
the new C context exports. The real AppKit editing/callback test passes 2,245
assertions; five focused pixel, byte-input, color and ownership tests pass 62
assertions. The isolated native callback proof also passes again. The relink
reuses hash-verified bridge and dependency archives and retains only system
dynamic dependencies.

A real Bun desktop comparison against `95032951c`, using the same fresh C
library, enters `2 + 3 =` through the recorder's native input path. Both Calc
screenshots show `5` and match pixel for pixel at 1024 × 768; PDFKit opens the
two-page welcome document and both sessions shut down normally. Lint,
formatting and typecheck pass. The full one-worker repository suite passes
14,641 tests, with 137 skipped and no failures.

ANGLE worker surfaces remain explicitly unavailable in this static adapter.
This is not the desktop/Calc acceptance gate.

Native thread ownership now covers raster surfaces, pictures, fonts and
paragraphs. Handles live in their creating native thread's registry; IDs remain
process-unique and the existing 100,000-handle budget and `ys_live()` count remain
process-wide. Another thread cannot resolve or release an owner's handle.
Window, camera and GPU-only operations still require the OS main thread.
Raster `ys_canvas_read` works on workers; a GPU owner retains the main-thread
check.

A worker's C++ thread-local registry drops its resources even when script code
never calls `dispose()`. Outstanding paragraph jobs join before their state is
released. In the tested compiler (`174b19801`), the parent joins the native thread
before publishing exit callbacks or resolving termination, so native retirement
has completed when those consumers run. This does not make a currently executing
blocking native call interruptible.

The checked-in `thread-proof.cc` exercises concurrent real raster pixels,
foreign-thread refusal, unreleased fonts and paragraph jobs, TLS retirement and
permanent ID exhaustion. `thread-worker-proof.ts` and its worker fixture exercise
real scriptc worker pixels and retained-handle cleanup on natural exit, an error,
and termination during an infinite script loop. Both proofs pass in release and
with AddressSanitizer (the scriptc proof also enables its runtime RC audit).
Their recorded source, helper, runtime-pack, archive and executable hashes are
retained with the native validation artifacts. A freshly built Bun library also
passes the real AppKit callback/accessibility regression (2,245 assertions).
The broader editor-search regression currently fails the same focus assertion
with both the prior library and this library; it is not counted as passing.

The native command-surface factory is `../drawing-surface-host.ts`. It accepts an
explicit font asset root and display-paced drawing-command streams. Browser and
native realizations share the request queue, attach-failure policy, surface
registry and flush/readback lifecycle. Native metrics and readback use real Skia
paragraphs and rasters; no CanvasKit, browser frame port or transferable engine
module enters this graph. Replacing or detaching a surface releases its owner,
including a previous owner retained when replacement attachment failed.

Compiler follow-up `174b19801` builds and runs the complete Skia object proof,
including CSS colors, exact pixels, offset views, private-owner rejection,
picture replay and zero remaining handles. Follow-up `f9ff02caf` additionally
admits the unchanged optional command tuples and typed-array collection keys.
With that compiler and the ABI49 runtime pack, the actual factory builds and
runs in a literal native worker: real font metrics, text ink, exact clear and
pixel-command colors, one-time publication and idempotent orderly disposal all
pass. Terminating an infinite script loop also retires the worker's retained
Skia resources before its exit event, while a main-thread raster owner survives;
releasing that owner returns the process handle count to zero. The executable
links only macOS system dynamic dependencies. Source, helper, runtime, archive,
font and executable hashes are retained with the proof artifacts.

These compiler follow-ups are not the repository's pinned toolchain. The worker
proof sends scalar acknowledgements; it does not establish transferable-buffer
support, interruption inside Wasmtime, or full desktop acceptance. ANGLE remains
unavailable in this static adapter.

At the original factory checkpoint `fe71927fc`, the real-library surface selection
passes 14 tests and 197 assertions.
Browser verification against the prior shared-host extraction shows Calc's real
`2 + 3 = 5` input and Clock's analog Painter face, digital time and calendar at
the same layout. These are explicitly Browser captures, not native screenshots.
Lint, formatting and full typecheck pass. All four frozen repository test shards
were accounted for: the first shard's single sandbox listener failure passed its
exact two-test file outside the sandbox; the remaining three shards had no
failures. Subsequent failed-attachment cleanup and explicit native test selection
were verified by the focused selection and static gates, without repeating the
unchanged full suite. Native-library tests explicitly skip when their prerequisite
is absent from CI.

Wrap-up validation at `2f04955bd` repeats the actual native worker build with
`f9ff02caf` and the hash-verified ABI49 pack and thread-enabled archive. Exact
pixels, real font metrics/text, one-time publication and orderly/forced worker
retirement pass again. The release and sanitizer thread proofs also pass; the
real Bun surface/transport selection passes 18 tests and 206 assertions, and
AppKit callbacks pass 2,245 assertions. Fresh Browser comparisons against
`b99d49e6a` preserve Calc input and complete Clock rendering. Browser and Bun
Calc crops match exactly; the Bun desktop differs only in its live taskbar clock.
Bun PDFKit reads both welcome-document pages.

Lint, formatting and typecheck pass. All four isolated test shards are accounted
for: 14,941 pass, 143 skip, and one failure in the existing worker `Program.end`
lifecycle case. This is not an uninterrupted passing full-suite command. The
same failure reproduces on unchanged `b99d49e6a` and main `f433bf8f5` (#2378).
Both revisions pass the complete 29-test file, and paired exact-case repeats pass 9/10 on the baseline and 10/10
on the replay. Temporary tracing shows the zero-delay shutdown disposing the VM
before its enclosing interpretation reply. That trace is retained separately;
no lifetime behavior or deadline was changed. Clean CI is still required before
merge. The subsequent merge of `0ff1b899a` changes only the test retry runner and
its tests, leaving this validated production source unchanged.
