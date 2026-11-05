// Which exception-handling encoding does a module need? Validate it with the
// standard proposal only, then with the legacy one too.
fn main() {
    let path = std::env::args().nth(1).expect("path");
    let bytes = std::fs::read(&path).expect("read");
    for legacy in [false, true] {
        let mut config = wasmtime::Config::new();
        config.wasm_threads(true).shared_memory(true).wasm_exceptions(true);
        #[allow(deprecated)]
        config.wasm_legacy_exceptions(legacy);
        let engine = wasmtime::Engine::new(&config).unwrap();
        let t = std::time::Instant::now();
        match wasmtime::Module::new(&engine, &bytes) {
            Ok(_) => println!("legacy={legacy}: compiles ({:?})", t.elapsed()),
            Err(e) => println!("legacy={legacy}: {}", format!("{e:#}").lines().next().unwrap_or("")),
        }
    }
}
