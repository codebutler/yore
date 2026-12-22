// `/usr/bin/yore-<id>`: starts app <id>, or hands what it was given to the
// one already running. Every app's command is a link to this program; the
// app is the name it was started by.
//
// The shared Bun is started through the app's own link to it
// (`/usr/lib/yore/apps/<id>/yore-<id>`), so the process carries the app's name
// in ps, top and the session's scopes. The session's own programs (the
// desktop, `yore-compositor`) are in `/usr/lib/yore/session/<id>` instead, and
// each start of one is a process of its own.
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

// Whether a running app took the launch.
static int hand_over(const char *id, int argc, char **argv) {
  const char *runtime = getenv("XDG_RUNTIME_DIR");
  struct sockaddr_un address = {.sun_family = AF_UNIX};
  if (!runtime || runtime[0] != '/') return 0;
  int length = snprintf(address.sun_path, sizeof address.sun_path, "%s/yore/apps/%s.sock", runtime, id);
  if (length < 0 || (size_t)length >= sizeof address.sun_path) return 0;
  int fd = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
  if (fd < 0) return 0;
  // An app that hangs does not hang its launcher too.
  struct timeval limit = {.tv_sec = 5};
  setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &limit, sizeof limit);
  setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &limit, sizeof limit);
  char cwd[PATH_MAX], answer[2];
  int taken = connect(fd, (struct sockaddr *)&address, sizeof address) == 0;
  if (taken) {
    if (!getcwd(cwd, sizeof cwd)) strcpy(cwd, "/");
    taken = send_all(fd, cwd, strlen(cwd) + 1) == 0;
    for (int i = 1; taken && i < argc; i++)
      // An empty argument would end the message early, and opens nothing.
      if (argv[i][0]) taken = send_all(fd, argv[i], strlen(argv[i]) + 1) == 0;
    taken = taken && send_all(fd, "", 1) == 0 && recv(fd, answer, 2, MSG_WAITALL) == 2;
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
  char runtime[PATH_MAX], program[PATH_MAX];
  const char *kinds[] = {"session", "apps"};
  const char *kind = NULL;
  for (size_t i = 0; i < 2 && (!kind || access(program, F_OK) != 0); i++) {
    kind = kinds[i];
    if (snprintf(runtime, sizeof runtime, "%s/%s/%s/%s", YORE_LIB, kind, id, name) >= (int)sizeof runtime ||
        snprintf(program, sizeof program, "%s/%s/%s/main.mjs", YORE_LIB, kind, id) >= (int)sizeof program) {
      fprintf(stderr, "%s: the name is too long\n", name);
      return 64;
    }
  }
  if (strcmp(kind, "apps") == 0 && hand_over(id, argc, argv)) return 0;
  // SDL gives its windows this app_id, which names the `.desktop` file.
  char app_id[NAME_MAX + 32];
  snprintf(app_id, sizeof app_id, "computer.yore.%s", id);
  setenv("SDL_APP_ID", app_id, 0);
  char **args = calloc((size_t)argc + 5, sizeof *args);
  if (!args) return 71;
  int n = 0;
  args[n++] = argv[0];
  // The folder it is started in configures nothing: no .env, no bunfig.toml
  // (whose preload would be run).
  args[n++] = "--no-env-file";
  args[n++] = "--config=" YORE_LIB "/bunfig.toml";
  args[n++] = program;
  for (int i = 1; i < argc; i++) args[n++] = argv[i];
  execv(runtime, args);
  fprintf(stderr, "%s: cannot start %s: %s\n", name, runtime, strerror(errno));
  return 127;
}
