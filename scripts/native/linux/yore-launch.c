// `/usr/bin/yore-<id>`: starts app <id>, or hands what it was given to the
// one already running. Every app's command is a link to this program; the
// app is the name it was started by.
//
// The shared Bun is started through the app's own link to it
// (`/usr/lib/yore/apps/<id>/yore-<id>`), so the process carries the app's name
// in ps, top and the session's scopes. The session's own programs (the
// desktop, `yore-compositor`) are in `/usr/lib/yore/session/<id>` instead, and
// each start of one is a process of its own. What it runs is the app's own
// bundle (`main.mjs`, beside that link), or for an app without one, the
// program of that name in `/usr/lib/yore/yore.aot` (build-program.ts).
#include <errno.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <sys/un.h>
#include <unistd.h>

#ifndef YORE_LIB
#define YORE_LIB "/usr/lib/yore"
#endif

static int send_all(int fd, const char *data, size_t size) {
  while (size > 0) {
    ssize_t sent = send(fd, data, size, MSG_NOSIGNAL);
    if (sent < 0 && errno == EINTR) continue;
    if (sent <= 0) return -1;
    data += sent;
    size -= (size_t)sent;
  }
  return 0;
}

static ssize_t receive(int fd, char *byte) {
  ssize_t got;
  do got = recv(fd, byte, 1, 0);
  while (got < 0 && errno == EINTR);
  return got;
}

// Whether a running app took the launch. `instance` names its socket.
static int hand_over(const char *instance, int argc, char **argv) {
  const char *runtime = getenv("XDG_RUNTIME_DIR");
  struct sockaddr_un address = {.sun_family = AF_UNIX};
  if (!runtime || runtime[0] != '/') return 0;
  int length = snprintf(address.sun_path, sizeof address.sun_path, "%s/yore/apps/%s.sock", runtime, instance);
  if (length < 0 || (size_t)length >= sizeof address.sun_path) return 0;
  int fd = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
  if (fd < 0) return 0;
  // An app that hangs, and does not hear this, does not hang its launcher too.
  struct timeval limit = {.tv_sec = 5};
  setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &limit, sizeof limit);
  setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &limit, sizeof limit);
  char cwd[PATH_MAX], answer = 0;
  int taken = connect(fd, (struct sockaddr *)&address, sizeof address) == 0;
  if (taken) {
    // Started only to be asked something over the bus: it is to run, and that is all.
    char only_run[] = "--only-run", *told[] = {argv[0], only_run};
    if (getenv("YORE_TOLD")) {
      argc = 2;
      argv = told;
    }
    if (!getcwd(cwd, sizeof cwd)) strcpy(cwd, "/");
    const char *token = getenv("XDG_ACTIVATION_TOKEN");
    if (!token) token = "";
    taken = send_all(fd, token, strlen(token) + 1) == 0 && send_all(fd, cwd, strlen(cwd) + 1) == 0;
    for (int i = 1; taken && i < argc; i++)
      // An empty argument would end the message early, and opens nothing.
      if (argv[i][0]) taken = send_all(fd, argv[i], strlen(argv[i]) + 1) == 0;
    taken = taken && send_all(fd, "", 1) == 0;
    if (taken) {
      ssize_t got = receive(fd, &answer);
      if (got == 1 && answer == '.') {
        // It has heard, and says "ok" once it has what it was sent. One that
        // is asked to quit may first have to ask the user, so this waits; one
        // that ends says nothing more, and is then started anew.
        struct timeval none = {0};
        setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &none, sizeof none);
        taken = receive(fd, &answer) == 1;
      } else {
        // One that is slow to hear opens what it was sent once it gets there:
        // a second one would open it too.
        taken = got == 1 || (got < 0 && errno == EAGAIN);
      }
    }
  }
  close(fd);
  return taken;
}

