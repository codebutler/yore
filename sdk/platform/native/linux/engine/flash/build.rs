// The other side of the app's messages is engine.c, compiled already.
fn main() {
    println!("cargo:rerun-if-env-changed=ENGINE_OBJECT");
    let object = std::env::var("ENGINE_OBJECT").expect("ENGINE_OBJECT says where engine.o is");
    println!("cargo:rerun-if-changed={object}");
    println!("cargo:rustc-link-arg-bins={object}");
}
