#!/usr/bin/env bash
# The #2266 plan's Phase 7 acceptance, run against one executable:
#   1. copy it alone into an empty directory;
#   2. run it under sandbox-exec, writes denied outside a fresh profile
#      directory and reads denied of the checkouts, build evidence, Bun's and
#      Yore's caches and toolchains (DENY_READ, colon-separated, adds more);
#      fswatch.c traces every write the process attempts;
#   3. `otool -L` lists only /usr/lib libraries and system frameworks;
#   4. `strings` finds no path under /Users/;
#   5. it is signed with the hardened runtime.
#
#   acceptance.sh <executable> <work dir> [args passed after the output dir]
# The executable gets <work dir>/profile/out as its first argument (with
# NO_OUT_ARG=1, only the args). An app that runs until it is quit: RUN_SECONDS=N
# stops it after N seconds, and still running then counts as success.
# SETUP=<command> runs with the fresh profile (the run's HOME) as $1 before
# the launch (e.g. to store the audio mute). A hardened executable ignores
# DYLD_INSERT_LIBRARIES, so the traced copy is re-signed ad hoc without the
# hardened runtime; the signature check reads the original. CONTENT_DIR=<dir>
# (the staged resources) separates /Users/ paths that are bytes of an
# embedded file from the build's own; only the latter fail. Exits non-zero
# when a check fails; the evidence stays in <work dir>.
set -uo pipefail
EXE="$1"
WORK="$(mkdir -p "$2" && cd "$2" && pwd)"
shift 2
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../../.." && pwd)"
rm -rf "$WORK/run" "$WORK/profile" "$WORK/tools"
mkdir -p "$WORK/run" "$WORK/profile" "$WORK/tools"
cp "$EXE" "$WORK/run/"
NAME="$(basename "$EXE")"
xcrun clang -O2 -dynamiclib "$HERE/fswatch.c" -o "$WORK/tools/libfswatch.dylib"

deny=("$REPO" "$HOME/.paseo" "$HOME/.bun" "$HOME/.cargo" "$HOME/Library/Caches/Yore Native"
  "$HOME/Library/Application Support/Yore" /opt/homebrew "$(dirname "$EXE")")
IFS=: read -r -a extra <<<"${DENY_READ:-}"
deny+=("${extra[@]}")
{
  echo '(version 1)'
  echo '(allow default)'
  echo '(deny file-write* (subpath "/"))'
  echo '(allow file-write* (subpath (param "PROFILE")) (literal "/dev/null") (literal "/dev/tty")'
  echo '  (regex #"^/dev/ttys[0-9]+$") (subpath "/dev/fd"))'
  for path in "${deny[@]}"; do [[ -n "$path" ]] && printf '(deny file-read* (subpath "%s"))\n' "$path"; done
  # The run and profile directories stay readable even if a deny covers them.
  echo '(allow file-read* (subpath (param "RUNDIR")) (subpath (param "PROFILE")) (subpath (param "TOOLS")))'
} >"$WORK/profile.sb"

fail=0
codesign -dv "$EXE" 2>&1 | grep -E '^(Identifier=|CodeDirectory |Signature=|Authority=|TeamIdentifier=)' |
  tee "$WORK/signature.txt"
grep -q 'flags=.*runtime' "$WORK/signature.txt" || {
  echo "FAIL: not signed with the hardened runtime"
  fail=1
}
if grep -q 'flags=.*runtime' "$WORK/signature.txt"; then
  codesign --force --sign - "$WORK/run/$NAME" 2>/dev/null
fi
[[ -n "${SETUP:-}" ]] && $SETUP "$WORK/profile"
out=("$WORK/profile/out")
[[ "${NO_OUT_ARG:-}" == 1 ]] && out=()
echo "== run dir before: $(ls -A "$WORK/run" | tr '\n' ' ')"
cd "$WORK/run"
start=$(date +%s)
HOME="$WORK/profile" TMPDIR="$WORK/profile/tmp/" sandbox-exec -f "$WORK/profile.sb" \
  -D PROFILE="$WORK/profile" -D RUNDIR="$WORK/run" -D TOOLS="$WORK/tools" \
  /usr/bin/env DYLD_INSERT_LIBRARIES="$WORK/tools/libfswatch.dylib" "./$NAME" "${out[@]}" "$@" \
  >"$WORK/stdout.txt" 2>"$WORK/stderr.txt" &