int main(int argc, char **argv) {
  const char *name = argc > 0 ? strrchr(argv[0], '/') : NULL;
  name = name ? name + 1 : argc > 0 ? argv[0] : "";
  if (strncmp(name, "yore-", 5) != 0 || !name[5]) {
    fprintf(stderr, "yore-launch: run it by an app's name (yore-<app>)\n");
    return 64;
  }
  const char *id = name + 5;
  // `yore-wap <file> …` runs the app in <file>, which goes by the file's name:
  // `wap.<name>` here, and `computer.yore.wap.<name>` to other programs.
  char wap[NAME_MAX + 8], instance[32];
  const char *app = id;
  if (strcmp(id, "wap") == 0) {
    char file[PATH_MAX];
    if (argc < 2 || !realpath(argv[1], file)) {
      fprintf(stderr, argc < 2 ? "usage: yore-wap <file.wap> [what to open...]\n" : "yore-wap: %s: %s\n",
              argc < 2 ? "" : argv[1], strerror(errno));
      return argc < 2 ? 64 : 66;
    }
    const char *base = strrchr(file, '/') + 1;
    int length = snprintf(wap, sizeof wap, "wap.%s", base);
    if (length < 0 || (size_t)length >= sizeof wap) return 64;
    if (length > 8 && strcmp(wap + length - 4, ".wap") == 0) wap[length - 4] = 0;
    for (char *at = wap + 4; *at; at++)
      if (!((*at >= 'a' && *at <= 'z') || (*at >= '0' && *at <= '9') || strchr("._-", *at)))
        *at = *at >= 'A' && *at <= 'Z' ? (char)(*at + 32) : '-';
    app = wap;
    setenv("YORE_WAP", file, 1);
    // Two files of one name are two apps: which one runs goes by the path.
    unsigned long long hash = 14695981039346656037ull;  // FNV-1a
    for (const char *at = file; *at; at++) hash = (hash ^ (unsigned char)*at) * 1099511628211ull;
    snprintf(instance, sizeof instance, "wap.%016llx", hash);
    setenv("YORE_INSTANCE", instance, 1);
    // What is left is what the app is to open.
    argv[1] = argv[0];
    argv++;
    argc--;
  }
  setenv("YORE_APP", app, 1);
  // How many files may be waited for at once. Bun's own number is that of the
  // processors: with two, two files on a server that is gone would stop every
  // other file of the program. A thread is made when it is needed.
  setenv("UV_THREADPOOL_SIZE", "64", 0);
  if (app != wap) unsetenv("YORE_INSTANCE");
  char runtime[PATH_MAX], program[PATH_MAX];
  const char *kinds[] = {"session", "apps"};
  const char *kind = NULL;
  for (size_t i = 0; i < 2 && (!kind || access(runtime, F_OK) != 0); i++) {
    kind = kinds[i];
    if (snprintf(runtime, sizeof runtime, "%s/%s/%s/%s", YORE_LIB, kind, id, name) >= (int)sizeof runtime ||
        snprintf(program, sizeof program, "%s/%s/%s/main.mjs", YORE_LIB, kind, id) >= (int)sizeof program) {
      fprintf(stderr, "%s: the name is too long\n", name);
      return 64;
    }
  }
  // A wallpaper the desktop starts is told what to do through its own input,
  // which the one before it, still ending, does not read.
  if (strcmp(kind, "apps") == 0 && !getenv("YORE_WALLPAPER") && hand_over(app == wap ? instance : app, argc, argv))
    return 0;
  // SDL gives its windows this app_id, which names the `.desktop` file.
  char app_id[NAME_MAX + 40];
  snprintf(app_id, sizeof app_id, "computer.yore.%s", app);
  setenv("SDL_APP_ID", app_id, 1);
  char **args = calloc((size_t)argc + 5, sizeof *args);
  if (!args) return 71;
  int n = 0;
  args[n++] = argv[0];
  if (access(program, F_OK) == 0) {
    // The folder it is started in configures nothing: no .env, no bunfig.toml
    // (whose preload would be run).
    args[n++] = "--no-env-file";
    args[n++] = "--config=" YORE_LIB "/bunfig.toml";
    args[n++] = program;
  } else {
    // It is in the program compiled ahead of time, which reads neither.
    args[n++] = "--aot-program-file=" YORE_LIB "/yore.aot";
    setenv("YORE_PROGRAM", id, 1);
  }
  for (int i = 1; i < argc; i++) args[n++] = argv[i];
  execv(runtime, args);
  fprintf(stderr, "%s: cannot start %s: %s\n", name, runtime, strerror(errno));
  return 127;
}
