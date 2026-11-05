//! Exercise the exported call ABI, including the unchecked numeric path, with
//! real Wasmtime functions. No scriptc installation is needed for these tests.
use super::*;

fn export(wat: &str, name: &str) -> i32 {
    let module = Module::new(engine(), wat).unwrap();
    with_store(|mut ctx| {
        let instance = Instance::new(&mut ctx, &module, &[]).unwrap();
        let func = instance.get_func(&mut ctx, name).unwrap();
        func_id(func, &mut ctx) as i32
    })
}

fn invoke(id: i32, arguments: &[u64], results: usize) -> Vec<u64> {
    state().scratch[..arguments.len()].copy_from_slice(arguments);
    assert_eq!(
        yw_func_call(id),
        0,
        "{}",
        LAST_ERROR.with(|e| e.borrow().clone())
    );
    state().scratch[..results].to_vec()
}

#[test]
fn numeric_bits_round_trip_like_checked_calls() {
    let id = export(
        "(module (func (export \"echo\") (param i32 i64 f32 f64) (result i32 i64 f32 f64)
          local.get 0 local.get 1 local.get 2 local.get 3))",
        "echo",
    );
    let cases = [
        [
            (-17i32) as u32 as u64,
            i64::MIN as u64,
            (-0.0f32).to_bits() as u64,
            (-0.0f64).to_bits(),
        ],
        [
            i32::MAX as u64,
            i64::MAX as u64,
            f32::INFINITY.to_bits() as u64,
            f64::NEG_INFINITY.to_bits(),
        ],
        [0, u64::MAX, 0x7fc01234, 0x7ff8000000001234],
        [1, 0x123456789abcdef0, 1, 1], // subnormals and an integer beyond JS precision
    ];
    for values in cases {
        let fast = invoke(id, &values, 4);
        state().funcs[id as usize].numeric = false;
        let checked = invoke(id, &values, 4);
        state().funcs[id as usize].numeric = true;
        assert_eq!(fast, checked);
        assert_eq!(fast, values);
    }
}

#[test]
fn numeric_buffer_handles_empty_and_large_signatures() {
    let empty = export("(module (func (export \"empty\")))", "empty");
    assert!(invoke(empty, &[], 0).is_empty());
    for count in [1, 16, 17, 33] {
        let types = vec!["i64"; count].join(" ");
        let reads = (0..count)
            .map(|i| format!("local.get {i}"))
            .collect::<Vec<_>>()
            .join(" ");
        let id = export(
            &format!("(module (func (export \"echo\") (param {types}) (result {types}) {reads}))"),
            "echo",
        );
        let values = (0..count).map(|i| u64::MAX - i as u64).collect::<Vec<_>>();
        assert_eq!(invoke(id, &values, count), values);
    }
    let returns = export(
        "(module (func (export \"pair\") (result i32 i64) i32.const -1 i64.const -2))",
        "pair",
    );
    assert_eq!(invoke(returns, &[], 2), [u32::MAX as u64, (-2i64) as u64]);
    let consumes = export(
        "(module (func (export \"consume\") (param i64 i64)))",
        "consume",
    );
    assert!(invoke(consumes, &[u64::MAX, 0], 0).is_empty());
}

#[test]
fn reference_signatures_keep_checked_path() {
    let id = export(
        "(module (func (export \"echo\") (param funcref) (result funcref) local.get 0))",
        "echo",
    );
    assert!(!state().funcs[id as usize].numeric);
    assert_eq!(invoke(id, &[u64::MAX], 1), [u64::MAX]);
    let function = export(
        "(module (func (export \"value\") (result i32) i32.const 42))",
        "value",
    );
    assert_eq!(invoke(id, &[function as u64], 1), [function as u64]);
    assert_eq!(invoke(function, &[], 1), [42]);
}

// The wasm import enters the ABI again, overwrites scratch and takes a trap
// before returning successfully. The outer call must retain its own raw slots
// and the caller stack must be restored so subsequent top-level calls work.
extern "C" fn reenter(_host: i32, context: *mut c_void) -> i32 {
    let (nested, trap) = unsafe { *(context as *const (i32, i32)) };
    let value = state().scratch[0];
    if yw_func_call(trap) != 1 {
        return 2;
    }
    state().scratch[0] = value;
    if yw_func_call(nested) != 0 {
        return 2;
    }
    1
}

#[test]
fn nested_calls_and_traps_preserve_outer_call_and_store() {
    let nested = export(
        "(module (func (export \"double\") (param i64) (result i64) local.get 0 i64.const 2 i64.mul))",
        "double",
    );
    let trap = export("(module (func (export \"trap\") unreachable))", "trap");
    let mut context = (nested, trap);
    yw_set_host_handler(reenter, &mut context as *mut (i32, i32) as *mut c_void);
    state().scratch[..2].copy_from_slice(&[T_I64 as u64, T_I64 as u64]);
    let host = yw_func_new_host(0, 1, 1);
    let module = Module::new(
        engine(),
        "(module
      (import \"env\" \"back\" (func $back (param i64) (result i64)))
      (func (export \"outer\") (param i64 i64) (result i64 i64)
        local.get 0 call $back local.get 1))",
    )
    .unwrap();
    let function = state().funcs[host as usize].func;
    let outer = with_store(|mut ctx| {
        let instance = Instance::new(&mut ctx, &module, &[Extern::Func(function)]).unwrap();
        let func = instance.get_func(&mut ctx, "outer").unwrap();
        func_id(func, &mut ctx) as i32
    });
    for _ in 0..3 {
        assert_eq!(
            invoke(outer, &[21, 0x123456789abcdef0], 2),
            [42, 0x123456789abcdef0]
        );
        assert!(CURRENT_CALLER.with(|c| c.get()).is_null());
        assert_eq!(invoke(nested, &[11], 1), [22]);
    }
    yw_clear_host_handler(reenter, std::ptr::null_mut());
    assert_eq!(yw_func_call(-1), 1);
    assert_eq!(invoke(nested, &[7], 1), [14]);
}