pid=$!
if [[ -n "${RUN_SECONDS:-}" ]]; then
  sleep "$RUN_SECONDS"
  if kill -0 "$pid" 2>/dev/null; then
    echo "== still running after $RUN_SECONDS s (as an app should)"
    kill "$pid"
    wait "$pid" 2>/dev/null
    status=0
  else
    wait "$pid"
    status=$?
    echo "== exited $status before $RUN_SECONDS s"
    fail=1
  fi
else
  wait "$pid"
  status=$?
  echo "== exit $status after $(($(date +%s) - start)) s"
  [[ $status -eq 0 ]] || fail=1
fi
grep -q '^\[fswatch\]' "$WORK/stderr.txt" || {
  echo "FAIL: the write tracer did not load"
  fail=1
}
grep '^\[fswatch\]' "$WORK/stderr.txt" | grep -v -- '-read ' >"$WORK/writes.txt"
grep '^\[fswatch\]' "$WORK/stderr.txt" | grep -- '-read ' | grep -v -e "$WORK/run" -e "$WORK/profile" |
  awk '{print $3}' | sort -u >"$WORK/reads-outside.txt"
echo "== write calls: $(wc -l <"$WORK/writes.txt" | tr -d ' ')"
cat "$WORK/writes.txt"
outside=$(grep -v " $WORK/profile" "$WORK/writes.txt" | grep -v -e '-> -1' || true)
[[ -z "$outside" ]] || {
  echo "FAIL: a write succeeded outside the profile"
  fail=1
}
echo "== opens under /Users outside the run and profile directories:"
cat "$WORK/reads-outside.txt"
echo "== run dir after: $(ls -A "$WORK/run" | tr '\n' ' ')"
[[ "$(ls -A "$WORK/run")" == "$NAME" ]] || fail=1
echo "== profile after:"
(cd "$WORK/profile" && find . -mindepth 1 | sort)
echo "== otool -L"
otool -L "$WORK/run/$NAME" | tail -n +2 | tee "$WORK/otool.txt"
if grep -v -E '^[[:space:]]+(/usr/lib/|/System/Library/Frameworks/)' "$WORK/otool.txt" | grep -q .; then
  echo "FAIL: a library outside /usr/lib and the system frameworks"
  fail=1
fi
strings -a "$WORK/run/$NAME" | grep -o '/Users/[^[:space:]"]*' | sort | uniq -c | sort -rn >"$WORK/users-paths.txt"
echo "== strings under /Users/: $(wc -l <"$WORK/users-paths.txt" | tr -d ' ') distinct"
if [[ -n "${CONTENT_DIR:-}" ]]; then
  # Paths that are bytes of an embedded resource (a vendored wasm's debug
  # info, a design note) are the repository's content, shipped the same on
  # the web; they are listed, and only the rest fail.
  find "$CONTENT_DIR" -type f -print0 | xargs -0 strings -a 2>/dev/null |
    grep -o '/Users/[^[:space:]"]*' | sort -u >"$WORK/content-paths.txt"
  awk '{print $2}' "$WORK/users-paths.txt" | sort -u | comm -23 - "$WORK/content-paths.txt" >"$WORK/build-paths.txt"
  echo "== of which in the embedded content of $CONTENT_DIR: $(awk '{print $2}' "$WORK/users-paths.txt" | sort -u | comm -12 - "$WORK/content-paths.txt" | wc -l | tr -d ' ')"
  echo "== not in any embedded resource: $(wc -l <"$WORK/build-paths.txt" | tr -d ' ')"
  head -20 "$WORK/build-paths.txt"
  [[ -s "$WORK/build-paths.txt" ]] && fail=1
else
  head -20 "$WORK/users-paths.txt"
  [[ -s "$WORK/users-paths.txt" ]] && fail=1
fi
echo "== stdout"
cat "$WORK/stdout.txt"
echo "== result: $([[ $fail -eq 0 ]] && echo PASS || echo FAIL)"
exit $fail
