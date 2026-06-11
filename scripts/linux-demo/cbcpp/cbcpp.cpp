/* cbcpp.cpp — Gate 0.1 of the Nix port (#139): prove the C++ RUNTIME works
 * in the linux-wasm guest, not just C. Exercises exactly the runtime features
 * a real C++ program (clang, Nix) leans on:
 *   - static initialization order + iostreams (libc++ init)
 *   - heap + std::string/std::vector (operator new/delete)
 *   - RTTI (dynamic_cast across a hierarchy, typeid)
 *   - exceptions (throw/catch across a call boundary, catch-by-base,
 *     rethrow, and stack unwinding running destructors)
 *   - TLS (thread_local) + std::thread/join (pthreads under the hood —
 *     the N2 gate, now through the C++ runtime)
 * Markers print one per line as CBCPP_<name>=<value> so the harness asserts
 * them individually. main MUST be main(int, char**) (see ../cbhello).
 */
#include <cstdio>
#include <iostream>
#include <memory>
#include <stdexcept>
#include <string>
#include <thread>
#include <typeinfo>
#include <vector>

namespace {

struct Tracked {
  int* flag;
  explicit Tracked(int* f) : flag(f) {}
  ~Tracked() { *flag = 1; } // must run during unwinding
};

struct Base {
  virtual ~Base() = default;
  virtual std::string name() const { return "Base"; }
};
struct Derived : Base {
  std::string name() const override { return "Derived"; }
};

int g_static_init = []() { return 41 + 1; }(); // dynamic init of a global

thread_local int tls_counter = 100;

[[noreturn]] void thrower(int* unwound) {
  Tracked t(unwound);
  throw std::runtime_error("boom");
}

} // namespace

int main(int argc, char** argv) {
  (void)argc;
  (void)argv;
  std::cout << "CBCPP_START=1" << std::endl;
  std::cout << "CBCPP_STATIC_INIT=" << g_static_init << std::endl;

  // heap + string/vector
  std::vector<std::string> v;
  for (int i = 0; i < 100; i++) v.push_back("item-" + std::to_string(i));
  std::cout << "CBCPP_HEAP=" << v.size() << ":" << v[99] << std::endl;

  // RTTI
  std::unique_ptr<Base> b = std::make_unique<Derived>();
  auto* d = dynamic_cast<Derived*>(b.get());
  std::cout << "CBCPP_RTTI=" << (d ? "downcast-ok" : "downcast-FAIL") << ":"
            << b->name() << std::endl;

  // exceptions: catch-by-base + unwinding destructors + rethrow
  int unwound = 0;
  std::string caught = "none";
  try {
    try {
      thrower(&unwound);
    } catch (...) {
      throw; // rethrow
    }
  } catch (const std::exception& e) {
    caught = e.what();
  }
  std::cout << "CBCPP_EXCEPTIONS=" << caught << ":unwound=" << unwound
            << std::endl;

  // TLS + std::thread
  tls_counter = 1; // main thread's copy
  int from_thread = -1;
  std::thread t([&] {
    tls_counter += 7; // fresh per-thread copy: 100 + 7
    from_thread = tls_counter;
  });
  t.join();
  std::cout << "CBCPP_TLS=main:" << tls_counter << ":thread:" << from_thread
            << std::endl;

  std::cout << "CBCPP_DONE=0" << std::endl;
  return 0;
}
