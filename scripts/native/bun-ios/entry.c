// The iOS executable's entry. UIKit owns the main thread from the start
// (UIApplicationMain, reached through SDL_RunApp), so the runtime's own main
// runs nested in the app delegate's launch callout. The template is linked
// with -e _ios_entry.
typedef int (*main_fn)(int argc, char **argv);
extern int SDL_RunApp(int argc, char **argv, main_fn main_function, void *reserved);
extern int main(int argc, char **argv);
// Starts compiling the GPU programs the first frames need, on threads of its
// own (metal.rs): the earlier it starts, the fewer of them a frame waits for.
extern void yore_ios_warm_programs(void);
int ios_entry(int argc, char **argv) {
  yore_ios_warm_programs();
  return SDL_RunApp(argc, argv, main, 0);
}
