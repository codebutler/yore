// Reads what the kernel asks of a mount, on a thread of its own, and passes each
// request on through a socket (mount.ts). Bun reads a device on one of a few
// threads all its files share, for as long as nothing is asked: some mounts, and
// none is left for any file.
//
// It ends when the other end of the socket is closed, or the mount is gone, and
// holds nothing then: once every copy of `/dev/fuse` is closed the kernel fails
// whatever still waits for an answer.
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <pthread.h>
#include <signal.h>
#include <stdlib.h>
#include <sys/socket.h>
#include <unistd.h>

struct reader {
  int device;
  int socket;
  size_t size;
};

static int pass_on(int socket, const char *bytes, size_t count) {
  while (count) {
    ssize_t sent = send(socket, bytes, count, MSG_NOSIGNAL);
    if (sent < 0 && errno == EINTR) continue;
    if (sent <= 0) return -1;
    bytes += sent;
    count -= (size_t)sent;
  }
  return 0;
}

static void *read_requests(void *argument) {
  struct reader *reader = argument;
  char *request = malloc(reader->size);
  // (Nothing is ever said to it by the socket but that it is closed.)
  struct pollfd wait[] = {{.fd = reader->device, .events = POLLIN}, {.fd = reader->socket}};
  while (request) {
    if (poll(wait, 2, -1) < 0) {
      if (errno == EINTR) continue;
      break;
    }
    if (wait[1].revents) break;
    // Whatever it is, reading tells: ENODEV when it is no longer mounted.
    ssize_t count = read(reader->device, request, reader->size);
    if (count > 0) {
      if (pass_on(reader->socket, request, (size_t)count)) break;
      // ENOENT: who asked is gone already.
    } else if (count == 0 || (errno != EINTR && errno != EAGAIN && errno != ENOENT))
      break;
  }
  free(request);
  close(reader->device);
  close(reader->socket);
  free(reader);
  return NULL;
}

/** Reads the requests of the open `/dev/fuse`, each at most `size` long. The
 *  socket they come from, one after the other as the kernel wrote them (the
 *  length first); below 0, the error it failed with. */
__attribute__((visibility("default"))) int yore_fuse_read(int device, unsigned size) {
  struct reader *reader = malloc(sizeof *reader);
  int ends[2];
  if (!reader) return -ENOMEM;
  if (socketpair(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0, ends)) {
    int error = errno;
    free(reader);
    return -error;
  }
  *reader = (struct reader){fcntl(device, F_DUPFD_CLOEXEC, 3), ends[1], size};
  int error = reader->device < 0 ? errno : 0;
  if (!error && fcntl(device, F_SETFL, fcntl(device, F_GETFL) | O_NONBLOCK)) error = errno;
  if (!error) {
    pthread_attr_t small;
    pthread_t thread;
    sigset_t all, before;
    pthread_attr_init(&small);
    pthread_attr_setstacksize(&small, 128 * 1024);
    pthread_attr_setdetachstate(&small, PTHREAD_CREATE_DETACHED);
    // The program's signals are its own threads' to take.
    sigfillset(&all);
    pthread_sigmask(SIG_SETMASK, &all, &before);
    error = pthread_create(&thread, &small, read_requests, reader);
    pthread_sigmask(SIG_SETMASK, &before, NULL);
    pthread_attr_destroy(&small);
  }
  if (!error) return ends[0];
  if (reader->device >= 0) close(reader->device);
  free(reader);
  close(ends[0]);
  close(ends[1]);
  return -error;
}
