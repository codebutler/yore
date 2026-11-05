(module
  (import "env" "memory" (memory 1 1 shared))
  (import "env" "log" (func $log (param i32) (result i32)))
  ;; Blocks until another thread notifies address 0, then returns what it stored at 4.
  (func (export "waiter") (param i32) (result i32)
    (drop (call $log (i32.const 1)))
    (drop (memory.atomic.wait32 (i32.const 0) (i32.const 0) (i64.const -1)))
    (drop (call $log (i32.const 2)))
    (i32.atomic.load (i32.const 4)))
  ;; Waits for the waiter to be parked (flag at 8), stores a value and wakes it.
  (func (export "notifier") (param i32) (result i32)
    (i32.atomic.store (i32.const 4) (local.get 0))
    (i32.atomic.store (i32.const 0) (i32.const 1))
    (drop (call $log (i32.const 3)))
    (memory.atomic.notify (i32.const 0) (i32.const 1))))
