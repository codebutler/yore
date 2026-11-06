# SQLite filesystem primitives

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
