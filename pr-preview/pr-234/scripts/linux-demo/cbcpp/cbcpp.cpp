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
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <iostream>
#include <pthread.h>
#include <sys/auxv.h>
#include <sys/mman.h>
#include <unistd.h>
#include <memory>
#include <stdexcept>
#include <string>
#include <thread>
#include <typeinfo>
#include <vector>

extern "C" unsigned long __get_tls_base(void);

namespace {

// TLS-free hex print (the child's TLS may be broken — avoid stdio/errno).
void write_hex(const char* label, unsigned long v) {
  char buf[64];
  int n = 0;
  while (label[n]) { buf[n] = label[n]; n++; }
  buf[n++] = '0'; buf[n++] = 'x';
  bool started = false;
  for (int shift = (int)sizeof(unsigned long) * 8 - 4; shift >= 0; shift -= 4) {
    int d = (v >> shift) & 0xf;
    if (d || started || shift == 0) { buf[n++] = "0123456789abcdef"[d]; started = true; }
  }
  buf[n++] = '\n';
  write(1, buf, n);
}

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

  // TLS + threads — staged markers so a failure bisects: main-thread TLS,
  // then raw pthreads (the proven N2 gate), then std::thread on top.
  tls_counter = 1; // main thread's copy
  std::cout << "CBCPP_TLS_MAIN=" << tls_counter << std::endl;

  write_hex("CBCPP_MAIN_TLSBASE=", __get_tls_base());
  write_hex("CBCPP_MAIN_SELF=", (unsigned long)pthread_self());

  void* rv = nullptr;
  pthread_t pt;
  int prc = pthread_create(
      &pt, nullptr,
      [](void*) -> void* {
        // Raw write()s first — no TLS/iostream dependency, so they tell us
        // the child entered its body even if its thread pointer is broken.
        static const char entered[] = "CBCPP_CHILD_ENTERED=1\n";
        write(1, entered, sizeof(entered) - 1);
        write_hex("CBCPP_CHILD_TLSBASE=", __get_tls_base());
        write_hex("CBCPP_CHILD_SELF=", (unsigned long)pthread_self());
        tls_counter += 5; // fresh per-thread copy: 100 + 5
        return (void*)(intptr_t)tls_counter;
      },
      nullptr);
  std::cout << "CBCPP_PTHREAD_CREATE=" << prc << std::endl;
  pthread_join(pt, &rv);
  std::cout << "CBCPP_PTHREAD=" << (int)(intptr_t)rv << std::endl;

  int from_thread = -1;
  std::thread t([&] {
    tls_counter += 7; // fresh per-thread copy: 100 + 7
    from_thread = tls_counter;
  });
  t.join();
  std::cout << "CBCPP_TLS=main:" << tls_counter << ":thread:" << from_thread
            << std::endl;

  std::cout << "CBCPP_DONE=0" << std::endl;

  // ── #139 Gate 0.2 diagnostics ──────────────────────────────────────────
  // clang/lld die in-guest with std::bad_alloc right after an
  // mmap(0, len=0, RW, ANON) → -EINVAL. Neither busybox nor the tests above
  // ever hit it. Probe the suspects: the page-size view (a 0/garbage page
  // size makes page-rounding collapse lengths to 0) and an allocator stress
  // that walks many size classes at volume (clang's static init makes ~10^4
  // allocations — a rare mallocng internal path could need that pressure).
  std::cout << "CBCPP_PAGESZ=" << sysconf(_SC_PAGESIZE) << ":"
            << getauxval(AT_PAGESZ) << ":" << getpagesize() << std::endl;
  void* mm = mmap(nullptr, 65536, PROT_READ | PROT_WRITE,
                  MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  std::cout << "CBCPP_MMAP_64K=" << (mm != MAP_FAILED ? 1 : 0) << std::endl;
  if (mm != MAP_FAILED) munmap(mm, 65536);
  void* ap = nullptr;
  int arc = posix_memalign(&ap, 4096, 1 << 20);
  std::cout << "CBCPP_MEMALIGN_4K_1M=" << (arc == 0 && ap ? 1 : 0) << std::endl;
  free(ap);
  {
    int failed_at = -1;
    std::vector<void*> live;
    live.reserve(60000);
    size_t total = 0;
    for (int i = 0; i < 50000; i++) {
      // Geometric sweep 16B..200KB, hitting every mallocng size class
      // repeatedly, with half the blocks held live (fragmentation pressure).
      size_t sz = 16 + (size_t)(i % 977) * ((i % 13) + 1) * 16;
      if (i % 50 == 0) sz = 64 * 1024 + (size_t)(i % 7) * 24 * 1024;
      void* p = malloc(sz);
      if (!p) { failed_at = i; break; }
      memset(p, 0x5a, sz < 4096 ? sz : 4096);
      total += sz;
      if (i % 2) live.push_back(p);
      else free(p);
      if (live.size() > 30000) { free(live.back()); live.pop_back(); }
    }
    for (void* p : live) free(p);
    std::cout << "CBCPP_MALLOC_STRESS=" << (failed_at < 0 ? 1 : 0) << ":at="
              << failed_at << ":total=" << (total >> 20) << "M" << std::endl;
  }
  try {
    std::vector<std::unique_ptr<std::string>> v;
    for (int i = 0; i < 20000; i++)
      v.push_back(std::make_unique<std::string>(std::to_string(i) + std::string(i % 333, 'x')));
    std::cout << "CBCPP_NEW_STRESS=1" << std::endl;
  } catch (const std::bad_alloc&) {
    std::cout << "CBCPP_NEW_STRESS=0" << std::endl;
  }

  std::cout << "CBCPP_DIAG_DONE=0" << std::endl;
  return 0;
}
