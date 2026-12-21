// The iOS executable's entry. UIKit owns the main thread from the start
// (UIApplicationMain, reached through SDL_RunApp), so the runtime's own main
// runs nested in the app delegate's launch callout. The template is linked
// with -e _ios_entry.
typedef int (*main_fn)(int argc, char **argv);
extern int SDL_RunApp(int argc, char **argv, main_fn main_function, void *reserved);
extern int main(int argc, char **argv);
int ios_entry(int argc, char **argv) { return SDL_RunApp(argc, argv, main, 0); }
