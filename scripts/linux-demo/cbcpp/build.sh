#!/usr/bin/env bash
# Build cbcpp.wasm — Gate 0.1 of the Nix port (#139): a C++ program for the
# linux-wasm ABI, linked against the wasm32-linux-musl libc++ stack built by
# `vendor/linux-wasm/build.sh cxx` (libunwind + libc++abi + libc++, static).
# Same link recipe as ../cbhello/build.sh, plus:
#   -fwasm-exceptions   wasm EH — the only unwinding model on wasm; libc++abi's
#                       __gxx_wasm_personality_v0 + libunwind's _Unwind_* shims
#   -nostdlib++ + explicit -lc++ -lc++abi -lunwind from the cxx sysroot
#   -Wl,-Bsymbolic      C++ PIC objects address vtables/typeinfo through the
#                       GOT; without this, wasm-ld -shared leaves ~1000
#                       interposable GOT.mem/GOT.func IMPORTS that the kernel
#                       host bridge doesn't provide (instantiate fails →
#                       SIGILL). -Bsymbolic binds them locally so the GOT is
#                       internalized — the import surface stays the fixed
#                       env.{memory,table,stack,syscalls} set cbhello has.
#
#   Reproduce:  LW_INSTALL=/path/to/lw-build/ws/install \
#               scripts/linux-demo/cbcpp/build.sh
#
# The committed cbcpp.wasm runs as-is (exec-cpp.mjs uses it) — you only need
# the toolchain to REBUILD.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VARIANT="${LW_VARIANT:-wasm32_nommu}"
LW_INSTALL="${LW_INSTALL:-/root/lw-build/ws/install}"
export REAL_LLVM="${REAL_LLVM:-$LW_INSTALL/llvm/bin}"
MUSL="${MUSL:-$LW_INSTALL/musl-$VARIANT}"
KHDR="${KHDR:-$LW_INSTALL/busybox-kernel-headers-$VARIANT}"
CXXRT="${CXXRT:-$LW_INSTALL/cxx-$VARIANT}"

die() { printf '\033[1;31m[cbcpp]\033[0m %s\n' "$*" >&2; exit 1; }
[ -x "$REAL_LLVM/clang++" ]  || die "clang++ not found at \$REAL_LLVM ($REAL_LLVM)"
[ -f "$MUSL/lib/crt1.o" ]    || die "musl sysroot not found at \$MUSL ($MUSL)"
[ -d "$KHDR/linux" ]         || die "kernel headers not found at \$KHDR ($KHDR)"
[ -f "$CXXRT/lib/libc++.a" ] || die "libc++ not found at \$CXXRT ($CXXRT) — run vendor/linux-wasm/build.sh cxx"

# Only the kernel-host env surface may remain undefined (imported): the abort
# hook + the typed syscall thunks. Everything else must resolve at link time —
# a blanket --import-undefined hid unresolved libc++ symbols as imports that
# then failed at instantiate (SIGILL in-guest).
ALLOW="$HERE/.allow-undefined.txt"
{ echo __wasm_abort; echo __cpp_exception; echo logAPIs; for n in 0 1 2 3 4 5 6; do echo "__wasm_syscall_$n"; done; } > "$ALLOW"

"$REAL_LLVM/clang++" \
  --target=wasm32-unknown-unknown -fPIC \
  --sysroot="$MUSL" -isystem "$KHDR" \
  -D__linux__ -D__unix__ -D__unix \
  -Xclang -target-feature -Xclang +atomics \
  -Xclang -target-feature -Xclang +bulk-memory \
  -fwasm-exceptions -D__USING_WASM_EXCEPTIONS__ \
  -fvisibility=hidden -fvisibility-inlines-hidden \
  -D_LIBCPP_DISABLE_VISIBILITY_ANNOTATIONS -D_LIBCXXABI_DISABLE_VISIBILITY_ANNOTATIONS \
  -nostdinc++ -isystem "$CXXRT/include/c++/v1" \
  -O2 \
  "$HERE/cbcpp.cpp" -o "$HERE/cbcpp.wasm" \
  -nostdlib++ -L"$CXXRT/lib" -lc++ -lc++abi -lunwind \
  -Wl,-shared -Wl,-Bsymbolic \
  -Wl,-y,_Znwm -Wl,-y,_ZNSt3__113basic_ostreamIcNS_11char_traitsIcEEE3putEc -Wl,-y,__cxa_throw \
  -Wl,-no-gc-sections -Wl,--no-merge-data-segments -Wl,--no-entry \
  -Wl,--export-all -Wl,--import-memory -Wl,--shared-memory \
  -Wl,--max-memory=4294967296 -Wl,--import-table \
  -Wl,--allow-undefined-file="$ALLOW"

# Guard the import surface: a guest program may import ONLY the fixed env set
# the kernel host bridge provides (memory/table/stack/bases/abort/syscalls).
# wasm-ld -shared silently turns unresolved symbols into imports
# (--import-undefined), which then fail at instantiate as SIGILL — catch that
# here, at build time, with diagnostics about what the archives contain.
if ! python3 - "$HERE/cbcpp.wasm" <<'PY'
import sys
data = open(sys.argv[1],'rb').read()
def uleb(b, i):
    r=s=0
    while True:
        x=b[i]; i+=1; r|=(x&0x7f)<<s; s+=7
        if not x&0x80: return r,i
i=8; bad=[]
allowed = {'memory','__indirect_function_table','__stack_pointer','__memory_base','__table_base','__wasm_abort','__cpp_exception','logAPIs'}
while i<len(data):
    sid=data[i]; i+=1
    size,i=uleb(data,i)
    if sid==2:
        j=i; n,j=uleb(data,j)
        for _ in range(n):
            ml,j=uleb(data,j); mod=data[j:j+ml].decode(); j+=ml
            nl,j=uleb(data,j); name=data[j:j+nl].decode(); j+=nl
            kind=data[j]; j+=1
            if kind==0: _,j=uleb(data,j)
            elif kind==1:
                j+=1; fl=data[j]; j+=1; _,j=uleb(data,j)
                if fl&1: _,j=uleb(data,j)
            elif kind==2:
                fl=data[j]; j+=1; _,j=uleb(data,j)
                if fl&1: _,j=uleb(data,j)
            elif kind==3: j+=2
            elif kind==4: j+=1; _,j=uleb(data,j)
            if not (mod=='env' and (name in allowed or name.startswith('__wasm_syscall'))):
                bad.append(f'{mod}.{name}')
        break
    i+=size
if bad:
    print(f"[cbcpp] {len(bad)} imports outside the kernel-host env surface (first 12):")
    for b_ in bad[:12]: print("  ", b_)
    sys.exit(1)
print("[cbcpp] import surface clean")
PY
then
  echo "[cbcpp] import-surface check FAILED — archive diagnostics:" >&2
  for lib in "$CXXRT/lib/libc++.a" "$CXXRT/lib/libc++abi.a" "$CXXRT/lib/libunwind.a"; do
    echo "== $lib ==" >&2
    nm_out="$("$REAL_LLVM/llvm-nm" "$lib" 2>&1 || true)"
    echo "$nm_out" | grep -c ' T _ZNSt3__1' >&2 || true
    echo "$nm_out" | grep ' _Znwm$\|basic_ostream.*3putEc$\|__cxa_throw$' | head -5 >&2 || true
  done
  exit 1
fi

printf '\033[1;36m[cbcpp]\033[0m built %s (%s bytes)\n' "$HERE/cbcpp.wasm" "$(wc -c < "$HERE/cbcpp.wasm")"
