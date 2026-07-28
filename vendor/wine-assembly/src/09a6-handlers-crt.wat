  ;; ============================================================
  ;; C RUNTIME / STRING FUNCTION HANDLERS
  ;; ============================================================

  ;; Guest addr of shared IStorage vtable (18 methods, CACA0030 thunks).
  ;; Built lazily by $ole_ensure_istorage_vtbl on first StgCreateDocfile.
  (global $OLE_VTBL_ISTORAGE (mut i32) (i32.const 0))

  ;; _mbschr(str, ch) — cdecl, find first occurrence of byte in string
  (func $handle__mbschr (param $arg0 i32) (param $arg1 i32) (param $arg2 i32) (param $arg3 i32) (param $arg4 i32) (param $name_ptr i32)
    (local $wa i32) (local $ch i32)
    (local.set $wa (call $g2w (local.get $arg0)))
    (local.set $ch (i32.and (local.get $arg1) (i32.const 0xFF)))
    (block $d (loop $l
      (if (i32.eq (i32.load8_u (local.get $wa)) (local.get $ch))
        (then
          (global.set $eax (i32.add (i32.sub (local.get $wa) (i32.const 0x12000)) (global.get $image_base)))
          (global.set $esp (i32.add (global.get $esp) (i32.const 4)))
          (return)))
      (br_if $d (i32.eqz (i32.load8_u (local.get $wa))))
      (local.set $wa (i32.add (local.get $wa) (i32.const 1)))
      (br $l)))
    (global.set $eax (i32.const 0))
    (global.set $esp (i32.add (global.get $esp) (i32.const 4)))
  )

  ;; 720: _mbsrchr(str, ch) — cdecl, find last occurrence of byte in string
  (func $handle__mbsrchr (param $arg0 i32) (param $arg1 i32) (param $arg2 i32) (param $arg3 i32) (param $arg4 i32) (param $name_ptr i32)
    (local $wa i32) (local $last i32) (local $ch i32)
    (local.set $wa (call $g2w (local.get $arg0)))
    (local.set $last (i32.const 0))
    (local.set $ch (i32.and (local.get $arg1) (i32.const 0xFF)))
    (block $d (loop $l
      (if (i32.eq (i32.load8_u (local.get $wa)) (local.get $ch))
        (then (local.set $last (local.get $wa))))
      (br_if $d (i32.eqz (i32.load8_u (local.get $wa))))
      (local.set $wa (i32.add (local.get $wa) (i32.const 1)))
      (br $l)))
    ;; Convert WASM addr back to guest addr, or 0 if not found
    (if (local.get $last)
      (then (global.set $eax (i32.add (i32.sub (local.get $last) (i32.const 0x12000)) (global.get $image_base))))
      (else (global.set $eax (i32.const 0))))
    (global.set $esp (i32.add (global.get $esp) (i32.const 4)))
  )

  ;; 781: _mbsnbcmp(s1, s2, n) — cdecl, compare n bytes (ASCII memcmp)
  (func $handle__mbsnbcmp (param $arg0 i32) (param $arg1 i32) (param $arg2 i32) (param $arg3 i32) (param $arg4 i32) (param $name_ptr i32)
    (local $wa1 i32) (local $wa2 i32) (local $n i32) (local $b1 i32) (local $b2 i32)
    (local.set $wa1 (call $g2w (local.get $arg0)))
    (local.set $wa2 (call $g2w (local.get $arg1)))
    (local.set $n (local.get $arg2))
    (block $done (loop $cmp
      (br_if $done (i32.eqz (local.get $n)))
      (local.set $b1 (i32.load8_u (local.get $wa1)))
      (local.set $b2 (i32.load8_u (local.get $wa2)))
      (if (i32.ne (local.get $b1) (local.get $b2))
        (then
          (global.set $eax (i32.sub (local.get $b1) (local.get $b2)))
          (global.set $esp (i32.add (global.get $esp) (i32.const 4)))
          (return)))
      (local.set $wa1 (i32.add (local.get $wa1) (i32.const 1)))
      (local.set $wa2 (i32.add (local.get $wa2) (i32.const 1)))
      (local.set $n (i32.sub (local.get $n) (i32.const 1)))
      (br $cmp)))
    (global.set $eax (i32.const 0))
    (global.set $esp (i32.add (global.get $esp) (i32.const 4)))
  )

  ;; 782: GetVolumeInformationA — 8 args stdcall, return TRUE with fake data
  (func $handle_GetVolumeInformationA (param $arg0 i32) (param $arg1 i32) (param $arg2 i32) (param $arg3 i32) (param $arg4 i32) (param $name_ptr i32)
    (local $wa_esp i32)
    ;; lpVolumeNameBuffer = arg1, nVolumeNameSize = arg2
    ;; If lpVolumeNameBuffer non-null, write empty string
    (if (local.get $arg1)
      (then (i32.store8 (call $g2w (local.get $arg1)) (i32.const 0))))
    ;; lpVolumeSerialNumber = arg3 — write fake serial
    (if (local.get $arg3)
      (then (call $gs32 (local.get $arg3) (i32.const 0x12345678))))
    ;; lpMaximumComponentLength = arg4 — write 255
    (if (local.get $arg4)
      (then (call $gs32 (local.get $arg4) (i32.const 255))))
    ;; lpFileSystemFlags = [esp+24]
    (local.set $wa_esp (call $g2w (global.get $esp)))
    (if (i32.load (i32.add (local.get $wa_esp) (i32.const 24)))
      (then (call $gs32 (i32.load (i32.add (local.get $wa_esp) (i32.const 24))) (i32.const 0x00000003)))) ;; FILE_CASE_PRESERVED_NAMES | FILE_CASE_SENSITIVE_SEARCH
    ;; lpFileSystemNameBuffer = [esp+28], nFileSystemNameSize = [esp+32]
    (if (i32.load (i32.add (local.get $wa_esp) (i32.const 28)))
      (then
        ;; Write "FAT" as filesystem name
        (i32.store (call $g2w (i32.load (i32.add (local.get $wa_esp) (i32.const 28)))) (i32.const 0x00544146))))
    (global.set $eax (i32.const 1))
    (global.set $esp (i32.add (global.get $esp) (i32.const 36))) ;; stdcall 8 args
  )

  ;; 783: SHGetFileInfoA(pszPath, dwFileAttributes, psfi, cbFileInfo, uFlags) — 5 args stdcall
  ;; Return 0 (failure) — no shell file info available
  (func $handle_SHGetFileInfoA (param $arg0 i32) (param $arg1 i32) (param $arg2 i32) (param $arg3 i32) (param $arg4 i32) (param $name_ptr i32)
    (global.set $eax (i32.const 0))
    (global.set $esp (i32.add (global.get $esp) (i32.const 24)))
  )

  ;; 721: _mbsinc(ptr) — cdecl, advance to next MBCS character (ASCII: ptr+1)
  (func $handle__mbsinc (param $arg0 i32) (param $arg1 i32) (param $arg2 i32) (param $arg3 i32) (param $arg4 i32) (param $name_ptr i32)
    ;; For single-byte code pages (CP 1252), just return ptr+1
    ;; TODO: handle lead bytes for DBCS code pages
    (global.set $eax (i32.add (local.get $arg0) (i32.const 1)))
    (global.set $esp (i32.add (global.get $esp) (i32.const 4)))
  )

  ;; 722: _strdup(str) — cdecl, allocate copy of string
  (func $handle__strdup (param $arg0 i32) (param $arg1 i32) (param $arg2 i32) (param $arg3 i32) (param $arg4 i32) (param $name_ptr i32)
    (local $wa i32) (local $len i32)
    (local.set $wa (call $g2w (local.get $arg0)))
    ;; strlen
    (local.set $len (i32.const 0))
    (block $d (loop $l
      (br_if $d (i32.eqz (i32.load8_u (i32.add (local.get $wa) (local.get $len)))))
      (local.set $len (i32.add (local.get $len) (i32.const 1))) (br $l)))
    (local.set $len (i32.add (local.get $len) (i32.const 1))) ;; include NUL
    (global.set $eax (call $heap_alloc (local.get $len)))
    (memory.copy (call $g2w (global.get $eax)) (local.get $wa) (local.get $len))
    (global.set $esp (i32.add (global.get $esp) (i32.const 4)))
  )

  ;; 723: _stricmp(s1, s2) — cdecl, case-insensitive compare
  (func $handle__stricmp (param $arg0 i32) (param $arg1 i32) (param $arg2 i32) (param $arg3 i32) (param $arg4 i32) (param $name_ptr i32)
    (local $wa1 i32) (local $wa2 i32) (local $c1 i32) (local $c2 i32)
    (local.set $wa1 (call $g2w (local.get $arg0)))
    (local.set $wa2 (call $g2w (local.get $arg1)))
    (block $d (loop $l
      (local.set $c1 (i32.load8_u (local.get $wa1)))
      (local.set $c2 (i32.load8_u (local.get $wa2)))
      ;; tolower
      (if (i32.and (i32.ge_u (local.get $c1) (i32.const 0x41)) (i32.le_u (local.get $c1) (i32.const 0x5A)))
        (then (local.set $c1 (i32.or (local.get $c1) (i32.const 0x20)))))
      (if (i32.and (i32.ge_u (local.get $c2) (i32.const 0x41)) (i32.le_u (local.get $c2) (i32.const 0x5A)))
        (then (local.set $c2 (i32.or (local.get $c2) (i32.const 0x20)))))
      (br_if $d (i32.ne (local.get $c1) (local.get $c2)))
      (br_if $d (i32.eqz (local.get $c1)))
      (local.set $wa1 (i32.add (local.get $wa1) (i32.const 1)))
      (local.set $wa2 (i32.add (local.get $wa2) (i32.const 1)))
      (br $l)))
    (global.set $eax (i32.sub (local.get $c1) (local.get $c2)))
    (global.set $esp (i32.add (global.get $esp) (i32.const 4)))
  )

  ;; 724: strlen(str) — cdecl
  (func $handle_strlen (param $arg0 i32) (param $arg1 i32) (param $arg2 i32) (param $arg3 i32) (param $arg4 i32) (param $name_ptr i32)
    (local $wa i32) (local $len i32)
    (local.set $wa (call $g2w (local.get $arg0)))
    (block $d (loop $l
      (br_if $d (i32.eqz (i32.load8_u (i32.add (local.get $wa) (local.get $len)))))
      (local.set $len (i32.add (local.get $len) (i32.const 1))) (br $l)))
    (global.set $eax (local.get $len))
    (global.set $esp (i32.add (global.get $esp) (i32.const 4)))
  )

  ;; 725: strrchr(str, ch) — cdecl
  (func $handle_strrchr (param $arg0 i32) (param $arg1 i32) (param $arg2 i32) (param $arg3 i32) (param $arg4 i32) (param $name_ptr i32)
    (local $wa i32) (local $last i32) (local $ch i32)
    (local.set $wa (call $g2w (local.get $arg0)))
    (local.set $ch (i32.and (local.get $arg1) (i32.const 0xFF)))
    (block $d (loop $l
      (if (i32.eq (i32.load8_u (local.get $wa)) (local.get $ch))
        (then (local.set $last (local.get $wa))))
      (br_if $d (i32.eqz (i32.load8_u (local.get $wa))))
      (local.set $wa (i32.add (local.get $wa) (i32.const 1)))
      (br $l)))
    (if (local.get $last)
      (then (global.set $eax (i32.add (i32.sub (local.get $last) (i32.const 0x12000)) (global.get $image_base))))
      (else (global.set $eax (i32.const 0))))
    (global.set $esp (i32.add (global.get $esp) (i32.const 4)))
  )

  ;; 726: strcmp(s1, s2) — cdecl
  (func $handle_strcmp (param $arg0 i32) (param $arg1 i32) (param $arg2 i32) (param $arg3 i32) (param $arg4 i32) (param $name_ptr i32)
    (local $wa1 i32) (local $wa2 i32) (local $c1 i32) (local $c2 i32)
    (local.set $wa1 (call $g2w (local.get $arg0)))
    (local.set $wa2 (call $g2w (local.get $arg1)))
    (block $d (loop $l
      (local.set $c1 (i32.load8_u (local.get $wa1)))
      (local.set $c2 (i32.load8_u (local.get $wa2)))
      (br_if $d (i32.ne (local.get $c1) (local.get $c2)))
      (br_if $d (i32.eqz (local.get $c1)))
      (local.set $wa1 (i32.add (local.get $wa1) (i32.const 1)))
      (local.set $wa2 (i32.add (local.get $wa2) (i32.const 1)))
      (br $l)))
    (global.set $eax (i32.sub (local.get $c1) (local.get $c2)))
    (global.set $esp (i32.add (global.get $esp) (i32.const 4)))
  )

  ;; 727: strcpy(dest, src) — cdecl
  (func $handle_strcpy (param $arg0 i32) (param $arg1 i32) (param $arg2 i32) (param $arg3 i32) (param $arg4 i32) (param $name_ptr i32)
    (local $dst i32) (local $src i32) (local $ch i32)
    (local.set $dst (call $g2w (local.get $arg0)))
    (local.set $src (call $g2w (local.get $arg1)))
    (block $d (loop $l
      (local.set $ch (i32.load8_u (local.get $src)))
      (i32.store8 (local.get $dst) (local.get $ch))
      (br_if $d (i32.eqz (local.get $ch)))
      (local.set $dst (i32.add (local.get $dst) (i32.const 1)))
      (local.set $src (i32.add (local.get $src) (i32.const 1)))
      (br $l)))
    (global.set $eax (local.get $arg0))
    (global.set $esp (i32.add (global.get $esp) (i32.const 4)))
  )

  ;; 728: strncpy(dest, src, count) — cdecl
  (func $handle_strncpy (param $arg0 i32) (param $arg1 i32) (param $arg2 i32) (param $arg3 i32) (param $arg4 i32) (param $name_ptr i32)
    (local $dst i32) (local $src i32) (local $i i32) (local $ch i32)
    (local.set $dst (call $g2w (local.get $arg0)))
    (local.set $src (call $g2w (local.get $arg1)))
    (block $d (loop $l
      (br_if $d (i32.ge_u (local.get $i) (local.get $arg2)))
      (local.set $ch (i32.load8_u (i32.add (local.get $src) (local.get $i))))
      (i32.store8 (i32.add (local.get $dst) (local.get $i)) (local.get $ch))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $l (local.get $ch))
      ;; pad with zeros
      (block $d2 (loop $l2
        (br_if $d2 (i32.ge_u (local.get $i) (local.get $arg2)))
        (i32.store8 (i32.add (local.get $dst) (local.get $i)) (i32.const 0))
        (local.set $i (i32.add (local.get $i) (i32.const 1))) (br $l2)))))
    (global.set $eax (local.get $arg0))
    (global.set $esp (i32.add (global.get $esp) (i32.const 4)))
  )

  ;; 729: strcat(dest, src) — cdecl
  (func $handle_strcat (param $arg0 i32) (param $arg1 i32) (param $arg2 i32) (param $arg3 i32) (param $arg4 i32) (param $name_ptr i32)
    (local $dst i32) (local $src i32) (local $ch i32)
    (local.set $dst (call $g2w (local.get $arg0)))
    ;; find end of dest
    (block $d (loop $l
      (br_if $d (i32.eqz (i32.load8_u (local.get $dst))))
      (local.set $dst (i32.add (local.get $dst) (i32.const 1))) (br $l)))
    ;; copy src
    (local.set $src (call $g2w (local.get $arg1)))
    (block $d2 (loop $l2
      (local.set $ch (i32.load8_u (local.get $src)))
      (i32.store8 (local.get $dst) (local.get $ch))
      (br_if $d2 (i32.eqz (local.get $ch)))
      (local.set $dst (i32.add (local.get $dst) (i32.const 1)))
      (local.set $src (i32.add (local.get $src) (i32.const 1)))
      (br $l2)))
    (global.set $eax (local.get $arg0))
    (global.set $esp (i32.add (global.get $esp) (i32.const 4)))
  )

  ;; 730: atoi(str) — cdecl
  (func $handle_atoi (param $arg0 i32) (param $arg1 i32) (param $arg2 i32) (param $arg3 i32) (param $arg4 i32) (param $name_ptr i32)
    (local $wa i32) (local $val i32) (local $neg i32) (local $ch i32)
    (local.set $wa (call $g2w (local.get $arg0)))
    ;; skip whitespace
    (block $d (loop $l
      (local.set $ch (i32.load8_u (local.get $wa)))
      (br_if $d (i32.gt_u (local.get $ch) (i32.const 0x20)))
      (local.set $wa (i32.add (local.get $wa) (i32.const 1))) (br $l)))
    ;; sign
    (if (i32.eq (local.get $ch) (i32.const 0x2D)) ;; '-'
      (then (local.set $neg (i32.const 1))
            (local.set $wa (i32.add (local.get $wa) (i32.const 1))))
      (else (if (i32.eq (local.get $ch) (i32.const 0x2B))
        (then (local.set $wa (i32.add (local.get $wa) (i32.const 1)))))))
    ;; digits
    (block $d2 (loop $l2
      (local.set $ch (i32.load8_u (local.get $wa)))
      (br_if $d2 (i32.lt_u (local.get $ch) (i32.const 0x30)))
      (br_if $d2 (i32.gt_u (local.get $ch) (i32.const 0x39)))
      (local.set $val (i32.add (i32.mul (local.get $val) (i32.const 10)) (i32.sub (local.get $ch) (i32.const 0x30))))
      (local.set $wa (i32.add (local.get $wa) (i32.const 1))) (br $l2)))
    (if (local.get $neg) (then (local.set $val (i32.sub (i32.const 0) (local.get $val)))))
    (global.set $eax (local.get $val))
    (global.set $esp (i32.add (global.get $esp) (i32.const 4)))
  )

  ;; 731: _ftol — cdecl, convert float on FPU stack to i32 (special: no stack args, reads ST(0))
  (func $handle__ftol (param $arg0 i32) (param $arg1 i32) (param $arg2 i32) (param $arg3 i32) (param $arg4 i32) (param $name_ptr i32)
    ;; Pop ST(0) and truncate to i32
    (global.set $eax (i32.trunc_sat_f64_s (call $fpu_pop)))
    (global.set $esp (i32.add (global.get $esp) (i32.const 4)))
  )

  ;; 732: sprintf(buf, fmt, ...) — cdecl, same as wsprintfA
  (func $handle_sprintf (param $arg0 i32) (param $arg1 i32) (param $arg2 i32) (param $arg3 i32) (param $arg4 i32) (param $name_ptr i32)
    (global.set $eax (call $wsprintf_impl
      (local.get $arg0) (local.get $arg1) (i32.add (global.get $esp) (i32.const 12))))
    ;; cdecl: only pop return address
    (global.set $esp (i32.add (global.get $esp) (i32.const 4)))
  )

  ;; 733: realloc(ptr, size) — cdecl
  (func $handle_realloc (param $arg0 i32) (param $arg1 i32) (param $arg2 i32) (param $arg3 i32) (param $arg4 i32) (param $name_ptr i32)
    (local $new_ptr i32) (local $old_size i32)
    ;; realloc(NULL, size) = malloc(size)
    (if (i32.eqz (local.get $arg0))
      (then
        (global.set $eax (call $heap_alloc (local.get $arg1)))
        (global.set $esp (i32.add (global.get $esp) (i32.const 4)))
        (return)))
    ;; realloc(ptr, 0) = free(ptr)
    (if (i32.eqz (local.get $arg1))
      (then
        (call $heap_free (local.get $arg0))
        (global.set $eax (i32.const 0))
        (global.set $esp (i32.add (global.get $esp) (i32.const 4)))
        (return)))
    ;; Read old block size from header (ptr-4 in guest space)
    (local.set $old_size (call $gl32 (i32.sub (local.get $arg0) (i32.const 4))))
    (local.set $new_ptr (call $heap_alloc (local.get $arg1)))
    ;; Copy min(old_size, new_size) bytes
    (if (i32.gt_u (local.get $old_size) (local.get $arg1))
      (then (local.set $old_size (local.get $arg1))))
    (memory.copy (call $g2w (local.get $new_ptr)) (call $g2w (local.get $arg0)) (local.get $old_size))
    (call $heap_free (local.get $arg0))
    (global.set $eax (local.get $new_ptr))
    (global.set $esp (i32.add (global.get $esp) (i32.const 4)))
  )

  ;; 734: _strlwr(str) — cdecl, lowercase string in-place
  (func $handle__strlwr (param $arg0 i32) (param $arg1 i32) (param $arg2 i32) (param $arg3 i32) (param $arg4 i32) (param $name_ptr i32)
    (local $wa i32) (local $ch i32)
    (local.set $wa (call $g2w (local.get $arg0)))
    (block $d (loop $l
      (local.set $ch (i32.load8_u (local.get $wa)))
      (br_if $d (i32.eqz (local.get $ch)))
      (if (i32.and (i32.ge_u (local.get $ch) (i32.const 0x41)) (i32.le_u (local.get $ch) (i32.const 0x5A)))
        (then (i32.store8 (local.get $wa) (i32.or (local.get $ch) (i32.const 0x20)))))
      (local.set $wa (i32.add (local.get $wa) (i32.const 1))) (br $l)))
    (global.set $eax (local.get $arg0))
    (global.set $esp (i32.add (global.get $esp) (i32.const 4)))
  )

  ;; bsearch(key, base, nmemb, size, compar) — cdecl, guest-callback comparator.
  ;; Drives the binary search step-by-step: each probe pushes (key, elem) on the
  ;; stack plus the CACA000C return thunk, then jumps to compar. The continuation
  ;; handler in 09b-dispatch.wat narrows [low, high) based on the returned eax and
  ;; re-enters this helper until the range collapses or a match is found.
  (func $bsearch_probe
    (local $mid i32) (local $elem i32)
    ;; range empty → return NULL to caller
    (if (i32.ge_u (global.get $bsearch_low) (global.get $bsearch_high))
      (then
        (global.set $eax (i32.const 0))
        (global.set $eip (global.get $bsearch_ret))
        (global.set $esp (i32.add (global.get $esp) (i32.const 4)))
        (return)))
    (local.set $mid (i32.div_u
      (i32.add (global.get $bsearch_low) (global.get $bsearch_high))
      (i32.const 2)))
    (global.set $bsearch_mid (local.get $mid))
    (local.set $elem (i32.add (global.get $bsearch_base)
      (i32.mul (local.get $mid) (global.get $bsearch_size))))
    ;; Push compar args (cdecl: right-to-left) then return thunk.
    ;; [esp-4]=thunk, [esp-8]=key, [esp-12]=elem
    (global.set $esp (i32.sub (global.get $esp) (i32.const 4)))
    (call $gs32 (global.get $esp) (local.get $elem))
    (global.set $esp (i32.sub (global.get $esp) (i32.const 4)))
    (call $gs32 (global.get $esp) (global.get $bsearch_key))
    (global.set $esp (i32.sub (global.get $esp) (i32.const 4)))
    (call $gs32 (global.get $esp) (global.get $bsearch_thunk))
    (global.set $eip (global.get $bsearch_compar))
    (global.set $steps (i32.const 0))
  )

  (func $handle_bsearch (param $arg0 i32) (param $arg1 i32) (param $arg2 i32) (param $arg3 i32) (param $arg4 i32) (param $name_ptr i32)
    ;; arg0=key, arg1=base, arg2=nmemb, arg3=size, arg4=compar. cdecl → caller
    ;; pops the 5 args; we only save the return address and leave args in place.
    (global.set $bsearch_ret    (call $gl32 (global.get $esp)))
    (global.set $bsearch_key    (local.get $arg0))
    (global.set $bsearch_base   (local.get $arg1))
    (global.set $bsearch_size   (local.get $arg3))
    (global.set $bsearch_compar (local.get $arg4))
    (global.set $bsearch_low    (i32.const 0))
    (global.set $bsearch_high   (local.get $arg2))
    ;; Empty array or NULL comparator → return NULL immediately.
    (if (i32.or (i32.eqz (local.get $arg2)) (i32.eqz (local.get $arg4)))
      (then
        (global.set $eax (i32.const 0))
        (global.set $esp (i32.add (global.get $esp) (i32.const 4)))
        (return)))
    (call $bsearch_probe)
  )

  ;; ── Minimal OLE IStorage (Comic Chat compound-file FileNew) ────
  ;; Object layout (guest heap): +0 lpVtbl, +4 refcount.
  ;; Vtable methods dispatch via CACA0030 + method index (see 09b-dispatch).

  ;; IID_IUnknown / IID_IStorage share Data2..Data4; only Data1 differs
  ;; (0 vs 0xB). Returns 1 on match.
  (func $ole_riid_is_iunknown_or_istorage (param $riid i32) (result i32)
    (local $wa i32) (local $d1 i32)
    (if (i32.eqz (local.get $riid)) (then (return (i32.const 0))))
    (local.set $wa (call $g2w (local.get $riid)))
    (local.set $d1 (i32.load (local.get $wa)))
    (if (i32.and
          (i32.or (i32.eqz (local.get $d1)) (i32.eq (local.get $d1) (i32.const 0xB)))
          (i32.and
            (i32.eqz (i32.load (i32.add (local.get $wa) (i32.const 4))))
            (i32.and
              (i32.eq (i32.load (i32.add (local.get $wa) (i32.const 8))) (i32.const 0x000000C0))
              (i32.eq (i32.load (i32.add (local.get $wa) (i32.const 12))) (i32.const 0x46000000)))))
      (then (return (i32.const 1))))
    (i32.const 0))

  (func $ole_ensure_istorage_vtbl (result i32)
    (local $i i32) (local $thunk_wa i32) (local $thunk_guest i32)
    (local $vtbl_guest i32) (local $vtbl_wa i32)
    (if (global.get $OLE_VTBL_ISTORAGE)
      (then (return (global.get $OLE_VTBL_ISTORAGE))))
    ;; 18 IStorage methods
    (local.set $vtbl_guest (call $heap_alloc (i32.const 72)))
    (local.set $vtbl_wa (call $g2w (local.get $vtbl_guest)))
    (local.set $i (i32.const 0))
    (block $done (loop $lp
      (br_if $done (i32.ge_u (local.get $i) (i32.const 18)))
      (local.set $thunk_wa (i32.add (global.get $THUNK_BASE)
        (i32.mul (global.get $num_thunks) (i32.const 8))))
      (i32.store (local.get $thunk_wa) (i32.const 0xCACA0030))
      (i32.store (i32.add (local.get $thunk_wa) (i32.const 4)) (local.get $i))
      (local.set $thunk_guest (i32.add
        (i32.sub (local.get $thunk_wa) (global.get $GUEST_BASE))
        (global.get $image_base)))
      (i32.store (i32.add (local.get $vtbl_wa) (i32.mul (local.get $i) (i32.const 4)))
        (local.get $thunk_guest))
      (global.set $num_thunks (i32.add (global.get $num_thunks) (i32.const 1)))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br $lp)))
    (call $update_thunk_end)
    (global.set $OLE_VTBL_ISTORAGE (local.get $vtbl_guest))
    (local.get $vtbl_guest))

  ;; Stack still holds StgCreateDocfile args; stdcall-clean 4 args.
  (func $handle_StgCreateDocfile_soft
    (local $pp i32) (local $obj i32) (local $vtbl i32)
    (local.set $pp (call $gl32 (i32.add (global.get $esp) (i32.const 16))))
    (local.set $vtbl (call $ole_ensure_istorage_vtbl))
    (local.set $obj (call $heap_alloc (i32.const 8)))
    (if (i32.eqz (local.get $obj))
      (then
        (if (local.get $pp)
          (then (i32.store (call $g2w (local.get $pp)) (i32.const 0))))
        (global.set $eax (i32.const 0x8007000E)) ;; E_OUTOFMEMORY
        (global.set $esp (i32.add (global.get $esp) (i32.const 20)))
        (return)))
    (i32.store (call $g2w (local.get $obj)) (local.get $vtbl))
    (i32.store (i32.add (call $g2w (local.get $obj)) (i32.const 4)) (i32.const 1))
    (if (local.get $pp)
      (then (i32.store (call $g2w (local.get $pp)) (local.get $obj))))
    (global.set $eax (i32.const 0)) ;; S_OK
    (global.set $esp (i32.add (global.get $esp) (i32.const 20))))

  ;; method: 0=QI … 17=Stat. Args still on guest stack (stdcall, this first).
  (func $handle_istorage_method (param $method i32)
    (local $this i32) (local $wa i32) (local $rc i32)
    (local $riid i32) (local $ppv i32) (local $nbytes i32)
    (local.set $this (call $gl32 (i32.add (global.get $esp) (i32.const 4))))
    ;; QueryInterface(this, riid, ppv) — 3 args
    (if (i32.eqz (local.get $method))
      (then
        (local.set $riid (call $gl32 (i32.add (global.get $esp) (i32.const 8))))
        (local.set $ppv (call $gl32 (i32.add (global.get $esp) (i32.const 12))))
        (if (i32.and (local.get $ppv)
              (call $ole_riid_is_iunknown_or_istorage (local.get $riid)))
          (then
            (i32.store (call $g2w (local.get $ppv)) (local.get $this))
            ;; AddRef
            (local.set $wa (call $g2w (local.get $this)))
            (local.set $rc (i32.add (i32.load (i32.add (local.get $wa) (i32.const 4))) (i32.const 1)))
            (i32.store (i32.add (local.get $wa) (i32.const 4)) (local.get $rc))
            (global.set $eax (i32.const 0))
            (global.set $esp (i32.add (global.get $esp) (i32.const 16)))
            (return)))
        (if (local.get $ppv)
          (then (i32.store (call $g2w (local.get $ppv)) (i32.const 0))))
        (global.set $eax (i32.const 0x80004002)) ;; E_NOINTERFACE
        (global.set $esp (i32.add (global.get $esp) (i32.const 16)))
        (return)))
    ;; AddRef(this) — 1 arg
    (if (i32.eq (local.get $method) (i32.const 1))
      (then
        (local.set $wa (call $g2w (local.get $this)))
        (local.set $rc (i32.add (i32.load (i32.add (local.get $wa) (i32.const 4))) (i32.const 1)))
        (i32.store (i32.add (local.get $wa) (i32.const 4)) (local.get $rc))
        (global.set $eax (local.get $rc))
        (global.set $esp (i32.add (global.get $esp) (i32.const 8)))
        (return)))
    ;; Release(this) — 1 arg
    (if (i32.eq (local.get $method) (i32.const 2))
      (then
        (local.set $wa (call $g2w (local.get $this)))
        (local.set $rc (i32.sub (i32.load (i32.add (local.get $wa) (i32.const 4))) (i32.const 1)))
        (i32.store (i32.add (local.get $wa) (i32.const 4)) (local.get $rc))
        (if (i32.eqz (local.get $rc))
          (then (call $heap_free (local.get $this))))
        (global.set $eax (local.get $rc))
        (global.set $esp (i32.add (global.get $esp) (i32.const 8)))
        (return)))
    ;; Remaining IStorage methods: E_NOTIMPL + correct stdcall cleanup.
    ;; nargs (incl. this): 5,5,5,6,5,5,2,1,5,2,3,5,2,3,3
    (local.set $nbytes
      (if (result i32) (i32.eq (local.get $method) (i32.const 6)) ;; OpenStorage
        (then (i32.const 28))
        (else (if (result i32) (i32.or
              (i32.eq (local.get $method) (i32.const 9))   ;; Commit
              (i32.or (i32.eq (local.get $method) (i32.const 12))  ;; DestroyElement
                      (i32.eq (local.get $method) (i32.const 15)))) ;; SetClass
          (then (i32.const 12))
          (else (if (result i32) (i32.eq (local.get $method) (i32.const 10)) ;; Revert
            (then (i32.const 8))
            (else (if (result i32) (i32.or
                  (i32.eq (local.get $method) (i32.const 13)) ;; RenameElement
                  (i32.or (i32.eq (local.get $method) (i32.const 16)) ;; SetStateBits
                          (i32.eq (local.get $method) (i32.const 17)))) ;; Stat
              (then (i32.const 16))
              (else (i32.const 24)))))))))) ;; Create/Open Stream/Storage, CopyTo, Move, Enum, SetElementTimes
    ;; Null **out iface for CreateStream/OpenStream/CreateStorage/OpenStorage.
    (if (i32.and (i32.ge_u (local.get $method) (i32.const 3))
                  (i32.le_u (local.get $method) (i32.const 6)))
      (then
        (local.set $ppv (call $gl32 (i32.add (global.get $esp)
          (if (result i32) (i32.eq (local.get $method) (i32.const 6))
            (then (i32.const 24)) (else (i32.const 20))))))
        (if (local.get $ppv)
          (then (i32.store (call $g2w (local.get $ppv)) (i32.const 0))))))
    (global.set $eax (i32.const 0x80004001)) ;; E_NOTIMPL
    (global.set $esp (i32.add (global.get $esp) (local.get $nbytes)))
  )

  ;; fallback: unknown API — soft-stubs (PuTTY caret/IME/winsock + WordPad
  ;; face/metrics names missing from api_table.json), then crash.
  ;; Match by FNV-1a of the import name ($hash_api_name); stdcall ret+args
  ;; cleanup matches each signature.
  (func $handle_fallback (param $name_ptr i32) (param $api_id i32)
    (local $h i32) (local $dst i32) (local $n i32) (local $pp i32)
    (local.set $h (call $hash_api_name (local.get $name_ptr)))
    ;; SetCaretPos(x, y) → BOOL — 2 args
    (if (i32.eq (local.get $h) (i32.const 0x843e7db8))
      (then
        (global.set $eax (i32.const 1))
        (global.set $esp (i32.add (global.get $esp) (i32.const 12)))
        (return)))
    ;; CreateCaret(hwnd, bitmap, w, h) → BOOL — 4 args
    (if (i32.eq (local.get $h) (i32.const 0x507df8f0))
      (then
        (global.set $eax (i32.const 1))
        (global.set $esp (i32.add (global.get $esp) (i32.const 20)))
        (return)))
    ;; DestroyCaret() → BOOL — 0 args
    (if (i32.eq (local.get $h) (i32.const 0xac736ba8))
      (then
        (global.set $eax (i32.const 1))
        (global.set $esp (i32.add (global.get $esp) (i32.const 4)))
        (return)))
    ;; HideCaret(hwnd) → BOOL — 1 arg
    (if (i32.eq (local.get $h) (i32.const 0xa861c4e0))
      (then
        (global.set $eax (i32.const 1))
        (global.set $esp (i32.add (global.get $esp) (i32.const 8)))
        (return)))
    ;; ShowCaret(hwnd) → BOOL — 1 arg
    (if (i32.eq (local.get $h) (i32.const 0xc12b5c03))
      (then
        (global.set $eax (i32.const 1))
        (global.set $esp (i32.add (global.get $esp) (i32.const 8)))
        (return)))
    ;; GetCaretBlinkTime() → UINT — 0 args (default ~530ms)
    (if (i32.eq (local.get $h) (i32.const 0x2ff1d0c5))
      (then
        (global.set $eax (i32.const 530))
        (global.set $esp (i32.add (global.get $esp) (i32.const 4)))
        (return)))
    ;; ImmSetCompositionWindow(hIMC, lpCompForm) → BOOL — 2 args (no IME)
    (if (i32.eq (local.get $h) (i32.const 0x36926b84))
      (then
        (global.set $eax (i32.const 1))
        (global.set $esp (i32.add (global.get $esp) (i32.const 12)))
        (return)))
    ;; ImmSetCompositionFontA(hIMC, lf) → BOOL — 2 args
    (if (i32.eq (local.get $h) (i32.const 0x30fe0dac))
      (then
        (global.set $eax (i32.const 1))
        (global.set $esp (i32.add (global.get $esp) (i32.const 12)))
        (return)))
    ;; ImmGetCompositionStringW/A(hIMC, index, buf, len) → LONG — 4 args (no data)
    (if (i32.or
          (i32.eq (local.get $h) (i32.const 0x2a3e782e))
          (i32.eq (local.get $h) (i32.const 0x1c3e6224)))
      (then
        (global.set $eax (i32.const 0))
        (global.set $esp (i32.add (global.get $esp) (i32.const 20)))
        (return)))
    ;; ImmNotifyIME(hIMC, action, index, value) → BOOL — 4 args
    (if (i32.eq (local.get $h) (i32.const 0x86f52f68))
      (then
        (global.set $eax (i32.const 0))
        (global.set $esp (i32.add (global.get $esp) (i32.const 20)))
        (return)))
    ;; TranslateCharsetInfo(lpSrc, lpCs, flags) → BOOL — 3 args
    (if (i32.eq (local.get $h) (i32.const 0x90a27f7f))
      (then
        (global.set $eax (i32.const 0))
        (global.set $esp (i32.add (global.get $esp) (i32.const 16)))
        (return)))
    ;; GetDoubleClickTime() → UINT — 0 args (default 500ms)
    (if (i32.eq (local.get $h) (i32.const 0x7e49f02b))
      (then
        (global.set $eax (i32.const 500))
        (global.set $esp (i32.add (global.get $esp) (i32.const 4)))
        (return)))
    ;; GetTextFaceA(hdc, nCount, lpFaceName) → int. 3-arg stdcall.
    ;; For fallback we re-read from the guest stack: [esp+4]=hdc, +8=nCount, +12=lp.
    (if (i32.eq (local.get $h) (i32.const 0x926968d0))
      (then
        (local.set $n (call $gl32 (i32.add (global.get $esp) (i32.const 8))))
        (local.set $dst (call $gl32 (i32.add (global.get $esp) (i32.const 12))))
        (if (i32.eqz (local.get $dst))
          (then
            (global.set $eax (i32.const 6)) ;; chars needed for "Arial"
            (global.set $esp (i32.add (global.get $esp) (i32.const 16)))
            (return)))
        (local.set $dst (call $g2w (local.get $dst)))
        (if (i32.gt_s (local.get $n) (i32.const 0))
          (then
            (i32.store8 (local.get $dst) (i32.const 0x41)) ;; A
            (if (i32.gt_s (local.get $n) (i32.const 1))
              (then (i32.store8 (i32.add (local.get $dst) (i32.const 1)) (i32.const 0x72)))) ;; r
            (if (i32.gt_s (local.get $n) (i32.const 2))
              (then (i32.store8 (i32.add (local.get $dst) (i32.const 2)) (i32.const 0x69)))) ;; i
            (if (i32.gt_s (local.get $n) (i32.const 3))
              (then (i32.store8 (i32.add (local.get $dst) (i32.const 3)) (i32.const 0x61)))) ;; a
            (if (i32.gt_s (local.get $n) (i32.const 4))
              (then (i32.store8 (i32.add (local.get $dst) (i32.const 4)) (i32.const 0x6c)))) ;; l
            (if (i32.gt_s (local.get $n) (i32.const 5))
              (then (i32.store8 (i32.add (local.get $dst) (i32.const 5)) (i32.const 0))))))
        (global.set $eax (i32.const 5))
        (global.set $esp (i32.add (global.get $esp) (i32.const 16)))
        (return)))
    ;; SetKeyboardState(lpKeyState[256]) → BOOL — 1 arg.
    ;; PuTTY writes its key-state snapshot here before ToAscii; we don't keep
    ;; a host-side table (GetKeyboardState still reads live async keys), but
    ;; must accept the call — crashing kills the telnet session on first key.
    (if (i32.eq (local.get $h) (i32.const 0xc5a870af))
      (then
        (global.set $eax (i32.const 1))
        (global.set $esp (i32.add (global.get $esp) (i32.const 8)))
        (return)))
    ;; ImageList_Add(himl, hbmImage, hbmMask) → int — 3 args.
    ;; Comic Chat's AddToImageList on channel JOIN (CIUserJoin → member
    ;; pane icon). Same soft count-bump as ImageList_AddMasked — we don't
    ;; store pixels yet, but the index must be valid for LVSIL_SMALL.
    (if (i32.eq (local.get $h) (i32.const 0x5545ebbe))
      (then
        (local.set $pp (call $gl32 (i32.add (global.get $esp) (i32.const 4)))) ;; himl
        (if (i32.eqz (local.get $pp))
          (then
            (global.set $eax (i32.const 0xffffffff))
            (global.set $esp (i32.add (global.get $esp) (i32.const 16)))
            (return)))
        (local.set $h (i32.load (call $g2w (i32.add (local.get $pp) (i32.const 12))))) ;; count
        (i32.store
          (call $g2w (i32.add (local.get $pp) (i32.const 12)))
          (i32.add (local.get $h) (i32.const 1)))
        (global.set $eax (local.get $h))
        (global.set $esp (i32.add (global.get $esp) (i32.const 16)))
        (return)))
    ;; ImageList_GetImageCount(himl) → int — 1 arg. ListView queries after Add.
    (if (i32.eq (local.get $h) (i32.const 0xc170be31))
      (then
        (local.set $pp (call $gl32 (i32.add (global.get $esp) (i32.const 4))))
        (global.set $eax
          (if (result i32) (i32.eqz (local.get $pp))
            (then (i32.const 0))
            (else (i32.load (call $g2w (i32.add (local.get $pp) (i32.const 12)))))))
        (global.set $esp (i32.add (global.get $esp) (i32.const 8)))
        (return)))
    ;; ImageList_Draw(himl, i, hdcDst, x, y, fStyle) → BOOL — 6 args.
    (if (i32.eq (local.get $h) (i32.const 0x91a114d9))
      (then
        (global.set $eax (i32.const 1))
        (global.set $esp (i32.add (global.get $esp) (i32.const 28)))
        (return)))
    ;; ImageList_DrawEx(…) → BOOL — 10 args.
    (if (i32.eq (local.get $h) (i32.const 0x281c5684))
      (then
        (global.set $eax (i32.const 1))
        (global.set $esp (i32.add (global.get $esp) (i32.const 44)))
        (return)))
    ;; ImageList_GetIconSize(himl, cx, cy) → BOOL — 3 args.
    (if (i32.eq (local.get $h) (i32.const 0x83c48da1))
      (then
        (local.set $pp (call $gl32 (i32.add (global.get $esp) (i32.const 8)))) ;; cx*
        (if (local.get $pp)
          (then (i32.store (call $g2w (local.get $pp)) (i32.const 40))))
        (local.set $pp (call $gl32 (i32.add (global.get $esp) (i32.const 12)))) ;; cy*
        (if (local.get $pp)
          (then (i32.store (call $g2w (local.get $pp)) (i32.const 40))))
        (global.set $eax (i32.const 1))
        (global.set $esp (i32.add (global.get $esp) (i32.const 16)))
        (return)))
    ;; ImageList_Replace(himl, i, hbmImage, hbmMask) → BOOL — 4 args.
    (if (i32.eq (local.get $h) (i32.const 0xd7589385))
      (then
        (global.set $eax (i32.const 1))
        (global.set $esp (i32.add (global.get $esp) (i32.const 20)))
        (return)))
    ;; AddFontResourceA(lpFileName) → int — 1 arg.
    ;; Comic Chat loads COMIC.TTF at InitInstance; we don't private-load
    ;; fonts yet, so report success and let CreateFont fall back to a
    ;; system face with the same name ("Comic Sans MS").
    (if (i32.eq (local.get $h) (i32.const 0x70b2a700))
      (then
        (global.set $eax (i32.const 1))
        (global.set $esp (i32.add (global.get $esp) (i32.const 8)))
        (return)))
    ;; RemoveFontResourceA(lpFileName) → BOOL — 1 arg.
    (if (i32.eq (local.get $h) (i32.const 0xc73bb077))
      (then
        (global.set $eax (i32.const 1))
        (global.set $esp (i32.add (global.get $esp) (i32.const 8)))
        (return)))
    ;; CoGetMalloc(dwMemContext, ppMalloc) → HRESULT — 2 args.
    ;; Comic Chat's MFC/OLE path probes this; until we ship a real IMalloc
    ;; vtable, return E_NOTIMPL and NULL so callers that tolerate failure
    ;; can continue (AfxOleInit itself only needs OleInitialize).
    (if (i32.eq (local.get $h) (i32.const 0xd33476d9))
      (then
        ;; [esp]=ret, [esp+4]=dwMemContext, [esp+8]=ppMalloc
        (local.set $pp (call $gl32 (i32.add (global.get $esp) (i32.const 8))))
        (if (local.get $pp)
          (then (i32.store (call $g2w (local.get $pp)) (i32.const 0))))
        (global.set $eax (i32.const 0x80004001)) ;; E_NOTIMPL
        (global.set $esp (i32.add (global.get $esp) (i32.const 12)))
        (return)))
    ;; StgCreateDocfile(pwcsName, grfMode, reserved, ppstgOpen) → HRESULT — 4 args.
    ;; MFC COleDocument::OnNewDocument (Comic Chat EnableCompoundFile) requires
    ;; a real IStorage* — soft-failing returns FALSE from ProcessShellCommand.
    ;; Hand out a minimal in-memory IStorage (QI/AddRef/Release; other methods
    ;; E_NOTIMPL) so FileNew can create the SDI frame.
    (if (i32.eq (local.get $h) (i32.const 0xbd3199ed))
      (then
        (call $handle_StgCreateDocfile_soft)
        (return)))
    ;; GDI path APIs — Comic Chat CUnitPanel::DrawBorder uses BeginPath /
    ;; MoveTo/LineTo/CloseFigure/EndPath/StrokePath. Not in api_table yet;
    ;; soft-success so PageView OnDraw can finish (borders optional).
    ;; BeginPath(hdc) → BOOL — 1 arg
    (if (i32.eq (local.get $h) (i32.const 0xcd1078d5))
      (then
        (global.set $eax (i32.const 1))
        (global.set $esp (i32.add (global.get $esp) (i32.const 8)))
        (return)))
    ;; EndPath(hdc) → BOOL — 1 arg
    (if (i32.eq (local.get $h) (i32.const 0x4872cd19))
      (then
        (global.set $eax (i32.const 1))
        (global.set $esp (i32.add (global.get $esp) (i32.const 8)))
        (return)))
    ;; StrokePath(hdc) → BOOL — 1 arg
    (if (i32.eq (local.get $h) (i32.const 0x75c477e6))
      (then
        (global.set $eax (i32.const 1))
        (global.set $esp (i32.add (global.get $esp) (i32.const 8)))
        (return)))
    ;; CloseFigure(hdc) → BOOL — 1 arg
    (if (i32.eq (local.get $h) (i32.const 0x2e9ff3d3))
      (then
        (global.set $eax (i32.const 1))
        (global.set $esp (i32.add (global.get $esp) (i32.const 8)))
        (return)))
    ;; AbortPath(hdc) → BOOL — 1 arg
    (if (i32.eq (local.get $h) (i32.const 0xae8faa22))
      (then
        (global.set $eax (i32.const 1))
        (global.set $esp (i32.add (global.get $esp) (i32.const 8)))
        (return)))
    ;; FillPath(hdc) → BOOL — 1 arg
    (if (i32.eq (local.get $h) (i32.const 0xac49a33f))
      (then
        (global.set $eax (i32.const 1))
        (global.set $esp (i32.add (global.get $esp) (i32.const 8)))
        (return)))
    ;; StrokeAndFillPath(hdc) → BOOL — 1 arg
    (if (i32.eq (local.get $h) (i32.const 0x156fea4c))
      (then
        (global.set $eax (i32.const 1))
        (global.set $esp (i32.add (global.get $esp) (i32.const 8)))
        (return)))
    ;; CharUpperBuffA(lpsz, cchLength) → DWORD — 2 args. Comic Chat's
    ;; ChatInitialize / Connect path uppercases nick/server buffers.
    (if (i32.eq (local.get $h) (i32.const 0x005424e9))
      (then
        (local.set $pp (call $gl32 (i32.add (global.get $esp) (i32.const 4)))) ;; lpsz
        (local.set $h (call $gl32 (i32.add (global.get $esp) (i32.const 8)))) ;; cch (reuse $h)
        (if (i32.and (local.get $pp) (local.get $h))
          (then
            (local.set $pp (call $g2w (local.get $pp)))
            (block $done (loop $lp
              (br_if $done (i32.eqz (local.get $h)))
              (local.set $api_id (i32.load8_u (local.get $pp))) ;; reuse as char
              (if (i32.and
                    (i32.ge_u (local.get $api_id) (i32.const 0x61))
                    (i32.le_u (local.get $api_id) (i32.const 0x7a)))
                (then (i32.store8 (local.get $pp)
                        (i32.sub (local.get $api_id) (i32.const 0x20)))))
              (local.set $pp (i32.add (local.get $pp) (i32.const 1)))
              (local.set $h (i32.sub (local.get $h) (i32.const 1)))
              (br $lp)))))
        (global.set $eax (call $gl32 (i32.add (global.get $esp) (i32.const 8))))
        (global.set $esp (i32.add (global.get $esp) (i32.const 12)))
        (return)))
    ;; CharLowerBuffA(lpsz, cchLength) → DWORD — 2 args.
    (if (i32.eq (local.get $h) (i32.const 0xcb851d62))
      (then
        (local.set $pp (call $gl32 (i32.add (global.get $esp) (i32.const 4))))
        (local.set $h (call $gl32 (i32.add (global.get $esp) (i32.const 8))))
        (if (i32.and (local.get $pp) (local.get $h))
          (then
            (local.set $pp (call $g2w (local.get $pp)))
            (block $done (loop $lp
              (br_if $done (i32.eqz (local.get $h)))
              (local.set $api_id (i32.load8_u (local.get $pp)))
              (if (i32.and
                    (i32.ge_u (local.get $api_id) (i32.const 0x41))
                    (i32.le_u (local.get $api_id) (i32.const 0x5a)))
                (then (i32.store8 (local.get $pp)
                        (i32.add (local.get $api_id) (i32.const 0x20)))))
              (local.set $pp (i32.add (local.get $pp) (i32.const 1)))
              (local.set $h (i32.sub (local.get $h) (i32.const 1)))
              (br $lp)))))
        (global.set $eax (call $gl32 (i32.add (global.get $esp) (i32.const 8))))
        (global.set $esp (i32.add (global.get $esp) (i32.const 12)))
        (return)))
    ;; ── Winsock soft stubs (PuTTY GetProcAddress path) ─────────────
    ;; Args still sit on the guest stack; read them, then stdcall-clean.
    ;; The #798 surface goes FIRST: where the two overlap (getservbyname) its
    ;; real implementation wins over the older "return NULL" stub.
    (if (call $winsock_soft_stub2 (local.get $h))
      (then (return)))
    (if (call $winsock_soft_stub (local.get $h))
      (then (return)))
    (call $host_log_i32 (local.get $api_id))
    (call $host_crash_unimplemented
      (local.get $name_ptr)
      (global.get $esp)
      (global.get $eip)
      (global.get $ebp))
    (unreachable)
  )

  ;; True when GetProcAddress may return a soft-stub thunk (api_id=0xFFFF)
  ;; for this name. `name_wa` is a WASM pointer to a NUL-terminated ASCII name
  ;; (same form $lookup_api_id / $hash_api_name expect).
  (func $winsock_gpa_allow (param $name_wa i32) (result i32)
    (i32.or
      (call $winsock_hash_is_soft (call $hash_api_name (local.get $name_wa)))
      (call $winsock_hash_is_soft2 (call $hash_api_name (local.get $name_wa))))
  )

  (func $winsock_hash_is_soft (param $h i32) (result i32)
    (i32.or (i32.or (i32.or (i32.or
      (i32.eq (local.get $h) (i32.const 0xa2fdb778))  ;; htonl
      (i32.eq (local.get $h) (i32.const 0x9b4be08c))) ;; ntohl
      (i32.or
        (i32.eq (local.get $h) (i32.const 0xb24c04c1))  ;; ntohs
        (i32.eq (local.get $h) (i32.const 0xeeb619ba)))) ;; inet_ntoa
      (i32.or (i32.or
        (i32.eq (local.get $h) (i32.const 0xc7535f2e))  ;; bind
        (i32.eq (local.get $h) (i32.const 0x3b3b76a6))) ;; listen
        (i32.or
          (i32.eq (local.get $h) (i32.const 0x08247e29))  ;; accept
          (i32.eq (local.get $h) (i32.const 0xf8206a4b))))) ;; shutdown
      (i32.or (i32.or (i32.or
        (i32.eq (local.get $h) (i32.const 0x76be7fe9))  ;; getservbyname
        (i32.eq (local.get $h) (i32.const 0xeec8fdb4))) ;; getpeername
        (i32.or
          (i32.eq (local.get $h) (i32.const 0x9b8e7ddc))  ;; getsockname
          (i32.eq (local.get $h) (i32.const 0x1a8be126)))) ;; WSAAsyncSelect
        (i32.or (i32.or (i32.or
          (i32.eq (local.get $h) (i32.const 0xf0ec5e8e))  ;; WSAEventSelect
          (i32.eq (local.get $h) (i32.const 0x889758b6))) ;; WSAEnumNetworkEvents
          (i32.or
            (i32.eq (local.get $h) (i32.const 0x6ed76a1b))  ;; WSAIoctl
            (i32.eq (local.get $h) (i32.const 0xdd58403c)))) ;; getsockopt
          (i32.or (i32.or
            (i32.eq (local.get $h) (i32.const 0x8489a1ea))  ;; sendto
            (i32.eq (local.get $h) (i32.const 0x885f273d))) ;; recvfrom
            (i32.or (i32.or
              (i32.eq (local.get $h) (i32.const 0xb844e89a))  ;; gethostname
              (i32.eq (local.get $h) (i32.const 0x218e6768))) ;; WSASetLastError
              (i32.eq (local.get $h) (i32.const 0xe8e269a3))))))) ;; gethostbyaddr
  )

  ;; Map a WSOCK32 export ordinal → FNV hash used by $winsock_soft_stub.
  ;; Returns 0 when the ordinal is not a soft-stub (caller should fall through).
  (func $winsock_soft_hash_for_ordinal (param $ord i32) (result i32)
    (if (i32.eq (local.get $ord) (i32.const 101))
      (then (return (i32.const 0x1a8be126)))) ;; WSAAsyncSelect
    (if (i32.eq (local.get $ord) (i32.const 2))
      (then (return (i32.const 0xc7535f2e)))) ;; bind
    (if (i32.eq (local.get $ord) (i32.const 13))
      (then (return (i32.const 0x3b3b76a6)))) ;; listen
    (if (i32.eq (local.get $ord) (i32.const 1))
      (then (return (i32.const 0x08247e29)))) ;; accept
    (if (i32.eq (local.get $ord) (i32.const 22))
      (then (return (i32.const 0xf8206a4b)))) ;; shutdown
    (if (i32.eq (local.get $ord) (i32.const 5))
      (then (return (i32.const 0xeec8fdb4)))) ;; getpeername
    (if (i32.eq (local.get $ord) (i32.const 6))
      (then (return (i32.const 0x9b8e7ddc)))) ;; getsockname
    (if (i32.eq (local.get $ord) (i32.const 7))
      (then (return (i32.const 0xdd58403c)))) ;; getsockopt
    (if (i32.eq (local.get $ord) (i32.const 8))
      (then (return (i32.const 0xa2fdb778)))) ;; htonl
    (if (i32.eq (local.get $ord) (i32.const 14))
      (then (return (i32.const 0x9b4be08c)))) ;; ntohl
    (if (i32.eq (local.get $ord) (i32.const 15))
      (then (return (i32.const 0xb24c04c1)))) ;; ntohs
    (if (i32.eq (local.get $ord) (i32.const 11))
      (then (return (i32.const 0xeeb619ba)))) ;; inet_ntoa
    (if (i32.eq (local.get $ord) (i32.const 17))
      (then (return (i32.const 0x885f273d)))) ;; recvfrom
    (if (i32.eq (local.get $ord) (i32.const 20))
      (then (return (i32.const 0x8489a1ea)))) ;; sendto
    (if (i32.eq (local.get $ord) (i32.const 51))
      (then (return (i32.const 0xe8e269a3)))) ;; gethostbyaddr
    (if (i32.eq (local.get $ord) (i32.const 57))
      (then (return (i32.const 0xb844e89a)))) ;; gethostname
    (if (i32.eq (local.get $ord) (i32.const 112))
      (then (return (i32.const 0x218e6768)))) ;; WSASetLastError
    (i32.const 0)
  )

  ;; Implement soft-stubbed winsock APIs. Returns 1 if handled.
  ;; Args still sit on the guest stack at entry; stdcall-clean before return.
  (func $winsock_soft_stub (param $h i32) (result i32)
    (local $a0 i32) (local $a1 i32) (local $a2 i32) (local $a3 i32)
    (local $wa i32) (local $addr i32) (local $i i32) (local $n i32) (local $oct i32)
    (local.set $a0 (call $gl32 (i32.add (global.get $esp) (i32.const 4))))
    (local.set $a1 (call $gl32 (i32.add (global.get $esp) (i32.const 8))))
    (local.set $a2 (call $gl32 (i32.add (global.get $esp) (i32.const 12))))
    (local.set $a3 (call $gl32 (i32.add (global.get $esp) (i32.const 16))))
    ;; htonl / ntohl — 32-bit byte swap, 1 arg
    (if (i32.or (i32.eq (local.get $h) (i32.const 0xa2fdb778))
                 (i32.eq (local.get $h) (i32.const 0x9b4be08c)))
      (then
        (global.set $eax (i32.or (i32.or
          (i32.shl (i32.and (local.get $a0) (i32.const 0xFF)) (i32.const 24))
          (i32.shl (i32.and (local.get $a0) (i32.const 0xFF00)) (i32.const 8)))
          (i32.or
            (i32.shr_u (i32.and (local.get $a0) (i32.const 0xFF0000)) (i32.const 8))
            (i32.shr_u (i32.and (local.get $a0) (i32.const 0xFF000000)) (i32.const 24)))))
        (global.set $esp (i32.add (global.get $esp) (i32.const 8)))
        (return (i32.const 1))))
    ;; ntohs — 16-bit byte swap, 1 arg
    (if (i32.eq (local.get $h) (i32.const 0xb24c04c1))
      (then
        (global.set $eax (i32.or
          (i32.shl (i32.and (local.get $a0) (i32.const 0xFF)) (i32.const 8))
          (i32.and (i32.shr_u (local.get $a0) (i32.const 8)) (i32.const 0xFF))))
        (global.set $esp (i32.add (global.get $esp) (i32.const 8)))
        (return (i32.const 1))))
    ;; inet_ntoa(in_addr by value as u32) — 1 arg; guest ptr to static "a.b.c.d"
    (if (i32.eq (local.get $h) (i32.const 0xeeb619ba))
      (then
        (if (i32.eqz (global.get $winsock_ntoa))
          (then (global.set $winsock_ntoa (call $heap_alloc (i32.const 16)))))
        (local.set $wa (call $g2w (global.get $winsock_ntoa)))
        (local.set $addr (local.get $a0))
        (local.set $i (i32.const 0))
        (local.set $oct (i32.const 0))
        (loop $octs
          (local.set $n (i32.and (local.get $addr) (i32.const 0xFF)))
          (if (i32.ge_u (local.get $n) (i32.const 100))
            (then
              (i32.store8 (i32.add (local.get $wa) (local.get $i))
                (i32.add (i32.const 0x30) (i32.div_u (local.get $n) (i32.const 100))))
              (local.set $i (i32.add (local.get $i) (i32.const 1)))
              (local.set $n (i32.rem_u (local.get $n) (i32.const 100)))
              (i32.store8 (i32.add (local.get $wa) (local.get $i))
                (i32.add (i32.const 0x30) (i32.div_u (local.get $n) (i32.const 10))))
              (local.set $i (i32.add (local.get $i) (i32.const 1)))
              (local.set $n (i32.rem_u (local.get $n) (i32.const 10))))
            (else (if (i32.ge_u (local.get $n) (i32.const 10))
              (then
                (i32.store8 (i32.add (local.get $wa) (local.get $i))
                  (i32.add (i32.const 0x30) (i32.div_u (local.get $n) (i32.const 10))))
                (local.set $i (i32.add (local.get $i) (i32.const 1)))
                (local.set $n (i32.rem_u (local.get $n) (i32.const 10)))))))
          (i32.store8 (i32.add (local.get $wa) (local.get $i))
            (i32.add (i32.const 0x30) (local.get $n)))
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (local.set $oct (i32.add (local.get $oct) (i32.const 1)))
          (local.set $addr (i32.shr_u (local.get $addr) (i32.const 8)))
          (if (i32.lt_u (local.get $oct) (i32.const 4))
            (then
              (i32.store8 (i32.add (local.get $wa) (local.get $i)) (i32.const 0x2E))
              (local.set $i (i32.add (local.get $i) (i32.const 1)))
              (br $octs))))
        (i32.store8 (i32.add (local.get $wa) (local.get $i)) (i32.const 0))
        (global.set $eax (global.get $winsock_ntoa))
        (global.set $esp (i32.add (global.get $esp) (i32.const 8)))
        (return (i32.const 1))))
    ;; bind — success no-op, 3 args
    (if (i32.eq (local.get $h) (i32.const 0xc7535f2e))
      (then
        (global.set $eax (i32.const 0))
        (global.set $esp (i32.add (global.get $esp) (i32.const 16)))
        (return (i32.const 1))))
    ;; listen — 2 args
    (if (i32.eq (local.get $h) (i32.const 0x3b3b76a6))
      (then
        (global.set $eax (i32.const 0))
        (global.set $esp (i32.add (global.get $esp) (i32.const 12)))
        (return (i32.const 1))))
    ;; accept — 3 args → INVALID_SOCKET
    (if (i32.eq (local.get $h) (i32.const 0x08247e29))
      (then
        (global.set $eax (i32.const -1))
        (global.set $esp (i32.add (global.get $esp) (i32.const 16)))
        (return (i32.const 1))))
    ;; shutdown — 2 args
    (if (i32.eq (local.get $h) (i32.const 0xf8206a4b))
      (then
        (global.set $eax (i32.const 0))
        (global.set $esp (i32.add (global.get $esp) (i32.const 12)))
        (return (i32.const 1))))
    ;; getservbyname — NULL (caller uses literal port)
    (if (i32.eq (local.get $h) (i32.const 0x76be7fe9))
      (then
        (global.set $eax (i32.const 0))
        (global.set $esp (i32.add (global.get $esp) (i32.const 12)))
        (return (i32.const 1))))
    ;; getpeername / getsockname — SOCKET_ERROR, 3 args
    (if (i32.or (i32.eq (local.get $h) (i32.const 0xeec8fdb4))
                 (i32.eq (local.get $h) (i32.const 0x9b8e7ddc)))
      (then
        (global.set $eax (i32.const -1))
        (global.set $esp (i32.add (global.get $esp) (i32.const 16)))
        (return (i32.const 1))))
    ;; WSAAsyncSelect(s, hwnd, wMsg, lEvent) — 4 args
    (if (i32.eq (local.get $h) (i32.const 0x1a8be126))
      (then
        (global.set $eax (call $host_sock_async_select
          (local.get $a0) (local.get $a1) (local.get $a2) (local.get $a3)))
        (global.set $esp (i32.add (global.get $esp) (i32.const 20)))
        (return (i32.const 1))))
    ;; WSAEventSelect — 3 args
    (if (i32.eq (local.get $h) (i32.const 0xf0ec5e8e))
      (then
        (global.set $eax (i32.const 0))
        (global.set $esp (i32.add (global.get $esp) (i32.const 16)))
        (return (i32.const 1))))
    ;; WSAEnumNetworkEvents — 3 args
    (if (i32.eq (local.get $h) (i32.const 0x889758b6))
      (then
        (global.set $eax (i32.const 0))
        (global.set $esp (i32.add (global.get $esp) (i32.const 16)))
        (return (i32.const 1))))
    ;; WSAIoctl — 9 args
    (if (i32.eq (local.get $h) (i32.const 0x6ed76a1b))
      (then
        (global.set $eax (i32.const 0))
        (global.set $esp (i32.add (global.get $esp) (i32.const 40)))
        (return (i32.const 1))))
    ;; getsockopt(s, level, optname, optval, optlen) — 5 args. Zero-fill
    ;; optval when present (Comic Chat probes SO_* after connect); success.
    (if (i32.eq (local.get $h) (i32.const 0xdd58403c))
      (then
        (local.set $a0 (call $gl32 (i32.add (global.get $esp) (i32.const 16)))) ;; optval
        (local.set $a1 (call $gl32 (i32.add (global.get $esp) (i32.const 20)))) ;; optlen*
        (if (i32.and (local.get $a0) (local.get $a1))
          (then
            (local.set $n (call $gl32 (local.get $a1)))
            (if (i32.gt_u (local.get $n) (i32.const 64))
              (then (local.set $n (i32.const 64))))
            (local.set $wa (call $g2w (local.get $a0)))
            (local.set $i (i32.const 0))
            (block $zdone (loop $z
              (br_if $zdone (i32.ge_u (local.get $i) (local.get $n)))
              (i32.store8 (i32.add (local.get $wa) (local.get $i)) (i32.const 0))
              (local.set $i (i32.add (local.get $i) (i32.const 1)))
              (br $z)))))
        (global.set $eax (i32.const 0))
        (global.set $esp (i32.add (global.get $esp) (i32.const 24)))
        (return (i32.const 1))))
    ;; sendto(s, buf, len, flags, to, tolen) — 6 args; ignore destination,
    ;; forward to the connected TCP stream (IRC path).
    (if (i32.eq (local.get $h) (i32.const 0x8489a1ea))
      (then
        (global.set $eax (call $host_sock_send
          (local.get $a0) (call $g2w (local.get $a1)) (local.get $a2)))
        (global.set $esp (i32.add (global.get $esp) (i32.const 28)))
        (return (i32.const 1))))
    ;; recvfrom(s, buf, len, flags, from, fromlen) — 6 args; ignore source.
    (if (i32.eq (local.get $h) (i32.const 0x885f273d))
      (then
        (global.set $eax (call $host_sock_recv
          (local.get $a0) (call $g2w (local.get $a1)) (local.get $a2)))
        (global.set $esp (i32.add (global.get $esp) (i32.const 28)))
        (return (i32.const 1))))
    ;; gethostname(name, namelen) — 2 args; report "pc".
    (if (i32.eq (local.get $h) (i32.const 0xb844e89a))
      (then
        (if (i32.and (local.get $a0) (i32.gt_s (local.get $a1) (i32.const 2)))
          (then
            (local.set $wa (call $g2w (local.get $a0)))
            (i32.store8 (local.get $wa) (i32.const 0x70))             ;; 'p'
            (i32.store8 (i32.add (local.get $wa) (i32.const 1)) (i32.const 0x63)) ;; 'c'
            (i32.store8 (i32.add (local.get $wa) (i32.const 2)) (i32.const 0))))
        (global.set $eax (i32.const 0))
        (global.set $esp (i32.add (global.get $esp) (i32.const 12)))
        (return (i32.const 1))))
    ;; WSASetLastError(iError) — 1 arg; no-op (host tracks last error).
    (if (i32.eq (local.get $h) (i32.const 0x218e6768))
      (then
        (global.set $eax (i32.const 0))
        (global.set $esp (i32.add (global.get $esp) (i32.const 8)))
        (return (i32.const 1))))
    ;; gethostbyaddr — 3 args → NULL (Comic Chat uses dotted IPs / gethostbyname).
    (if (i32.eq (local.get $h) (i32.const 0xe8e269a3))
      (then
        (global.set $eax (i32.const 0))
        (global.set $esp (i32.add (global.get $esp) (i32.const 16)))
        (return (i32.const 1))))
    (i32.const 0)
  )

  ;; ══ pc-local (zz-winsock-surface.patch, issue #798) ═══════════════════════
  ;; The rest of the ws2_32 surface a period program reaches for. Before this,
  ;; anything outside api_table.json + $winsock_soft_stub above TRAPPED — the
  ;; runtime printed "UNIMPLEMENTED API: <name>" to a console nobody had open
  ;; and executed `unreachable`, so the guest just died (that's how #798's
  ;; inet_ntoa was found, and #797 now turns every such trap into a dialog).
  ;;
  ;; These entries do the two things WAT must own — read the stdcall args and
  ;; clean the guest stack — and hand the work to ONE host import,
  ;; $host_sock_api(op, …). The op codes and every struct layout live in
  ;; js/apps/wine/worker/ws2-api.ts (WS2_OP), where they're unit-tested.
  ;; Pointer args go through $g2w_or0 (NULL-safe guest→wasm).

  (func $winsock_hash_is_soft2 (param $h i32) (result i32)
    (i32.or (i32.or (i32.or (i32.or
      (i32.eq (local.get $h) (i32.const 0xb844e89a))  ;; gethostname
      (i32.eq (local.get $h) (i32.const 0xdd58403c))) ;; getsockopt
      (i32.or
        (i32.eq (local.get $h) (i32.const 0xe99a661a))  ;; __WSAFDIsSet
        (i32.eq (local.get $h) (i32.const 0x218e6768)))) ;; WSASetLastError
      (i32.or (i32.or
        (i32.eq (local.get $h) (i32.const 0x76be7fe9))  ;; getservbyname
        (i32.eq (local.get $h) (i32.const 0xe65aee8d))) ;; getservbyport
        (i32.or
          (i32.eq (local.get $h) (i32.const 0xfdb93e0d))  ;; getprotobyname
          (i32.eq (local.get $h) (i32.const 0xc829cbbb))))) ;; getprotobynumber
      (i32.or (i32.or (i32.or (i32.or
        (i32.eq (local.get $h) (i32.const 0xe8e269a3))  ;; gethostbyaddr
        (i32.eq (local.get $h) (i32.const 0xdfb6021d))) ;; inet_ntop
        (i32.or
          (i32.eq (local.get $h) (i32.const 0xc5c336e5))  ;; inet_pton
          (i32.eq (local.get $h) (i32.const 0x9467f52c)))) ;; getaddrinfo
        (i32.or (i32.or
          (i32.eq (local.get $h) (i32.const 0x36bc6608))  ;; freeaddrinfo
          (i32.eq (local.get $h) (i32.const 0x8489a1ea))) ;; sendto
          (i32.or
            (i32.eq (local.get $h) (i32.const 0x885f273d))  ;; recvfrom
            (i32.eq (local.get $h) (i32.const 0x94a923e6))))) ;; WSASocketA
        (i32.or (i32.or (i32.or
          (i32.eq (local.get $h) (i32.const 0xa6a9403c))  ;; WSASocketW
          (i32.eq (local.get $h) (i32.const 0xc2bda844))) ;; WSAHtons
          (i32.or
            (i32.eq (local.get $h) (i32.const 0xc9bdb349))  ;; WSAHtonl
            (i32.eq (local.get $h) (i32.const 0xe9c4003c)))) ;; WSANtohs
          (i32.or (i32.or
            (i32.eq (local.get $h) (i32.const 0xe0c3f211))  ;; WSANtohl
            (i32.eq (local.get $h) (i32.const 0xbc9b094d))) ;; WSAIsBlocking
            (i32.or (i32.or
              (i32.eq (local.get $h) (i32.const 0xf83c3c8e))  ;; WSASetBlockingHook
              (i32.eq (local.get $h) (i32.const 0x4a2cf502))) ;; WSAUnhookBlockingHook
              (i32.or
                (i32.eq (local.get $h) (i32.const 0x624b46f7))  ;; WSACancelBlockingCall
                (i32.eq (local.get $h) (i32.const 0xf371be25))))))))) ;; WSACancelAsyncRequest
  )

  ;; Returns 1 if handled (eax set, guest stack cleaned).
  (func $winsock_soft_stub2 (param $h i32) (result i32)
    (local $a0 i32) (local $a1 i32) (local $a2 i32) (local $a3 i32)
    (local $a4 i32) (local $a5 i32) (local $buf i32)
    (local.set $a0 (call $gl32 (i32.add (global.get $esp) (i32.const 4))))
    (local.set $a1 (call $gl32 (i32.add (global.get $esp) (i32.const 8))))
    (local.set $a2 (call $gl32 (i32.add (global.get $esp) (i32.const 12))))
    (local.set $a3 (call $gl32 (i32.add (global.get $esp) (i32.const 16))))
    (local.set $a4 (call $gl32 (i32.add (global.get $esp) (i32.const 20))))
    (local.set $a5 (call $gl32 (i32.add (global.get $esp) (i32.const 24))))

    ;; gethostname(name, namelen) → 0 | SOCKET_ERROR — 2 args
    (if (i32.eq (local.get $h) (i32.const 0xb844e89a))
      (then
        (global.set $eax (call $host_sock_api (i32.const 1)
          (call $g2w_or0 (local.get $a0)) (local.get $a1)
          (i32.const 0) (i32.const 0) (i32.const 0)))
        (global.set $esp (i32.add (global.get $esp) (i32.const 12)))
        (return (i32.const 1))))

    ;; getsockopt(s, level, optname, optval, optlen) — 5 args
    (if (i32.eq (local.get $h) (i32.const 0xdd58403c))
      (then
        (global.set $eax (call $host_sock_api (i32.const 2)
          (local.get $a0) (local.get $a1) (local.get $a2)
          (call $g2w_or0 (local.get $a3)) (call $g2w_or0 (local.get $a4))))
        (global.set $esp (i32.add (global.get $esp) (i32.const 24)))
        (return (i32.const 1))))

    ;; WSASetLastError(err) — 1 arg, no return value
    (if (i32.eq (local.get $h) (i32.const 0x218e6768))
      (then
        (drop (call $host_sock_api (i32.const 3)
          (local.get $a0) (i32.const 0) (i32.const 0) (i32.const 0) (i32.const 0)))
        (global.set $eax (i32.const 0))
        (global.set $esp (i32.add (global.get $esp) (i32.const 8)))
        (return (i32.const 1))))

    ;; __WSAFDIsSet(s, set) — 2 args. FD_ISSET expands to this, so EVERY
    ;; select() caller needs it (it was missing entirely).
    (if (i32.eq (local.get $h) (i32.const 0xe99a661a))
      (then
        (global.set $eax (call $host_sock_api (i32.const 4)
          (local.get $a0) (call $g2w_or0 (local.get $a1))
          (i32.const 0) (i32.const 0) (i32.const 0)))
        (global.set $esp (i32.add (global.get $esp) (i32.const 12)))
        (return (i32.const 1))))

    ;; getservbyname(name, proto) — 2 args; returns a pointer into the static
    ;; servent (winsock's per-thread-static contract).
    (if (i32.eq (local.get $h) (i32.const 0x76be7fe9))
      (then
        (if (i32.eqz (global.get $winsock_servent))
          (then (global.set $winsock_servent (call $heap_alloc (i32.const 128)))))
        (local.set $buf (global.get $winsock_servent))
        (global.set $eax (call $host_sock_api (i32.const 5)
          (call $g2w_or0 (local.get $a0)) (call $g2w_or0 (local.get $a1))
          (call $g2w (local.get $buf)) (local.get $buf) (i32.const 0)))
        (global.set $esp (i32.add (global.get $esp) (i32.const 12)))
        (return (i32.const 1))))

    ;; getservbyport(port, proto) — 2 args; port arrives in network order.
    (if (i32.eq (local.get $h) (i32.const 0xe65aee8d))
      (then
        (if (i32.eqz (global.get $winsock_servent))
          (then (global.set $winsock_servent (call $heap_alloc (i32.const 128)))))
        (local.set $buf (global.get $winsock_servent))
        (global.set $eax (call $host_sock_api (i32.const 6)
          (local.get $a0) (call $g2w_or0 (local.get $a1))
          (call $g2w (local.get $buf)) (local.get $buf) (i32.const 0)))
        (global.set $esp (i32.add (global.get $esp) (i32.const 12)))
        (return (i32.const 1))))

    ;; getprotobyname(name) — 1 arg
    (if (i32.eq (local.get $h) (i32.const 0xfdb93e0d))
      (then
        (if (i32.eqz (global.get $winsock_protoent))
          (then (global.set $winsock_protoent (call $heap_alloc (i32.const 128)))))
        (local.set $buf (global.get $winsock_protoent))
        (global.set $eax (call $host_sock_api (i32.const 7)
          (call $g2w_or0 (local.get $a0))
          (call $g2w (local.get $buf)) (local.get $buf)
          (i32.const 0) (i32.const 0)))
        (global.set $esp (i32.add (global.get $esp) (i32.const 8)))
        (return (i32.const 1))))

    ;; getprotobynumber(num) — 1 arg
    (if (i32.eq (local.get $h) (i32.const 0xc829cbbb))
      (then
        (if (i32.eqz (global.get $winsock_protoent))
          (then (global.set $winsock_protoent (call $heap_alloc (i32.const 128)))))
        (local.set $buf (global.get $winsock_protoent))
        (global.set $eax (call $host_sock_api (i32.const 8)
          (local.get $a0)
          (call $g2w (local.get $buf)) (local.get $buf)
          (i32.const 0) (i32.const 0)))
        (global.set $esp (i32.add (global.get $esp) (i32.const 8)))
        (return (i32.const 1))))

    ;; gethostbyaddr(addr, len, type) — 3 args. Reuses the SAME static hostent
    ;; gethostbyname returns into, matching winsock's per-thread-static contract.
    (if (i32.eq (local.get $h) (i32.const 0xe8e269a3))
      (then
        (if (i32.eqz (global.get $winsock_hostent))
          (then (global.set $winsock_hostent (call $heap_alloc (i32.const 256)))))
        (local.set $buf (global.get $winsock_hostent))
        (global.set $eax (call $host_sock_api (i32.const 9)
          (call $g2w_or0 (local.get $a0)) (local.get $a1) (local.get $a2)
          (call $g2w (local.get $buf)) (local.get $buf)))
        (global.set $esp (i32.add (global.get $esp) (i32.const 16)))
        (return (i32.const 1))))

    ;; inet_ntop(af, src, dst, size) → dst | NULL — 4 args (caller's buffer).
    (if (i32.eq (local.get $h) (i32.const 0xdfb6021d))
      (then
        (global.set $eax (call $host_sock_api (i32.const 10)
          (local.get $a0) (call $g2w_or0 (local.get $a1))
          (call $g2w_or0 (local.get $a2)) (local.get $a3) (local.get $a2)))
        (global.set $esp (i32.add (global.get $esp) (i32.const 20)))
        (return (i32.const 1))))

    ;; inet_pton(af, src, dst) → 1 | 0 | -1 — 3 args
    (if (i32.eq (local.get $h) (i32.const 0xc5c336e5))
      (then
        (global.set $eax (call $host_sock_api (i32.const 11)
          (local.get $a0) (call $g2w_or0 (local.get $a1))
          (call $g2w_or0 (local.get $a2)) (i32.const 0) (i32.const 0)))
        (global.set $esp (i32.add (global.get $esp) (i32.const 16)))
        (return (i32.const 1))))

    ;; getaddrinfo(node, service, hints, res) → 0 | error — 4 args. One
    ;; AF_INET/SOCK_STREAM result in the static buffer; hints are ignored.
    (if (i32.eq (local.get $h) (i32.const 0x9467f52c))
      (then
        (if (i32.eqz (global.get $winsock_addrinfo))
          (then (global.set $winsock_addrinfo (call $heap_alloc (i32.const 256)))))
        (local.set $buf (global.get $winsock_addrinfo))
        (global.set $eax (call $host_sock_api (i32.const 12)
          (call $g2w_or0 (local.get $a0)) (call $g2w_or0 (local.get $a1))
          (call $g2w_or0 (local.get $a3))
          (call $g2w (local.get $buf)) (local.get $buf)))
        (global.set $esp (i32.add (global.get $esp) (i32.const 20)))
        (return (i32.const 1))))

    ;; freeaddrinfo(ai) — 1 arg, no return: the storage is static, so nothing
    ;; to free. Accepting the call is the whole point (it used to trap).
    (if (i32.eq (local.get $h) (i32.const 0x36bc6608))
      (then
        (global.set $eax (i32.const 0))
        (global.set $esp (i32.add (global.get $esp) (i32.const 8)))
        (return (i32.const 1))))

    ;; sendto(s, buf, len, flags, to, tolen) — 6 args
    (if (i32.eq (local.get $h) (i32.const 0x8489a1ea))
      (then
        (global.set $eax (call $host_sock_api (i32.const 13)
          (local.get $a0) (call $g2w_or0 (local.get $a1)) (local.get $a2)
          (call $g2w_or0 (local.get $a4)) (i32.const 0)))
        (global.set $esp (i32.add (global.get $esp) (i32.const 28)))
        (return (i32.const 1))))

    ;; recvfrom(s, buf, len, flags, from, fromlen) — 6 args
    (if (i32.eq (local.get $h) (i32.const 0x885f273d))
      (then
        (global.set $eax (call $host_sock_api (i32.const 14)
          (local.get $a0) (call $g2w_or0 (local.get $a1)) (local.get $a2)
          (call $g2w_or0 (local.get $a4)) (call $g2w_or0 (local.get $a5))))
        (global.set $esp (i32.add (global.get $esp) (i32.const 28)))
        (return (i32.const 1))))

    ;; WSAHtons/WSANtohs(s, value, lpout) — 3 args, 16-bit swap through lpout.
    (if (i32.or (i32.eq (local.get $h) (i32.const 0xc2bda844))
                 (i32.eq (local.get $h) (i32.const 0xe9c4003c)))
      (then
        (global.set $eax (call $host_sock_api (i32.const 15)
          (i32.const 2) (local.get $a1) (call $g2w_or0 (local.get $a2))
          (i32.const 0) (i32.const 0)))
        (global.set $esp (i32.add (global.get $esp) (i32.const 16)))
        (return (i32.const 1))))

    ;; WSAHtonl/WSANtohl(s, value, lpout) — 3 args, 32-bit swap through lpout.
    (if (i32.or (i32.eq (local.get $h) (i32.const 0xc9bdb349))
                 (i32.eq (local.get $h) (i32.const 0xe0c3f211)))
      (then
        (global.set $eax (call $host_sock_api (i32.const 15)
          (i32.const 4) (local.get $a1) (call $g2w_or0 (local.get $a2))
          (i32.const 0) (i32.const 0)))
        (global.set $esp (i32.add (global.get $esp) (i32.const 16)))
        (return (i32.const 1))))

    ;; WSASocketA/W(af, type, proto, lpProtocolInfo, g, flags) — 6 args. The
    ;; winsock2 spelling of socket(); the extras don't apply to a Wisp stream.
    (if (i32.or (i32.eq (local.get $h) (i32.const 0x94a923e6))
                 (i32.eq (local.get $h) (i32.const 0xa6a9403c)))
      (then
        (global.set $eax (call $host_sock_socket
          (local.get $a0) (local.get $a1) (local.get $a2)))
        (global.set $esp (i32.add (global.get $esp) (i32.const 28)))
        (return (i32.const 1))))

    ;; The Winsock 1.1 blocking-hook family. We never block the guest behind a
    ;; hook (a blocking recv parks on the SAB instead), so the honest answers
    ;; are: not blocking, no previous hook, nothing to cancel.
    ;; WSAIsBlocking() / WSAUnhookBlockingHook() — 0 args
    (if (i32.or (i32.eq (local.get $h) (i32.const 0xbc9b094d))
                 (i32.eq (local.get $h) (i32.const 0x4a2cf502)))
      (then
        (global.set $eax (i32.const 0))
        (global.set $esp (i32.add (global.get $esp) (i32.const 4)))
        (return (i32.const 1))))
    ;; WSACancelBlockingCall() — 0 args
    (if (i32.eq (local.get $h) (i32.const 0x624b46f7))
      (then
        (global.set $eax (i32.const 0))
        (global.set $esp (i32.add (global.get $esp) (i32.const 4)))
        (return (i32.const 1))))
    ;; WSASetBlockingHook(lpBlockFunc) / WSACancelAsyncRequest(h) — 1 arg
    (if (i32.or (i32.eq (local.get $h) (i32.const 0xf83c3c8e))
                 (i32.eq (local.get $h) (i32.const 0xf371be25)))
      (then
        (global.set $eax (i32.const 0))
        (global.set $esp (i32.add (global.get $esp) (i32.const 8)))
        (return (i32.const 1))))

    (i32.const 0)
  )
