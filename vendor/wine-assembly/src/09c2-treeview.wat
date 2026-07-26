  ;; ============================================================
  ;; WAT-NATIVE TREEVIEW CONTROL
  ;; ============================================================
  ;; Memory layout at $TV_TABLE (0x11400) — NOT 0x9000 (that address sits
  ;; inside CONTROL_TABLE at 0x8800..0x9800 and silently corrupted items).
  ;; 32 items × 32 bytes = 1024B, fits in the free band before GUEST_BASE.
  ;; Per item (32 bytes):
  ;;   +0:  handle      (0 = free slot, else 0xCC000001+)
  ;;   +4:  parent      (HTREEITEM or 0 for root; TVI_ROOT normalised to 0)
  ;;   +8:  firstChild
  ;;   +12: nextSib
  ;;   +16: prevSib
  ;;   +20: state       (checkbox bits 12-15 when TVS_CHECKBOXES)
  ;;   +24: lParam      (app-defined data)
  ;;   +28: pszText     (guest pointer to owned NUL-terminated text copy)

  (global $TV_TABLE i32 (i32.const 0x00011400))
  (global $tv_next_handle (mut i32) (i32.const 0xCC000001))
  (global $tv_count (mut i32) (i32.const 0))
  (global $tv_selected (mut i32) (i32.const 0))
  ;; TVI_* special handles (commctrl.h)
  ;; TVI_ROOT  = 0xFFFF0000, TVI_FIRST = 0xFFFF0001, TVI_LAST = 0xFFFF0002

  (func $tv_slot_addr (param $slot i32) (result i32)
    (i32.add (global.get $TV_TABLE) (i32.mul (local.get $slot) (i32.const 32))))

  ;; Find slot index for a handle, return -1 if not found
  (func $tv_find_slot (param $handle i32) (result i32)
    (local $i i32)
    (local.set $i (i32.const 0))
    (block $done
      (loop $loop
        (br_if $done (i32.ge_u (local.get $i) (i32.const 32)))
        (if (i32.eq (i32.load (call $tv_slot_addr (local.get $i))) (local.get $handle))
          (then (return (local.get $i))))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $loop)))
    (i32.const -1))

  ;; Find free slot, return index or -1 if full
  (func $tv_alloc_slot (result i32)
    (local $i i32)
    (local.set $i (i32.const 0))
    (block $done
      (loop $loop
        (br_if $done (i32.ge_u (local.get $i) (i32.const 32)))
        (if (i32.eqz (i32.load (call $tv_slot_addr (local.get $i))))
          (then (return (local.get $i))))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $loop)))
    (i32.const -1))

  ;; Normalise TVI_ROOT (and NULL) to parent=0 for storage / root walks.
  (func $tv_norm_parent (param $hParent i32) (result i32)
    (if (i32.or
          (i32.eqz (local.get $hParent))
          (i32.eq (local.get $hParent) (i32.const 0xFFFF0000))) ;; TVI_ROOT
      (then (return (i32.const 0))))
    (local.get $hParent))

  ;; Append $handle as last child of $hParent (0 = root list via sibling chain
  ;; rooted at the first root item). Maintains nextSib/prevSib/firstChild.
  (func $tv_link_child (param $hParent i32) (param $handle i32) (param $base i32)
    (local $parent_slot i32) (local $sib i32) (local $slot i32) (local $i i32)
    (local $sib_base i32)
    (if (local.get $hParent)
      (then
        (local.set $parent_slot (call $tv_find_slot (local.get $hParent)))
        (if (i32.eq (local.get $parent_slot) (i32.const -1)) (then (return)))
        (local.set $sib (i32.load offset=8 (call $tv_slot_addr (local.get $parent_slot))))
        (if (i32.eqz (local.get $sib))
          (then
            (i32.store offset=8 (call $tv_slot_addr (local.get $parent_slot))
              (local.get $handle))
            (return)))
        ;; Walk to last sibling
        (block $end (loop $find
          (local.set $slot (call $tv_find_slot (local.get $sib)))
          (br_if $end (i32.eq (local.get $slot) (i32.const -1)))
          (local.set $sib_base (call $tv_slot_addr (local.get $slot)))
          (if (i32.eqz (i32.load offset=12 (local.get $sib_base)))
            (then
              (i32.store offset=12 (local.get $sib_base) (local.get $handle))
              (i32.store offset=16 (local.get $base) (local.get $sib))
              (br $end)))
          (local.set $sib (i32.load offset=12 (local.get $sib_base)))
          (br $find))))
      (else
        ;; Root item — append after the last existing root (parent==0).
        (local.set $i (i32.const 0))
        (local.set $sib (i32.const 0))
        (block $done (loop $scan
          (br_if $done (i32.ge_u (local.get $i) (i32.const 32)))
          (local.set $sib_base (call $tv_slot_addr (local.get $i)))
          (if (i32.and
                (i32.ne (i32.load (local.get $sib_base)) (i32.const 0))
                (i32.and
                  (i32.eqz (i32.load offset=4 (local.get $sib_base)))
                  (i32.ne (i32.load (local.get $sib_base)) (local.get $handle))))
            (then
              (if (i32.eqz (i32.load offset=12 (local.get $sib_base)))
                (then (local.set $sib (i32.load (local.get $sib_base)))))))
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $scan)))
        (if (local.get $sib)
          (then
            (local.set $slot (call $tv_find_slot (local.get $sib)))
            (if (i32.ne (local.get $slot) (i32.const -1))
              (then
                (i32.store offset=12 (call $tv_slot_addr (local.get $slot))
                  (local.get $handle))
                (i32.store offset=16 (local.get $base) (local.get $sib))))))))
  )

  ;; TVM_INSERTITEMA handler
  ;; lParam_wa = WASM address of TV_INSERTSTRUCT
  ;; TV_INSERTSTRUCT: hParent(+0), hInsertAfter(+4), TVITEMA(+8)
  ;; TVITEMA: mask(+0), hItem(+4), state(+8), stateMask(+12), pszText(+16), ..., lParam(+36)
  (func $tv_insert (param $lParam_wa i32) (result i32)
    (local $slot i32) (local $base i32) (local $handle i32)
    (local $hParent i32) (local $state i32) (local $mask i32)
    (local $psz i32) (local $text_len i32)
    (local.set $slot (call $tv_alloc_slot))
    (if (i32.eq (local.get $slot) (i32.const -1))
      (then (return (i32.const 0))))
    (local.set $handle (global.get $tv_next_handle))
    (global.set $tv_next_handle (i32.add (global.get $tv_next_handle) (i32.const 1)))
    (global.set $tv_count (i32.add (global.get $tv_count) (i32.const 1)))
    (local.set $base (call $tv_slot_addr (local.get $slot)))
    (i32.store (local.get $base) (local.get $handle))
    (local.set $hParent (call $tv_norm_parent (i32.load (local.get $lParam_wa))))
    (i32.store offset=4 (local.get $base) (local.get $hParent))
    (i32.store offset=8 (local.get $base) (i32.const 0))   ;; firstChild
    (i32.store offset=12 (local.get $base) (i32.const 0))  ;; nextSib
    (i32.store offset=16 (local.get $base) (i32.const 0))  ;; prevSib
    (local.set $mask (i32.load (i32.add (local.get $lParam_wa) (i32.const 8))))
    ;; State: only when TVIF_STATE; do NOT default to checkbox-checked —
    ;; PuTTY's category tree is not TVS_CHECKBOXES.
    (if (i32.and (local.get $mask) (i32.const 0x8))
      (then
        (local.set $state (i32.load (i32.add (local.get $lParam_wa) (i32.const 16)))))
      (else
        (local.set $state (i32.const 0))))
    (i32.store offset=20 (local.get $base) (local.get $state))
    (if (i32.and (local.get $mask) (i32.const 0x4)) ;; TVIF_PARAM
      (then
        (i32.store offset=24 (local.get $base)
          (i32.load (i32.add (local.get $lParam_wa) (i32.const 44))))))
    ;; TVIF_TEXT — copy into owned heap storage. PuTTY reuses a stack/scratch
    ;; buffer across TVM_INSERTITEMA calls. Nested if (not i32.and ptr) —
    ;; aligned guest pointers are even, so (i32.and psz …) was always 0 and
    ;; parent labels (Session/Terminal/Window/Connection) never stored.
    (i32.store offset=28 (local.get $base) (i32.const 0))
    (if (i32.and (local.get $mask) (i32.const 0x1))
      (then
        (local.set $psz (i32.load (i32.add (local.get $lParam_wa) (i32.const 24))))
        (if (local.get $psz)
          (then
            (if (i32.ne (local.get $psz) (i32.const -1))
              (then
                (local.set $text_len (call $strlen (call $g2w (local.get $psz))))
                (i32.store offset=28 (local.get $base)
                  (call $ctrl_text_dup (local.get $psz) (local.get $text_len)))))))))
    ;; Link into parent child list when parent is a real item. Root items
    ;; (parent=0) need no sibling chain — paint walks all occupied slots.
    (if (local.get $hParent)
      (then (call $tv_link_child (local.get $hParent) (local.get $handle) (local.get $base))))
    (local.get $handle))

  ;; TVM_GETITEMA — fill requested fields, including TVIF_TEXT copy-out.
  (func $tv_get_item (param $tvitem_wa i32) (result i32)
    (local $mask i32) (local $hItem i32) (local $slot i32) (local $base i32)
    (local $dst i32) (local $src i32) (local $max i32) (local $len i32) (local $i i32)
    (local.set $mask (i32.load (local.get $tvitem_wa)))
    (local.set $hItem (i32.load offset=4 (local.get $tvitem_wa)))
    (local.set $slot (call $tv_find_slot (local.get $hItem)))
    (if (i32.eq (local.get $slot) (i32.const -1))
      (then (return (i32.const 0))))
    (local.set $base (call $tv_slot_addr (local.get $slot)))
    ;; TVIF_TEXT (0x1) — copy into caller's pszText / cchTextMax
    (if (i32.and (local.get $mask) (i32.const 0x1))
      (then
        (local.set $dst (i32.load (i32.add (local.get $tvitem_wa) (i32.const 16))))
        (local.set $max (i32.load (i32.add (local.get $tvitem_wa) (i32.const 20))))
        (local.set $src (i32.load offset=28 (local.get $base)))
        ;; Nested if — never (i32.and dst …): aligned pszText buffers are even.
        (if (local.get $dst)
          (then
            (if (i32.gt_s (local.get $max) (i32.const 0))
              (then
                (if (local.get $src)
                  (then
                    (local.set $len (call $strlen (call $g2w (local.get $src))))
                    (if (i32.ge_s (local.get $len) (local.get $max))
                      (then (local.set $len (i32.sub (local.get $max) (i32.const 1)))))
                    (if (i32.gt_s (local.get $len) (i32.const 0))
                      (then (call $memcpy (call $g2w (local.get $dst))
                              (call $g2w (local.get $src)) (local.get $len))))
                    (i32.store8 (i32.add (call $g2w (local.get $dst)) (local.get $len))
                      (i32.const 0)))
                  (else
                    (i32.store8 (call $g2w (local.get $dst)) (i32.const 0))))))))))
    ;; TVIF_STATE (0x8)
    (if (i32.and (local.get $mask) (i32.const 0x8))
      (then
        (i32.store offset=8 (local.get $tvitem_wa)
          (i32.and (i32.load offset=20 (local.get $base))
                   (i32.load offset=12 (local.get $tvitem_wa))))))
    ;; TVIF_PARAM (0x4)
    (if (i32.and (local.get $mask) (i32.const 0x4))
      (then
        (i32.store (i32.add (local.get $tvitem_wa) (i32.const 36))
          (i32.load offset=24 (local.get $base)))))
    (i32.const 1))

  ;; TVM_SETITEMA handler
  (func $tv_set_item (param $tvitem_wa i32) (result i32)
    (local $mask i32) (local $hItem i32) (local $slot i32) (local $base i32)
    (local $psz i32) (local $text_len i32)
    (local.set $mask (i32.load (local.get $tvitem_wa)))
    (local.set $hItem (i32.load offset=4 (local.get $tvitem_wa)))
    (local.set $slot (call $tv_find_slot (local.get $hItem)))
    (if (i32.eq (local.get $slot) (i32.const -1))
      (then (return (i32.const 0))))
    (local.set $base (call $tv_slot_addr (local.get $slot)))
    (if (i32.and (local.get $mask) (i32.const 0x8))
      (then
        (i32.store offset=20 (local.get $base)
          (i32.or
            (i32.and (i32.load offset=20 (local.get $base))
                     (i32.xor (i32.load offset=12 (local.get $tvitem_wa)) (i32.const -1)))
            (i32.and (i32.load offset=8 (local.get $tvitem_wa))
                     (i32.load offset=12 (local.get $tvitem_wa)))))))
    (if (i32.and (local.get $mask) (i32.const 0x4))
      (then
        (i32.store offset=24 (local.get $base)
          (i32.load (i32.add (local.get $tvitem_wa) (i32.const 36))))))
    (if (i32.and (local.get $mask) (i32.const 0x1))
      (then
        (local.set $psz (i32.load (i32.add (local.get $tvitem_wa) (i32.const 16))))
        (if (local.get $psz)
          (then
            (if (i32.load offset=28 (local.get $base))
              (then (call $heap_free (i32.load offset=28 (local.get $base)))))
            (local.set $text_len (call $strlen (call $g2w (local.get $psz))))
            (i32.store offset=28 (local.get $base)
              (call $ctrl_text_dup (local.get $psz) (local.get $text_len)))))))
    (i32.const 1))

  ;; TVM_GETNEXTITEM handler
  (func $tv_get_next (param $flag i32) (param $hItem i32) (result i32)
    (local $slot i32) (local $base i32) (local $i i32)
    ;; TVGN_ROOT (0)
    (if (i32.eqz (local.get $flag))
      (then
        (local.set $i (i32.const 0))
        (block $done
          (loop $loop
            (br_if $done (i32.ge_u (local.get $i) (i32.const 32)))
            (local.set $base (call $tv_slot_addr (local.get $i)))
            (if (i32.and (i32.ne (i32.load (local.get $base)) (i32.const 0))
                         (i32.eqz (i32.load offset=4 (local.get $base))))
              (then (return (i32.load (local.get $base)))))
            (local.set $i (i32.add (local.get $i) (i32.const 1)))
            (br $loop)))
        (return (i32.const 0))))
    ;; TVGN_CARET (9) — current selection
    (if (i32.eq (local.get $flag) (i32.const 9))
      (then (return (global.get $tv_selected))))
    (local.set $slot (call $tv_find_slot (local.get $hItem)))
    (if (i32.eq (local.get $slot) (i32.const -1))
      (then (return (i32.const 0))))
    (local.set $base (call $tv_slot_addr (local.get $slot)))
    (if (i32.eq (local.get $flag) (i32.const 1)) ;; TVGN_NEXT
      (then (return (i32.load offset=12 (local.get $base)))))
    (if (i32.eq (local.get $flag) (i32.const 2)) ;; TVGN_PREVIOUS
      (then (return (i32.load offset=16 (local.get $base)))))
    (if (i32.eq (local.get $flag) (i32.const 3)) ;; TVGN_PARENT
      (then (return (i32.load offset=4 (local.get $base)))))
    (if (i32.eq (local.get $flag) (i32.const 4)) ;; TVGN_CHILD
      (then (return (i32.load offset=8 (local.get $base)))))
    (i32.const 0))

  ;; Queue WM_NOTIFY/TVN_SELCHANGEDA for the parent. Uses the post queue so
  ;; CreateDialog WM_INITDIALOG can finish (and auto-show) before PuTTY's
  ;; handler runs create_controls for the Session panel.
  ;; TVN_SELCHANGEDA = (0-400)-2 = -402 = 0xFFFFFE6E
  (func $tv_post_selchanged (param $hwnd i32) (param $hNew i32) (param $hOld i32)
    (local $parent i32) (local $scratch i32) (local $slot i32) (local $base i32)
    (local $ctrl_id i32)
    (local.set $parent (call $wnd_get_parent (local.get $hwnd)))
    (if (i32.eqz (local.get $parent)) (then (return)))
    (local.set $ctrl_id (call $ctrl_table_get_id (local.get $hwnd)))
    (local.set $scratch (call $heap_alloc (i32.const 104)))
    (i32.store (call $g2w (local.get $scratch)) (local.get $hwnd))
    (i32.store offset=4 (call $g2w (local.get $scratch)) (local.get $ctrl_id))
    (i32.store offset=8 (call $g2w (local.get $scratch)) (i32.const 0xFFFFFE6E))
    (i32.store offset=12 (call $g2w (local.get $scratch)) (i32.const 0))
    (i32.store offset=16 (call $g2w (local.get $scratch)) (i32.const 0x14))
    (i32.store offset=20 (call $g2w (local.get $scratch)) (local.get $hOld))
    (i32.store offset=56 (call $g2w (local.get $scratch)) (i32.const 0x15))
    (i32.store offset=60 (call $g2w (local.get $scratch)) (local.get $hNew))
    (local.set $slot (call $tv_find_slot (local.get $hNew)))
    (if (i32.ne (local.get $slot) (i32.const -1))
      (then
        (local.set $base (call $tv_slot_addr (local.get $slot)))
        (i32.store offset=72 (call $g2w (local.get $scratch))
          (i32.load offset=28 (local.get $base)))
        (i32.store offset=92 (call $g2w (local.get $scratch))
          (i32.load offset=24 (local.get $base)))))
    (drop (call $post_queue_push
      (local.get $parent)
      (i32.const 0x004E) ;; WM_NOTIFY
      (local.get $ctrl_id)
      (local.get $scratch)))
    ;; Intentionally leak $scratch for the lifetime of the posted message —
    ;; the dlgproc reads it asynchronously. (Guest heap is session-scoped.)
  )

  ;; TVM_SELECTITEM (wParam=flag, lParam=hItem). TVGN_CARET=9.
  (func $tv_select_item (param $hwnd i32) (param $flag i32) (param $hItem i32) (result i32)
    (local $old i32)
    ;; PuTTY uses TreeView_SelectItem → flag=TVGN_CARET. Other flags: accept.
    (if (i32.eqz (local.get $hItem))
      (then (return (i32.const 0))))
    (if (i32.eq (call $tv_find_slot (local.get $hItem)) (i32.const -1))
      (then (return (i32.const 0))))
    (local.set $old (global.get $tv_selected))
    (if (i32.eq (local.get $old) (local.get $hItem))
      (then (return (i32.const 1))))
    (global.set $tv_selected (local.get $hItem))
    ;; Post TVN_SELCHANGED (never SendMessage): PuTTY 0.60's WM_INITDIALOG
    ;; calls TreeView_SelectItem expecting the notify to create the Session
    ;; panel, but a synchronous WM_NOTIFY re-enters the dlgproc mid-init and
    ;; wedges the interpreter. Posting lets CreateDialog finish (CACA0001
    ;; auto-show) before SaneDialogBox's GetMessage delivers the notify.
    (call $tv_post_selchanged (local.get $hwnd) (local.get $hItem) (local.get $old))
    (call $paint_flag_set_inv (local.get $hwnd))
    (i32.const 1))

  ;; Main TreeView message dispatcher
  (func $treeview_dispatch (param $hwnd i32) (param $msg i32) (param $wParam i32) (param $lParam i32) (result i32)
    ;; TVM_INSERTITEMA (0x1100)
    (if (i32.eq (local.get $msg) (i32.const 0x1100))
      (then
        (local.set $wParam (call $tv_insert (call $g2w (local.get $lParam))))
        (if (local.get $wParam)
          (then (call $paint_flag_set_inv (local.get $hwnd))))
        (return (local.get $wParam))))
    ;; TVM_DELETEITEM (0x1101)
    (if (i32.eq (local.get $msg) (i32.const 0x1101))
      (then
        (if (i32.ne (call $tv_find_slot (local.get $lParam)) (i32.const -1))
          (then
            (if (i32.load offset=28 (call $tv_slot_addr (call $tv_find_slot (local.get $lParam))))
              (then (call $heap_free
                (i32.load offset=28 (call $tv_slot_addr (call $tv_find_slot (local.get $lParam)))))))
            (i32.store (call $tv_slot_addr (call $tv_find_slot (local.get $lParam))) (i32.const 0))
            (global.set $tv_count (i32.sub (global.get $tv_count) (i32.const 1)))
            (if (i32.eq (global.get $tv_selected) (local.get $lParam))
              (then (global.set $tv_selected (i32.const 0))))))
        (return (i32.const 1))))
    ;; TVM_EXPAND (0x1102) — accept and repaint; we always show all items.
    (if (i32.eq (local.get $msg) (i32.const 0x1102))
      (then
        (call $paint_flag_set_inv (local.get $hwnd))
        (return (i32.const 1))))
    ;; TVM_GETCOUNT (0x1105)
    (if (i32.eq (local.get $msg) (i32.const 0x1105))
      (then (return (global.get $tv_count))))
    ;; TVM_SETIMAGELIST (0x1109) — no-op
    (if (i32.eq (local.get $msg) (i32.const 0x1109))
      (then (return (i32.const 0))))
    ;; TVM_GETNEXTITEM (0x110a)
    (if (i32.eq (local.get $msg) (i32.const 0x110a))
      (then (return (call $tv_get_next (local.get $wParam) (local.get $lParam)))))
    ;; TVM_SELECTITEM (0x110b)
    (if (i32.eq (local.get $msg) (i32.const 0x110b))
      (then (return (call $tv_select_item
        (local.get $hwnd) (local.get $wParam) (local.get $lParam)))))
    ;; TVM_GETITEMA (0x110c)
    (if (i32.eq (local.get $msg) (i32.const 0x110c))
      (then (return (call $tv_get_item (call $g2w (local.get $lParam))))))
    ;; TVM_SETITEMA (0x110d)
    (if (i32.eq (local.get $msg) (i32.const 0x110d))
      (then (return (call $tv_set_item (call $g2w (local.get $lParam))))))
    (i32.const 0))

  (func $tv_item_depth (param $base i32) (result i32)
    (local $parent i32) (local $slot i32) (local $depth i32)
    (local.set $parent (i32.load offset=4 (local.get $base)))
    (block $done (loop $walk
      (br_if $done (i32.eqz (local.get $parent)))
      (br_if $done (i32.ge_u (local.get $depth) (i32.const 8)))
      (local.set $slot (call $tv_find_slot (local.get $parent)))
      (br_if $done (i32.eq (local.get $slot) (i32.const -1)))
      (local.set $depth (i32.add (local.get $depth) (i32.const 1)))
      (local.set $parent (i32.load offset=4 (call $tv_slot_addr (local.get $slot))))
      (br $walk)))
    (local.get $depth))

  (func $treeview_paint_wat (param $hwnd i32)
    (local $hdc i32) (local $sz i32) (local $w i32) (local $h i32)
    (local $i i32) (local $base i32) (local $row i32) (local $y i32)
    (local $depth i32) (local $x i32) (local $state i32) (local $check i32)
    (local $text_g i32) (local $text_w i32) (local $text_len i32)
    (local $handle i32) (local $selected i32)
    (local.set $hdc (i32.add (local.get $hwnd) (i32.const 0x40000)))
    (local.set $sz (call $ctrl_get_wh_packed (local.get $hwnd)))
    (local.set $w (i32.and (local.get $sz) (i32.const 0xFFFF)))
    (local.set $h (i32.shr_u (local.get $sz) (i32.const 16)))
    (if (i32.or (i32.eqz (local.get $w)) (i32.eqz (local.get $h)))
      (then (return)))

    (drop (call $host_gdi_select_object (local.get $hdc) (i32.const 0x30021)))
    (drop (call $host_gdi_set_bk_mode (local.get $hdc) (i32.const 1)))
    (drop (call $host_gdi_set_text_color (local.get $hdc) (i32.const 0x00000000)))
    (drop (call $host_gdi_fill_rect (local.get $hdc)
      (i32.const 0) (i32.const 0) (local.get $w) (local.get $h)
      (i32.const 0x30010)))
    (drop (call $host_gdi_draw_edge (local.get $hdc)
      (i32.const 0) (i32.const 0) (local.get $w) (local.get $h)
      (i32.const 0x0A) (i32.const 0x0F)))

    (local.set $i (i32.const 0))
    (local.set $row (i32.const 0))
    (block $done (loop $items
      (br_if $done (i32.ge_u (local.get $i) (i32.const 32)))
      (local.set $base (call $tv_slot_addr (local.get $i)))
      (local.set $handle (i32.load (local.get $base)))
      (if (local.get $handle)
        (then
          (local.set $y (i32.add (i32.const 3) (i32.mul (local.get $row) (i32.const 16))))
          (if (i32.lt_u (local.get $y) (i32.sub (local.get $h) (i32.const 4)))
            (then
              (local.set $depth (call $tv_item_depth (local.get $base)))
              (local.set $x (i32.add (i32.const 4) (i32.mul (local.get $depth) (i32.const 16))))
              (local.set $selected (i32.eq (local.get $handle) (global.get $tv_selected)))

              ;; Expand/collapse glyph when the item has children — plain [-]
              ;; box (we always show children). Avoid draw_edge here: with the
              ;; 1px minus bar it read as a letter "F" in screenshots.
              (if (i32.load offset=8 (local.get $base))
                (then
                  (drop (call $host_gdi_fill_rect (local.get $hdc)
                    (local.get $x) (i32.add (local.get $y) (i32.const 3))
                    (i32.add (local.get $x) (i32.const 9)) (i32.add (local.get $y) (i32.const 12))
                    (i32.const 0x30010))) ;; WHITE face
                  (drop (call $host_gdi_frame_rect (local.get $hdc)
                    (local.get $x) (i32.add (local.get $y) (i32.const 3))
                    (i32.add (local.get $x) (i32.const 9)) (i32.add (local.get $y) (i32.const 12))
                    (i32.const 0x30014) ;; BLACK frame
                    (local.get $hwnd)))
                  (drop (call $host_gdi_fill_rect (local.get $hdc)
                    (i32.add (local.get $x) (i32.const 2)) (i32.add (local.get $y) (i32.const 7))
                    (i32.add (local.get $x) (i32.const 7)) (i32.add (local.get $y) (i32.const 8))
                    (i32.const 0x30014))) ;; minus bar
                  (local.set $x (i32.add (local.get $x) (i32.const 12)))))

              (local.set $state (i32.load offset=20 (local.get $base)))
              (local.set $check (i32.and (i32.shr_u (local.get $state) (i32.const 12)) (i32.const 0xF)))
              (if (local.get $check)
                (then
                  (drop (call $host_gdi_fill_rect (local.get $hdc)
                    (local.get $x) (i32.add (local.get $y) (i32.const 1))
                    (i32.add (local.get $x) (i32.const 12)) (i32.add (local.get $y) (i32.const 13))
                    (i32.const 0x30010)))
                  (drop (call $host_gdi_draw_edge (local.get $hdc)
                    (local.get $x) (i32.add (local.get $y) (i32.const 1))
                    (i32.add (local.get $x) (i32.const 12)) (i32.add (local.get $y) (i32.const 13))
                    (i32.const 0x0A) (i32.const 0x0F)))
                  (local.set $x (i32.add (local.get $x) (i32.const 16)))))

              ;; Selection highlight
              (if (local.get $selected)
                (then
                  (drop (call $host_gdi_fill_rect (local.get $hdc)
                    (local.get $x) (local.get $y)
                    (i32.sub (local.get $w) (i32.const 4))
                    (i32.add (local.get $y) (i32.const 15))
                    (i32.const 0x30013))) ;; GRAY_BRUSH stand-in for highlight
                  (drop (call $host_gdi_set_text_color (local.get $hdc) (i32.const 0x00FFFFFF)))))

              (local.set $text_g (i32.load offset=28 (local.get $base)))
              (if (local.get $text_g)
                (then
                  (local.set $text_w (call $g2w (local.get $text_g)))
                  (local.set $text_len (call $strlen (local.get $text_w)))
                  (if (local.get $text_len)
                    (then
                      (drop (call $host_gdi_text_out (local.get $hdc)
                        (local.get $x) (i32.add (local.get $y) (i32.const 1))
                        (local.get $text_w) (local.get $text_len) (i32.const 0)))))))

              (if (local.get $selected)
                (then
                  (drop (call $host_gdi_set_text_color (local.get $hdc) (i32.const 0x00000000)))))
              (local.set $row (i32.add (local.get $row) (i32.const 1)))))))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br $items))))

  ;; Hit-test: map client Y to the painted row order (same walk as paint).
  (func $tv_hit_test (param $y i32) (result i32)
    (local $i i32) (local $base i32) (local $row i32) (local $row_y i32)
    (local.set $i (i32.const 0))
    (local.set $row (i32.const 0))
    (block $done (loop $items
      (br_if $done (i32.ge_u (local.get $i) (i32.const 32)))
      (local.set $base (call $tv_slot_addr (local.get $i)))
      (if (i32.load (local.get $base))
        (then
          (local.set $row_y (i32.add (i32.const 3) (i32.mul (local.get $row) (i32.const 16))))
          (if (i32.and
                (i32.ge_s (local.get $y) (local.get $row_y))
                (i32.lt_s (local.get $y) (i32.add (local.get $row_y) (i32.const 16))))
            (then (return (i32.load (local.get $base)))))
          (local.set $row (i32.add (local.get $row) (i32.const 1)))))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br $items)))
    (i32.const 0))

  ;; TreeView control wndproc — handles WM_PAINT and TreeView messages
  (func $treeview_wndproc (param $hwnd i32) (param $msg i32) (param $wParam i32) (param $lParam i32) (result i32)
    (local $hit i32)
    (if (i32.eq (local.get $msg) (i32.const 0x000F))
      (then
        (call $treeview_paint_wat (local.get $hwnd))
        (return (i32.const 0))))
    (if (i32.eq (local.get $msg) (i32.const 0x0014))
      (then (return (i32.const 1))))
    ;; WM_LBUTTONDOWN — select the clicked row (category switch in PuTTY).
    (if (i32.eq (local.get $msg) (i32.const 0x0201))
      (then
        ;; lParam = MAKELPARAM(x,y) — row hit-test uses client Y (hiword)
        (local.set $hit (call $tv_hit_test
          (i32.shr_s (local.get $lParam) (i32.const 16))))
        (if (local.get $hit)
          (then (drop (call $tv_select_item
            (local.get $hwnd) (i32.const 9) (local.get $hit)))))
        (return (i32.const 0))))
    (if (i32.and (i32.ge_u (local.get $msg) (i32.const 0x1100))
                 (i32.le_u (local.get $msg) (i32.const 0x1150)))
      (then (return (call $treeview_dispatch
        (local.get $hwnd) (local.get $msg) (local.get $wParam) (local.get $lParam)))))
    (i32.const 0))
