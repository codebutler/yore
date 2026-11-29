# SQLite filesystem probes

This probe uses real SQLite databases and the same owner-lock policy on Bun
and scriptc. It checks bound UTF-8 text with embedded NUL, offset byte views,
empty BLOB versus NULL, scalar values, transaction rollback, constraint errors,
retired queries, and concurrent owner detection. Each runtime reopens the other
runtime's database in a separate process.

It tests the SQL/file adapter needed by the shared inode backend. It does not
boot a desktop or establish that the complete inode backend compiles under
scriptc. The shared backend's existing conformance tests still apply.

With an existing verified scriptc toolchain and static SQLite archive:

```sh
SCRIPTC=/path/to/scriptc-cli SQLITE_ARCHIVE=/path/to/libsqlite3.a \
  bun scripts/native/scriptc/probes/sqlite-filesystem/build.mjs /tmp/sqlite-proof --run
```

The runner performs no downloads. It records input hashes, compiler output,
system-only dynamic dependencies, per-host results and cross-runtime reads in
the external output directory. Database profiles are retained there for
inspection. A successful compile alone is not a successful probe; use `--run`
to execute the comparisons.

## Shared inode backend

Add `--inodes` to compile and exercise `createSqliteUserFs` itself:

```sh
SCRIPTC=/path/to/scriptc-cli SQLITE_ARCHIVE=/path/to/libsqlite3.a \
  bun scripts/native/scriptc/probes/sqlite-filesystem/build.mjs /tmp/sqlite-inode-proof --inodes --run
```

This separate scenario creates directories and files, preserves inode identity
through rename, captures and restores a version, and reopens text and Blob forks.
The runner performs the same mutual Bun/scriptc database reads as the primitive
scenario. It requires compiler support for canonical Blob prototype identity and
the borrowed `Blob.prototype.arrayBuffer` reader. The pinned `dbfc88b` compiler
does not provide those operations, so a successful primitive probe does not
imply that this larger probe passes. Neither scenario boots the desktop.

## Catalog VFS composition

`--catalog` selects the larger mount-composition probe instead of `--inodes`.
It uses the same real SQLite user filesystem, the desktop slice's catalog and
shipped Calc WAP, and Node file reads for bundled bodies. It checks the Home,
Apps and System mounts, persistent Home text, the real Calc launch metadata and
body, and rejection of writes into the Apps mount. As with the other modes,
`--run` includes process reopen and mutual Bun/scriptc database reads.

Site-file reads and readable-URL leases are explicitly unbound in this
standalone probe: requesting either throws a named error. It does not exercise
those host services, identity, a renderer, Wren execution, or desktop input.
Passing this probe establishes mount composition only; it is not a desktop or
running-Calc proof.

### Project reader boundary

The catalog imports `runtime/project-read.ts` to parse the shipped Calc file.
The project and form readers retain the model's validation and defaults; the
old model entry points re-export the same functions. Stored control facts come
from the generated designer metadata, shared with the live control registry.
Form member names still derive from the generated Form descriptor and the same
Wren method definitions used by the prelude. Widget construction, derived
property-default probing, serialization and Wren source assembly remain on the
live model path. A graph test rejects live widget and generated dispatcher
imports from the reader.

Local validation on 2026-11-06 compared this cut with PC `00ca2e3` using compiler
`6ed534f` (the independent BlobPart/timeOrigin candidate). The actual runtime
module order fell from 1,218 modules / 6,909,721 bytes to 206 modules / 1,360,204
bytes, with no preflight diagnostics. All 20 bundled project files produced
identical parsed documents, serialized files and generated Wren source; stored
and effective default metadata matched for all 68 controls. Existing parsing,
serialization and live widget regressions passed. Browser comparisons exercised
Calc's real pointer input (`2 + 3 = 5`) and Wrench opening, editing, saving,
closing and reopening a form with identical persisted contents.

This does **not** establish native catalog success. Both dependency graphs
exhausted the compiler frontend's approximately 4 GiB heap after FFI validation
and before the reachable-emission completion checkpoint; the unchanged
600-second limit then stopped the in-process retry. Existing phase logs do not
distinguish lowerer construction/setup from unit emission within that gap.
The smaller graph reduced frontend loading from about 23 seconds to 7 seconds,
but still produced no executable or catalog runtime results. The lowering
failure remains a separate compiler investigation. The Browser captures are
regression evidence, not scriptc desktop screenshots.
